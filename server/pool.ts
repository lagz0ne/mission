// The pool at home (docs/research/controller.md, part 1, pick A): idle streams to a host's broker, each proven by the
// broker's challenge, waiting for a lead's bytes; the first bytes hand the stream to serve (lead-mcp today). It dials
// again as streams are taken, and with a backoff while the broker or the host cannot be reached. A dial is a function,
// so the same pool runs over Paseo's routed tunnel (dialTunnel) and over plain TCP in the tests.
import { createHmac } from "node:crypto";
import { connect } from "node:net";
import { Duplex } from "node:stream";

import { BROKER_BANNER } from "./broker.ts";
import type { Tunnel, TunnelStream } from "./tunnel-client.ts";

export type Dial = () => Promise<Duplex>;
export interface PoolState { idle: number; up: boolean; lastError: string; served: number }
export interface Pool { state(): PoolState; ready(ms?: number): Promise<void>; close(): void }

const BACKOFF = [250, 1000, 2000, 5000, 10_000];

/** One line from a duplex (pausing it after), with what came after the line put back. */
function readLine(d: Duplex, ms: number, max = 200): Promise<string> {
  return new Promise((ok, no) => {
    let buf = Buffer.alloc(0);
    const done = (e: Error | null, line?: string): void => {
      clearTimeout(t); d.removeListener("data", on); d.removeListener("close", gone); d.removeListener("error", gone);
      d.pause();
      if (e) no(e); else ok(line ?? "");
    };
    const on = (c: Buffer): void => {
      buf = Buffer.concat([buf, c]);
      const i = buf.indexOf(10);
      if (i === -1) { if (buf.length > max) done(new Error("a line too long from the broker")); return; }
      const rest = buf.subarray(i + 1);
      // listener off and paused first: an unshift while flowing emits again at once
      done(null, buf.subarray(0, i).toString("utf8").trim());
      if (rest.length > 0) d.unshift(rest);
    };
    const gone = (): void => done(new Error("the broker closed the stream"));
    const t = setTimeout(() => done(new Error("no answer from the broker in " + ms + " ms")), ms);
    (t as unknown as { unref?: () => void }).unref?.();
    d.on("data", on); d.once("close", gone); d.once("error", gone);
    d.resume();
  });
}

/** The answer to the broker's nonce: hex HMAC-SHA256 under the secret (as the broker checks it). */
export const proof = (secret: string, nonce: string): string => createHmac("sha256", secret).update(nonce).digest("hex");

/** One proven stream: dial, read the banner, answer, read OK. */
async function provenStream(dial: Dial, secret: string, ms: number): Promise<Duplex> {
  const d = await dial();
  try {
    const banner = await readLine(d, ms);
    if (!banner.startsWith(BROKER_BANNER + " ")) throw new Error("not a mission broker: " + banner.slice(0, 40));
    d.write(proof(secret, banner.slice(BROKER_BANNER.length + 1)) + "\n");
    const ok = await readLine(d, ms);
    if (ok !== "OK") throw new Error("the broker refused the proof");
    return d;
  } catch (e) { d.destroy(); throw e; }
}

export function brokerPool(o: { dial: Dial; secret: string; serve: (lead: Duplex) => void; size?: number; ms?: number; backoff?: number[] }): Pool {
  const size = o.size ?? 4, ms = o.ms ?? 10_000, backoff = o.backoff ?? BACKOFF;
  const st: PoolState = { idle: 0, up: false, lastError: "", served: 0 };
  let dialing = 0, fails = 0, closed = false, wake: ReturnType<typeof setTimeout> | null = null;
  const live = new Set<Duplex>();
  const waiters: (() => void)[] = [];
  const fill = (): void => {
    if (closed || wake !== null) return;
    while (st.idle + dialing < size) {
      dialing++;
      provenStream(o.dial, o.secret, ms).then((d) => {
        dialing--; fails = 0; st.up = true; st.lastError = "";
        if (closed) { d.destroy(); return; }
        st.idle++; live.add(d);
        // a stream the tunnel ends while it waits is only taken out of the pool
        d.on("error", () => {});
        for (const w of waiters.splice(0)) w();
        let taken = false;
        d.once("close", () => { live.delete(d); if (!taken) { st.idle--; fill(); } });
        // the broker says LEAD when it joins a lead to this stream: taken; the lead's bytes follow (readLine puts back
        // what came after the line)
        readLine(d, 2 ** 31 - 1, 16).then((word) => {
          if (word !== "LEAD") { d.destroy(); return; }
          taken = true; st.idle--; st.served++;
          o.serve(d);
          fill();
        }, () => { /* closed while it waited: the close handler takes it out */ });
      }, (e: Error) => {
        dialing--;
        st.lastError = e.message;
        if (st.idle === 0) st.up = false;
        if (closed || wake !== null) return;
        const wait = backoff[Math.min(fails++, backoff.length - 1)];
        wake = setTimeout(() => { wake = null; fill(); }, wait);
        (wake as unknown as { unref?: () => void }).unref?.();
      });
    }
  };
  fill();
  return {
    state: () => ({ ...st }),
    ready: (wait = ms) => new Promise<void>((ok, no) => {
      if (st.idle > 0) { ok(); return; }
      const t = setTimeout(() => no(new Error("no stream to the broker in " + wait + " ms" + (st.lastError ? ": " + st.lastError : ""))), wait);
      waiters.push(() => { clearTimeout(t); ok(); });
    }),
    close: () => { closed = true; if (wake) clearTimeout(wake); for (const d of live) d.destroy(); live.clear(); },
  };
}

/** Two streams joined both ways. A clean end passes on as an end (pipe ends the other after its bytes), so a reply
 *  still on its way through the tunnel is not cut; an abort or an error ends both at once; a side left open after
 *  the other ended cleanly goes after 30 s. */
export function splice(a: Duplex, b: Duplex): void {
  a.pipe(b); b.pipe(a);
  a.on("error", () => {}); b.on("error", () => {});
  const after = (x: Duplex, y: Duplex) => (): void => {
    if (!x.readableEnded || x.errored) { y.destroy(); return; }
    const t = setTimeout(() => y.destroy(), 30_000);
    (t as unknown as { unref?: () => void }).unref?.();
  };
  a.once("close", after(a, b)); b.once("close", after(b, a));
}

/** serve for the mission service: the lead's bytes go to lead-mcp on this machine's loopback, as they are. */
export function toLocal(port: () => number): (lead: Duplex) => void {
  return (lead) => {
    const p = port();
    if (!p) { lead.destroy(); return; }
    const t = connect(p, "127.0.0.1");
    t.setNoDelay(true);
    splice(lead, t);
  };
}

/** A tunnel stream as a node Duplex: writes wait for the host's credit, reads hold the credit until node reads them. */
export function duplexOf(s: TunnelStream): Duplex {
  let more: (() => void) | null = null, ended = false;
  const d = new Duplex({
    write(chunk: Buffer, _enc, cb) { s.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)).then(() => cb(), (e) => cb(e)); },
    final(cb) { s.end(); cb(); },
    read() { const m = more; more = null; m?.(); },
    destroy(err, cb) { s.close(); cb(err); },
  });
  s.onData((b) => {
    if (d.push(Buffer.from(b.buffer, b.byteOffset, b.byteLength))) return;
    return new Promise<void>((go) => { more = go; });
  });
  s.onEnd(() => { if (!ended) { ended = true; d.push(null); } });
  void s.ended.then((e) => {
    if (e.reason === 0) { if (!ended) { ended = true; d.push(null); } }
    else d.destroy(new Error("tunnel stream ended: " + e.message));
  });
  return d;
}

/** A dial over a tunnel to the broker's pool port on the host. */
export const dialTunnel = (t: () => Tunnel, poolPort: number): Dial => async () => duplexOf(await t().open("127.0.0.1", poolPort));
