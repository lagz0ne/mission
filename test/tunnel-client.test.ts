// server/tunnel-client.ts against a fake host: the host side of Paseo's routed tunnel, written from the same codec,
// that dials real TCP on this machine and checks the client never sends past the windows it granted.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server, Socket } from "node:net";
import { decodeNetworkTunnelFrame as dec, encodeNetworkTunnelFrame as enc } from "@getpaseo/protocol/network-tunnel";

import { REASONS, tunnel, TunnelError, type Windows, type Wire } from "../server/tunnel-client.ts";
import { duplexOf } from "../server/pool.ts";
import { createServer as httpServer } from "node:http";

const codec = { enc, dec };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An echo server, and one that ends its side after the client ended its own. */
let echo: Server, echoPort = 0, closedPort = 0;
beforeAll(async () => {
  echo = createServer((s) => { s.on("data", (d) => s.write(d)); s.on("end", () => s.end()); s.on("error", () => {}); });
  await new Promise<void>((ok) => echo.listen(0, "127.0.0.1", ok));
  echoPort = (echo.address() as any).port;
  const tmp = createServer();
  await new Promise<void>((ok) => tmp.listen(0, "127.0.0.1", ok));
  closedPort = (tmp.address() as any).port;
  await new Promise<void>((ok) => tmp.close(() => ok()));
});
afterAll(() => { echo.close(); });

interface FakeHost { wire: Wire; pings: number; overrun: string[]; connCredit: number; cut(why: string): void; inject(f: any): void; grant(id: number, n: number): void }
/** The host side: windows as the client's, credit in lumps of a quarter window once a write is taken (as Paseo's
 *  host does), data cut to maxFrame within the client's grants (stream and connection). overrun lists every frame the
 *  client sent past the host's grants; connCredit sums the client's stream-0 credits. */
function fakeHost(win: Windows, o: { lazy?: boolean } = {}): FakeHost {
  let toClient: (b: Uint8Array) => void = () => {}, closeClient: (why: string) => void = () => {};
  let connSend = win.connection, connRecv = win.connection, closed = false;
  const streams = new Map<number, { sock: Socket; send: number; recv: number; pending: Buffer[]; owed: number }>();
  let connOwed = 0;
  const h: FakeHost = {
    pings: 0, overrun: [], connCredit: 0,
    wire: {
      send: (b) => { if (!closed) queueMicrotask(() => take(dec(b))); },
      onFrame: (f) => { toClient = f; },
      onClose: (f) => { closeClient = f; },
      close: () => { closed = true; for (const s of streams.values()) s.sock.destroy(); },
    },
    cut: (why) => { closed = true; for (const s of streams.values()) s.sock.destroy(); closeClient(why); },
    inject: (f) => toClient(enc(f)),
    grant: (id, n) => {
      const s = streams.get(id);
      if (s) s.recv += n;
      connRecv += n;
      toClient(enc({ type: "window_update", streamId: id, creditBytes: n }));
      toClient(enc({ type: "window_update", streamId: 0, creditBytes: n }));
    },
  };
  const out = (f: any) => { if (!closed) setTimeout(() => toClient(enc(f)), 0); };
  const pump = (id: number) => {
    const s = streams.get(id);
    if (!s) return;
    while (s.pending.length > 0 && s.send > 0 && connSend > 0) {
      const head = s.pending[0];
      const n = Math.min(win.maxFrame, s.send, connSend, head.length);
      out({ type: "data", streamId: id, data: new Uint8Array(head.subarray(0, n)) });
      s.send -= n; connSend -= n;
      if (n === head.length) s.pending.shift(); else s.pending[0] = head.subarray(n);
    }
    if (s.pending.length > 0) s.sock.pause(); else s.sock.resume();
  };
  const take = (f: any) => {
    switch (f.type) {
      case "open": {
        const sock = new Socket();
        const s = { sock, send: win.stream, recv: win.stream, pending: [] as Buffer[], owed: 0 };
        sock.once("connect", () => { streams.set(f.streamId, s); out({ type: "opened", streamId: f.streamId, initialWindowBytes: win.stream }); });
        sock.on("error", (e: any) => { if (!streams.has(f.streamId)) out({ type: "close", streamId: f.streamId, reason: e.code === "ECONNREFUSED" ? 2 : 10, message: e.message }); });
        sock.on("data", (d) => { s.pending.push(d); pump(f.streamId); });
        sock.on("end", () => { const t = setInterval(() => { if (s.pending.length === 0) { clearInterval(t); out({ type: "half_close", streamId: f.streamId }); } }, 2); });
        sock.connect(f.port, f.host);
        return;
      }
      case "data": {
        const s = streams.get(f.streamId);
        const n = f.data.byteLength;
        if (!s) { h.overrun.push("data for no stream " + f.streamId); return; }
        if (n > s.recv || n > connRecv) h.overrun.push("stream " + f.streamId + ": " + n + " > " + Math.min(s.recv, connRecv));
        s.recv -= n; connRecv -= n;
        s.sock.write(f.data, () => {
          if (o.lazy) return;
          s.owed += n; connOwed += n;
          if (s.owed >= win.stream / 4) { s.recv += s.owed; out({ type: "window_update", streamId: f.streamId, creditBytes: s.owed }); s.owed = 0; }
          if (connOwed >= win.connection / 4) { connRecv += connOwed; out({ type: "window_update", streamId: 0, creditBytes: connOwed }); connOwed = 0; }
        });
        return;
      }
      case "window_update":
        if (f.streamId === 0) { connSend += f.creditBytes; h.connCredit += f.creditBytes; for (const id of streams.keys()) pump(id); }
        else { const s = streams.get(f.streamId); if (s) { s.send += f.creditBytes; pump(f.streamId); } }
        return;
      case "half_close": streams.get(f.streamId)?.sock.end(); return;
      case "close": { const s = streams.get(f.streamId); if (s) { s.sock.destroy(); streams.delete(f.streamId); } return; }
      case "ping": h.pings++; out({ type: "pong", payload: f.payload }); return;
    }
  };
  return h;
}

const WIN: Windows = { maxFrame: 16 * 1024, stream: 64 * 1024, connection: 128 * 1024 };
const bytes = (n: number, seed: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };
/** writes all of b, reads back as many bytes */
async function roundTrip(t: ReturnType<typeof tunnel>, b: Uint8Array): Promise<Uint8Array> {
  const s = await t.open("127.0.0.1", echoPort);
  const got: Uint8Array[] = [];
  let n = 0;
  const all = new Promise<void>((ok) => s.onData((d) => { got.push(d); n += d.byteLength; if (n >= b.byteLength) ok(); }));
  await s.write(b);
  await all;
  s.close();
  return Buffer.concat(got);
}

describe("tunnel client", () => {
  test("open, echo, close", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const back = await roundTrip(t, new TextEncoder().encode("hello"));
    expect(new TextDecoder().decode(back)).toBe("hello");
    expect(t.size).toBe(0);
    t.close();
  });

  test("a closed port comes back ConnectRefused", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const e = await t.open("127.0.0.1", closedPort).catch((x) => x);
    expect(e).toBeInstanceOf(TunnelError);
    expect(REASONS[(e as TunnelError).reason]).toBe("ConnectRefused");
    t.close();
  });

  test("2 MiB both ways inside the windows", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const b = bytes(2 * 1024 * 1024, 7);
    const back = await roundTrip(t, b);
    expect(back.byteLength).toBe(b.byteLength);
    expect(Buffer.compare(Buffer.from(back), Buffer.from(b))).toBe(0);
    expect(h.overrun).toEqual([]);
    t.close();
  });

  test("50 streams at once", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const bs = Array.from({ length: 50 }, (_, i) => bytes(100 * 1024, i));
    const backs = await Promise.all(bs.map((b) => roundTrip(t, b)));
    backs.forEach((x, i) => expect(Buffer.compare(Buffer.from(x), Buffer.from(bs[i]))).toBe(0));
    expect(h.overrun).toEqual([]);
    t.close();
  });

  test("a write waits for credit, then goes on", async () => {
    const h = fakeHost(WIN, { lazy: true }), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    s.onData(() => {});
    let done = false;
    const w = s.write(bytes(WIN.stream + 1000, 1)).then(() => { done = true; });
    await sleep(30);
    expect(done).toBe(false);
    h.grant(s.id, 4096);
    await w;
    expect(done).toBe(true);
    expect(h.overrun).toEqual([]);
    t.close();
  });

  test("ping answers, and the keepalive pings by itself", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 20 });
    expect(await t.ping()).toBeGreaterThanOrEqual(0);
    await sleep(120);
    expect(h.pings).toBeGreaterThanOrEqual(4);
    t.close();
  });

  test("a host that stops answering ends the tunnel", async () => {
    const quiet: Wire = { send: () => {}, onFrame: () => {}, onClose: () => {}, close: () => {} };
    const t = tunnel(quiet, codec, WIN, { pingMs: 10 });
    expect(await t.closed).toBe("the host stopped answering");
  });

  test("the route closing ends every stream, and a new open is refused", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    h.cut("link lost");
    expect(await t.closed).toBe("link lost");
    expect(REASONS[(await s.ended).reason]).toBe("Reset");
    expect(await s.write(bytes(10, 1)).catch((e) => e)).toBeInstanceOf(TunnelError);
    expect(await t.open("127.0.0.1", echoPort).catch((e) => e)).toBeInstanceOf(TunnelError);
  });

  test("a host past the stream window is closed FlowControlError", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    s.onData(async () => { await sleep(1000); });
    for (let i = 0; i < 5; i++) h.inject({ type: "data", streamId: s.id, data: bytes(WIN.maxFrame, i) });
    expect(REASONS[(await s.ended).reason]).toBe("FlowControlError");
    t.close();
  });

  test("end sends half close after the queued bytes; the host's end arrives", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    let n = 0;
    s.onData((d) => { n += d.byteLength; });
    const ended = new Promise<void>((ok) => s.onEnd(ok));
    void s.write(bytes(200 * 1024, 3));
    s.end();
    await ended;
    expect(n).toBe(200 * 1024);
    expect(await s.write(bytes(1, 1)).catch((e) => e)).toBeInstanceOf(TunnelError);
    // both sides half closed: the host sends no Close, the stream ends here by itself
    expect(REASONS[(await s.ended).reason]).toBe("Normal");
    expect(t.size).toBe(0);
    t.close();
  });

  test("bytes that come after a close here still go back on the connection", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    s.close();
    const before = h.connCredit;
    for (let i = 0; i < 6; i++) h.inject({ type: "data", streamId: s.id, data: bytes(WIN.maxFrame, i) });
    await sleep(20);
    expect(h.connCredit - before).toBeGreaterThanOrEqual(WIN.connection / 2);
    t.close();
  });

  test("a send that fails in the middle of a write rejects the write", async () => {
    const h = fakeHost(WIN);
    let sends = 0;
    const wire: Wire = { ...h.wire, send: (b) => { if (++sends > 3) throw new Error("socket gone"); h.wire.send(b); } };
    const t = tunnel(wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    s.onData(() => {});
    const e = await s.write(bytes(WIN.maxFrame * 3, 1)).catch((x) => x);
    expect(e).toBeInstanceOf(TunnelError);
    expect(await t.closed).toContain("send failed");
  });

  test("a reader that fails reads nothing more", async () => {
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const s = await t.open("127.0.0.1", echoPort);
    let calls = 0;
    s.onData(() => { calls++; throw new Error("reader broke"); });
    for (let i = 0; i < 4; i++) h.inject({ type: "data", streamId: s.id, data: bytes(100, i) });
    expect(REASONS[(await s.ended).reason]).toBe("Reset");
    await sleep(20);
    expect(calls).toBe(1);
    t.close();
  });

  test("a Duplex over a stream carries 1 MiB each way to an HTTP echo", async () => {
    const svc = httpServer((req, res) => { const parts: Buffer[] = []; req.on("data", (d) => parts.push(d)); req.on("end", () => res.end(Buffer.concat(parts))); });
    await new Promise<void>((ok) => svc.listen(0, "127.0.0.1", ok));
    const h = fakeHost(WIN), t = tunnel(h.wire, codec, WIN, { pingMs: 60_000 });
    const d = duplexOf(await t.open("127.0.0.1", (svc.address() as any).port));
    const body = Buffer.from(bytes(1024 * 1024, 5));
    const got: Buffer[] = [];
    const done = new Promise<Buffer>((ok) => {
      d.on("data", (c: Buffer) => {
        got.push(c);
        const all = Buffer.concat(got), i = all.indexOf("\r\n\r\n");
        if (i !== -1 && all.length - i - 4 >= body.length) ok(all.subarray(i + 4));
      });
    });
    d.write("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n");
    d.write(body);
    const back = await Promise.race([done, sleep(10_000).then(() => Buffer.alloc(0))]);
    expect(back.length).toBe(body.length);
    expect(Buffer.compare(back, body)).toBe(0);
    expect(h.overrun).toEqual([]);
    d.destroy(); t.close(); svc.close();
  }, 15_000);
});
