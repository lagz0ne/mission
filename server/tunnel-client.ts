// Paseo's routed network tunnel, the client side (docs/research/controller.md, part 1): home dials TCP on a host's
// loopback through Mission's daemon's host link, over ssh and relay links alike. Paseo ships the codec
// (@getpaseo/protocol/network-tunnel) and the host side (@getpaseo/server network-tunnel/internal/tunnel-session.js),
// but no client. Flow control mirrors the host side: each side starts with the windows of tunnel_ready, credits what
// it has taken with window_update (stream 0 is the connection), and never sends more than the other side granted.
// The host closes a session that hears nothing from home for 45 s, so a ping goes out every 15 s.
import type { DecodedNetworkTunnelFrame as Frame, NetworkTunnelFrame } from "@getpaseo/protocol/network-tunnel";

/** One routed channel to the host: binary frames both ways. */
export interface Wire { send(b: Uint8Array): void; onFrame(f: (b: Uint8Array) => void): void; onClose(f: (why: string) => void): void; close(): void }
export interface Codec { enc(f: NetworkTunnelFrame): Uint8Array; dec(b: Uint8Array): Frame }
/** From tunnel_ready: the largest data frame, the first window of each stream and of the connection. */
export interface Windows { maxFrame: number; stream: number; connection: number }
export interface Ended { reason: number; message: string }

export interface TunnelStream {
  readonly id: number;
  /** resolves when every byte went out within the host's windows (back pressure); rejects once the stream ended */
  write(b: Uint8Array): Promise<void>;
  /** half close: no more writes; sent after the queued bytes */
  end(): void;
  close(reason?: number): void;
  /** bytes from the host, in order; a promise it returns holds the credit until it settles */
  onData(f: (b: Uint8Array) => void | Promise<void>): void;
  /** the host half closed (its side of the TCP connection ended) */
  onEnd(f: () => void): void;
  readonly ended: Promise<Ended>;
}
export interface Tunnel {
  /** a TCP connection from the host to host:port; rejects with TunnelError (ConnectRefused, PolicyDenied, Timeout ...) */
  open(host: string, port: number, ms?: number): Promise<TunnelStream>;
  /** one round trip, in ms */
  ping(ms?: number): Promise<number>;
  close(why?: string): void;
  readonly closed: Promise<string>;
  readonly size: number;
  /** windows and queues, for status lines and for finding a stall */
  stats(): { connSend: number; connRecv: number; streams: { id: number; state: string; send: number; recv: number; queued: number; early: number; gone: boolean }[] };
}

/** NetworkTunnelCloseReason of the codec, by number (a type import only: the package loads when a tunnel opens). */
export const REASONS = ["Normal", "RemoteClosed", "ConnectRefused", "HostUnreachable", "DnsFailed", "PolicyDenied", "Timeout", "StreamLimitExceeded", "FlowControlError", "ProtocolError", "InternalError", "Reset"] as const;
const R = { Normal: 0, Timeout: 6, StreamLimitExceeded: 7, FlowControlError: 8, ProtocolError: 9, Reset: 11 } as const;
const MAX_STREAMS = 256;

export class TunnelError extends Error {
  readonly reason: number;
  constructor(message: string, reason: number) { super(message); this.name = "TunnelError"; this.reason = reason; }
}
const said = (reason: number, message: string): string => (REASONS[reason] ?? String(reason)) + (message ? ": " + message : "");

interface Chunk { buf: Uint8Array; done: () => void; fail: (e: Error) => void }
interface S {
  id: number; state: "opening" | "open" | "closed";
  send: number; recv: number; uncredited: number;
  queue: Chunk[]; endAfter: boolean; localEnded: boolean; halfSent: boolean;
  data?: (b: Uint8Array) => void | Promise<void>; early: Uint8Array[]; chain: Promise<void>;
  end?: () => void; remoteEnded: boolean;
  /** the host closed it: nothing more goes out; it ends once the bytes before the Close are read */
  gone: boolean;
  settle: (e: Ended) => void; ended: Promise<Ended>;
  opened?: { ok: (s: TunnelStream) => void; no: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
  api: TunnelStream;
}
const isClosed = (s: S): boolean => s.state === "closed";
/** a timer that does not keep the process alive by itself */
const soft = <T>(t: T): T => { (t as unknown as { unref?: () => void }).unref?.(); return t; };

export function tunnel(wire: Wire, codec: Codec, win: Windows, o: { pingMs?: number } = {}): Tunnel {
  const streams = new Map<number, S>();
  let nextId = 1, connSend = win.connection, connRecv = win.connection, uncreditedConn = 0, shut = "";
  let closeWith: (why: string) => void = () => {};
  const closed = new Promise<string>((ok) => { closeWith = ok; });
  const pings = new Map<number, { at: number; ok: (ms: number) => void; no: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let pingId = 0, unanswered = 0;

  const sendFrame = (f: NetworkTunnelFrame): boolean => {
    if (shut !== "") return false;
    try { wire.send(codec.enc(f)); return true; } catch (e) { stop("send failed: " + (e instanceof Error ? e.message : String(e))); return false; }
  };
  /** bytes the host sent on the connection that are taken (read, or dropped): credited on stream 0 past half the window */
  const creditConn = (n: number): void => {
    uncreditedConn += n;
    if (uncreditedConn >= win.connection / 2) {
      const grant = uncreditedConn; uncreditedConn = 0; connRecv += grant;
      sendFrame({ type: "window_update", streamId: 0, creditBytes: grant });
    }
  };
  /** read bytes of a stream: its own credit while it is open, the connection's always */
  const credit = (s: S, n: number): void => {
    if (s.state === "open" && !s.gone) {
      s.uncredited += n;
      if (s.uncredited >= win.stream / 2) {
        const grant = s.uncredited; s.uncredited = 0; s.recv += grant;
        sendFrame({ type: "window_update", streamId: s.id, creditBytes: grant });
      }
    }
    creditConn(n);
  };
  const finish = (s: S, reason: number, message: string): void => {
    if (s.state === "closed") return;
    const wasOpening = s.state === "opening";
    s.state = "closed";
    streams.delete(s.id);
    const err = new TunnelError("stream " + s.id + " ended (" + said(reason, message) + ")", reason);
    for (const c of s.queue.splice(0)) c.fail(err);
    // bytes nobody will read still count on the host's connection window
    const left = s.early.splice(0).reduce((n, b) => n + b.byteLength, 0);
    if (left > 0) creditConn(left);
    if (wasOpening && s.opened) { clearTimeout(s.opened.timer); s.opened.no(new TunnelError(said(reason, message), reason)); }
    s.settle({ reason, message });
  };
  /** both sides half closed: the host drops the stream without a Close, so it ends here once its bytes are read */
  const bothEnded = (s: S): void => { if (s.halfSent && s.remoteEnded) s.chain = s.chain.then(() => finish(s, R.Normal, "")); };
  const flush = (s: S): void => {
    while (s.state === "open" && !s.gone && s.queue.length > 0 && s.send > 0 && connSend > 0) {
      const head = s.queue[0];
      const n = Math.min(win.maxFrame, s.send, connSend, head.buf.byteLength);
      const whole = n === head.buf.byteLength;
      // a failed send stops the tunnel, and finish fails the head with the rest of the queue
      if (!sendFrame({ type: "data", streamId: s.id, data: head.buf.subarray(0, n) })) return;
      s.send -= n; connSend -= n;
      if (whole) { s.queue.shift(); head.done(); } else head.buf = head.buf.subarray(n);
    }
    if (s.state === "open" && !s.gone && s.queue.length === 0 && s.endAfter) {
      s.endAfter = false;
      if (sendFrame({ type: "half_close", streamId: s.id })) { s.halfSent = true; bothEnded(s); }
    }
  };
  const flushAll = (): void => { for (const s of [...streams.values()]) { if (connSend <= 0) return; flush(s); } };
  const deliver = (s: S, b: Uint8Array): void => {
    const cb = s.data;
    if (!cb) { s.early.push(b); return; }
    s.chain = s.chain.then(async () => {
      // a stream that ended (closed here, or its reader failed) reads no more; its bytes still go back on the connection
      if (s.state === "closed") { creditConn(b.byteLength); return; }
      try { await cb(b); } catch {
        if (!isClosed(s)) { sendFrame({ type: "close", streamId: s.id, reason: R.Reset, message: "the reader failed" }); finish(s, R.Reset, "the reader failed"); }
      }
      credit(s, b.byteLength);
    });
  };
  const stop = (why: string): void => {
    if (shut !== "") return;
    shut = why;
    clearInterval(keep);
    for (const s of [...streams.values()]) finish(s, R.Reset, why);
    for (const p of pings.values()) { clearTimeout(p.timer); p.no(new TunnelError("tunnel closed: " + why, R.Reset)); }
    pings.clear();
    closeWith(why);
    try { wire.close(); } catch { /* gone */ }
  };

  wire.onClose((why) => stop(why || "the route closed"));
  wire.onFrame((b) => {
    if (shut !== "") return;
    let f: Frame;
    try { f = codec.dec(b); } catch (e) { stop("a frame the codec refused: " + (e instanceof Error ? e.message : String(e))); return; }
    unanswered = 0;
    switch (f.type) {
      case "opened": {
        const s = streams.get(f.streamId);
        if (!s || s.state !== "opening") { sendFrame({ type: "close", streamId: f.streamId, reason: R.ProtocolError, message: "Opened for no open" }); return; }
        s.state = "open"; s.send = f.initialWindowBytes;
        if (s.opened) { clearTimeout(s.opened.timer); s.opened.ok(s.api); s.opened = undefined; }
        flush(s);
        return;
      }
      case "data": {
        const n = f.data.byteLength;
        if (n > connRecv) { stop("the host overran the connection window"); return; }
        connRecv -= n;
        const s = streams.get(f.streamId);
        if (!s || s.state !== "open" || s.gone) {
          // late bytes of a stream closed here: the host took them off its connection window, so they go back
          creditConn(n);
          if (!s) sendFrame({ type: "close", streamId: f.streamId, reason: R.ProtocolError, message: "data for no open stream" });
          return;
        }
        if (n > s.recv) {
          creditConn(n);
          sendFrame({ type: "close", streamId: s.id, reason: R.FlowControlError, message: "receive window exceeded" });
          finish(s, R.FlowControlError, "the host overran the stream window");
          return;
        }
        if (n === 0) return;
        s.recv -= n;
        deliver(s, f.data);
        return;
      }
      case "window_update": {
        if (f.streamId === 0) { connSend += f.creditBytes; flushAll(); return; }
        const s = streams.get(f.streamId);
        if (s && s.state === "open") { s.send += f.creditBytes; flush(s); }
        return;
      }
      case "half_close": {
        const s = streams.get(f.streamId);
        if (!s || s.state === "closed" || s.remoteEnded) return;
        s.remoteEnded = true;
        s.chain = s.chain.then(() => { if (s.state !== "closed") { try { s.end?.(); } catch { /* the reader's own fault */ } } });
        bothEnded(s);
        return;
      }
      case "close": {
        const s = streams.get(f.streamId);
        if (!s) return;
        const m = f.message ?? "";
        if (s.state === "opening") { finish(s, f.reason, m); return; }
        s.gone = true;
        const err = new TunnelError("stream " + s.id + " ended (" + said(f.reason, m) + ")", f.reason);
        for (const c of s.queue.splice(0)) c.fail(err);
        s.chain = s.chain.then(() => finish(s, f.reason, m));
        return;
      }
      case "ping": sendFrame({ type: "pong", payload: f.payload }); return;
      case "pong": {
        if (f.payload.byteLength < 4) return;
        const id = new DataView(f.payload.buffer, f.payload.byteOffset, f.payload.byteLength).getUint32(0);
        const p = pings.get(id);
        if (p) { pings.delete(id); clearTimeout(p.timer); p.ok(performance.now() - p.at); }
        return;
      }
      case "open": sendFrame({ type: "close", streamId: f.streamId, reason: R.ProtocolError, message: "the client takes no Open" }); return;
    }
  });

  const pingNow = (ms: number): Promise<number> => new Promise((ok, no) => {
    if (shut !== "") { no(new TunnelError("tunnel closed: " + shut, R.Reset)); return; }
    const id = (pingId = (pingId + 1) >>> 0);
    const payload = new Uint8Array(8);
    new DataView(payload.buffer).setUint32(0, id);
    const timer = soft(setTimeout(() => { pings.delete(id); no(new TunnelError("no pong in " + ms + " ms", R.Timeout)); }, ms));
    pings.set(id, { at: performance.now(), ok, no, timer });
    sendFrame({ type: "ping", payload });
  });
  // keepalive: the host closes a session that heard nothing from home for 45 s; two quiet rounds in a row end it here
  const every = o.pingMs ?? 15_000;
  const keep = soft(setInterval(() => {
    if (++unanswered > 2) { stop("the host stopped answering"); return; }
    pingNow(every * 2).catch(() => {});
  }, every));

  const open = (host: string, port: number, ms = 20_000): Promise<TunnelStream> => new Promise((ok, no) => {
    if (shut !== "") { no(new TunnelError("tunnel closed: " + shut, R.Reset)); return; }
    if (streams.size >= MAX_STREAMS) { no(new TunnelError("at most " + MAX_STREAMS + " streams", R.StreamLimitExceeded)); return; }
    const id = nextId; nextId += 2;
    let settle: (e: Ended) => void = () => {};
    const ended = new Promise<Ended>((r) => { settle = r; });
    const s: S = { id, state: "opening", send: 0, recv: win.stream, uncredited: 0, queue: [], endAfter: false, localEnded: false, halfSent: false, early: [], chain: Promise.resolve(), remoteEnded: false, gone: false, settle, ended, api: undefined as unknown as TunnelStream };
    s.api = {
      id, ended,
      write: (b) => new Promise<void>((done, fail) => {
        if (s.state === "closed" || s.gone) { fail(new TunnelError("stream " + id + " ended", R.Reset)); return; }
        if (s.localEnded) { fail(new TunnelError("stream " + id + " was ended here", R.ProtocolError)); return; }
        if (b.byteLength === 0) { done(); return; }
        s.queue.push({ buf: b, done, fail });
        flush(s);
      }),
      end: () => { if (s.localEnded || s.state === "closed") return; s.localEnded = true; s.endAfter = true; flush(s); },
      close: (reason = R.Normal) => { if (s.state === "closed") return; sendFrame({ type: "close", streamId: id, reason }); finish(s, reason, "closed here"); },
      onData: (f) => { s.data = f; for (const b of s.early.splice(0)) deliver(s, b); },
      onEnd: (f) => { s.end = f; },
    };
    s.opened = { ok, no, timer: soft(setTimeout(() => { sendFrame({ type: "close", streamId: id, reason: R.Timeout }); finish(s, R.Timeout, "no Opened in " + ms + " ms"); }, ms)) };
    streams.set(id, s);
    sendFrame({ type: "open", streamId: id, host, port });
  });

  return {
    open,
    ping: (ms = 10_000) => pingNow(ms),
    close: (why = "closed here") => stop(why),
    closed,
    get size() { return streams.size; },
    stats: () => ({ connSend, connRecv, streams: [...streams.values()].map((s) => ({ id: s.id, state: s.state, send: s.send, recv: s.recv, queued: s.queue.reduce((n, c) => n + c.buf.byteLength, 0), early: s.early.length, gone: s.gone })) }),
  };
}

/** Paseo's host channel transport, as @getpaseo/client internal/hosts makes it (the part this file uses). */
interface HostTransport { send(d: string | Uint8Array): void | Promise<void>; onOpen(f: () => void): unknown; onMessage(f: (d: unknown, binary: boolean) => void): unknown; onClose(f: (e?: unknown) => void): unknown; close(): void }
const why = (e: unknown): string => (e instanceof Error ? e.message : typeof (e as any)?.reason === "string" && (e as any).reason !== "" ? (e as any).reason : "");

/** The tunnel_hello handshake on a fresh route: the windows of tunnel_ready, and the route as a Wire. Frames and a close
 *  that come before the tunnel takes the Wire are kept and handed over. */
export function hello(tr: HostTransport, ticket: string, ms = 15_000): Promise<{ wire: Wire; windows: Windows }> {
  let frame: ((b: Uint8Array) => void) | null = null, gone: ((why: string) => void) | null = null, ready = false, ended: string | null = null;
  const early: Uint8Array[] = [];
  const end = (w: string): void => { if (ended !== null) return; ended = w; gone?.(w); };
  return new Promise((ok, no) => {
    const timer = soft(setTimeout(() => { no(new TunnelError("no tunnel_ready in " + ms + " ms", R.Timeout)); try { tr.close(); } catch { /* gone */ } }, ms));
    tr.onMessage((d, binary) => {
      if (binary && typeof d !== "string") {
        const b = d instanceof Uint8Array ? d : new Uint8Array(d as ArrayBuffer);
        if (frame) frame(b); else if (ready) early.push(b);
        return;
      }
      if (ready) return;
      const text = typeof d === "string" ? d : new TextDecoder().decode(d as Uint8Array);
      let m: any;
      try { m = JSON.parse(text); } catch { m = null; }
      clearTimeout(timer);
      if (m?.type !== "tunnel_ready") { no(new TunnelError("tunnel refused: " + text.slice(0, 200), R.ProtocolError)); try { tr.close(); } catch { /* gone */ } return; }
      ready = true;
      const windows = { maxFrame: Number(m.maxFramePayloadBytes) || 64 * 1024, stream: Number(m.initialStreamWindowBytes) || 512 * 1024, connection: Number(m.initialConnectionWindowBytes) || 4 * 1024 * 1024 };
      ok({
        windows,
        wire: {
          send: (b) => { Promise.resolve(tr.send(b)).catch((e) => end("send failed: " + (why(e) || "the route"))); },
          onFrame: (f) => { frame = f; for (const b of early.splice(0)) f(b); },
          onClose: (f) => { gone = f; if (ended !== null) f(ended); },
          close: () => { try { tr.close(); } catch { /* gone */ } },
        },
      });
    });
    tr.onClose((e) => { clearTimeout(timer); if (!ready) no(new TunnelError("the route closed before tunnel_ready" + (why(e) ? ": " + why(e) : ""), R.Reset)); else end(why(e) || "the route closed"); });
    tr.onOpen(() => { Promise.resolve(tr.send(JSON.stringify({ type: "tunnel_hello", ticket }))).catch(() => { try { tr.close(); } catch { /* gone */ } }); });
  });
}

/** A tunnel to the host serverId through origin (a connected client of Mission's daemon): a routed client for the
 *  host's features and a one-use ticket (30 s), then a second route that says tunnel_hello. Each new tunnel needs a
 *  new ticket. The two client imports are the package's internal paths, as in server/daemon-port.ts hostPort. */
/** A whole DaemonClient of the host serverId over a route through origin, as Paseo's hosts.client opens one (and
 *  server/daemon-port.ts hostPort). close() closes the client and its route. */
export async function routedClient(origin: any, serverId: string): Promise<{ c: any; close: () => Promise<void> }> {
  const [{ DaemonClient }, { createHostChannelTransport }] = await Promise.all([import("@getpaseo/client/internal/daemon-client"), import("@getpaseo/client/internal/hosts")]);
  const scope = "mission-route-" + crypto.randomUUID();
  const route = await origin.openHostRoute(serverId, scope);
  const shut = async (c: any): Promise<void> => {
    if (c) await Promise.resolve().then(() => c.close()).catch(() => {});
    await Promise.resolve().then(() => origin.closeHostRoute?.(route)).catch(() => {});
  };
  let c: any = null;
  try {
    const codecs = origin.getFrameCodecs?.() ?? [];
    c = new DaemonClient({ url: "ws://routed-host/ws", clientId: scope, ...(codecs.length > 0 ? { frameCodecs: codecs } : {}), transportFactory: createHostChannelTransport(origin, serverId, scope, route), reconnect: { enabled: false } } as any);
    await c.connect();
  } catch (e) { await shut(c); throw e; }
  return { c, close: () => shut(c) };
}

export async function openTunnel(origin: any, serverId: string, o: { pingMs?: number; ms?: number } = {}): Promise<Tunnel> {
  const [{ createHostChannelTransport }, codec] = await Promise.all([import("@getpaseo/client/internal/hosts"), import("@getpaseo/protocol/network-tunnel")]);
  const ms = o.ms ?? 15_000;
  let ticket = "";
  const r = await routedClient(origin, serverId);
  try {
    const rc = r.c;
    const feats = rc.getLastServerInfoMessage?.()?.features ?? {};
    if (feats.routedNetworkTunnel !== true) throw new TunnelError("host " + serverId + " has no routed tunnel (Paseo before 0.18.3)", R.ProtocolError);
    const tk = await rc.createNetworkTunnelTicket();
    ticket = tk?.ticket ?? tk?.payload?.ticket ?? "";
    if (ticket === "") throw new TunnelError("host " + serverId + " gave no tunnel ticket", R.ProtocolError);
  } finally { await r.close(); }
  const tr: HostTransport = createHostChannelTransport(origin, serverId, "mission-tunnel-" + crypto.randomUUID(), null)({ url: "ws://routed-host/ws" });
  let got: { wire: Wire; windows: Windows };
  try { got = await hello(tr, ticket, ms); } catch (e) { try { tr.close(); } catch { /* gone */ } throw e; }
  return tunnel(got.wire, { enc: codec.encodeNetworkTunnelFrame, dec: codec.decodeNetworkTunnelFrame }, got.windows, { pingMs: o.pingMs });
}
