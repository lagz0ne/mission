// The broker on a host (docs/research/controller.md, part 1, pick A): the way back from a lead there to the controller
// at home, with no ssh. Home can only dial into a host (Paseo's routed tunnel), so the host side waits: the broker listens
// on two loopback ports. Home dials the pool port through the tunnel and keeps idle streams there, each proven with an
// HMAC of the broker's nonce under a secret home gave the broker on stdin. A lead dials the lead port, and the broker joins
// that connection to one idle stream: bytes pass as they are (HTTP, SSE), and home serves them (lead-mcp, tokens as today).
// Prior art: frp, chisel R:, ngrok, inlets. Another local user who dials the pool port has no secret, so it never gets a
// lead's bytes; one who takes a port first makes the broker fail to start, and home hands out no URL.
// The code runs on the host under node 18+ or bun (the shim's launcher), so it needs no dependency: CommonJS, node: only.

/** The broker's output lines that home reads (from the terminal it runs in). */
export const BROKER_OK = "mission-broker-ok", BROKER_FAILED = "mission-broker-failed", BROKER_ASK = "mission-broker-secret?";
/** The first line home reads on a pool stream, then the nonce. */
export const BROKER_BANNER = "MISSION-BROKER 1";

/** mission-broker.cjs: argv lead port, pool port (0: any); the secret is the first line on stdin; stdin's end stops it. */
export const BROKER = String.raw`"use strict";
const net = require("node:net");
const crypto = require("node:crypto");
// the last two words: run as a file (node mission-broker.cjs L P) or as code (node -e <code> -- L P)
const [leadPort, poolPort] = process.argv.slice(-2).map(Number);
const WAIT_MS = Number(process.env.MISSION_BROKER_WAIT_MS) || 2000;
const FIRST_MS = Number(process.env.MISSION_BROKER_FIRST_MS) || 30000;
const MAX_IDLE = 32;
// how long it waits for a lead port that is still taken: an old broker that home ended may need a moment to go
const PORT_MS = Number(process.env.MISSION_BROKER_PORT_MS) || 8000;
// with no pool stream from home for this long, the broker goes: it frees the lead port for the next one home starts
const LONE_MS = Number(process.env.MISSION_BROKER_LONE_MS) || 120000;
let up = false, pairs = 0, lastHome = Date.now(), portBy = 0;
const idle = [], waiting = [];
let secret = "";
const say = (s) => process.stdout.write(s + "\n");
// before the ports are up a failure ends the broker; after, an error is said and it goes on (an exit would free the
// lead port for someone else to take, with the leads' tokens coming to it)
const fail = (why) => { if (up) { say("mission-broker-error " + why); return; } say("${BROKER_FAILED} " + why); process.exit(1); };
const BUSY = "mission: home not reached\n";
// a clean end passes on as an end (pipe), so bytes still on their way are not cut; an abort ends both at once. Home
// hears LEAD first, so it counts the stream as taken; a lead that sends nothing in FIRST_MS is dropped (it would hold
// the stream). A pair whose tunnel stalls ends when Paseo's host closes the quiet session (45 s) and its sockets.
function join(lead, pool) {
  pairs++;
  pool.once("close", () => { pairs--; lastHome = Date.now(); });
  pool.removeAllListeners("data"); pool.removeAllListeners("end");
  pool.write("LEAD\n");
  const quiet = setTimeout(() => { lead.destroy(); pool.destroy(); }, FIRST_MS);
  lead.once("data", () => clearTimeout(quiet));
  lead.once("close", () => clearTimeout(quiet));
  lead.pipe(pool); pool.pipe(lead);
  const after = (a, b) => () => { if (!a.readableEnded || a.errored) b.destroy(); else setTimeout(() => b.destroy(), 30000).unref(); };
  lead.on("close", after(lead, pool)); pool.on("close", after(pool, lead));
}
function give(p) {
  const w = waiting.shift();
  if (w) { clearTimeout(w.timer); join(w.sock, p); return; }
  if (idle.length >= MAX_IDLE) { p.destroy(); return; }
  idle.push(p);
  const out = () => { const i = idle.indexOf(p); if (i !== -1) idle.splice(i, 1); };
  // an idle stream reads on, so an end from home is seen; home says nothing there, so any byte is not home
  p.on("data", () => { out(); p.destroy(); });
  p.on("end", () => { out(); p.destroy(); });
  p.once("close", out);
  p.resume();
}
const pool = net.createServer((s) => {
  s.on("error", () => {});
  s.setNoDelay(true);
  const nonce = crypto.randomBytes(16).toString("hex");
  s.write("${BROKER_BANNER} " + nonce + "\n");
  let buf = Buffer.alloc(0);
  const t = setTimeout(() => s.destroy(), 10000);
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    const i = buf.indexOf(10);
    if (i === -1) { if (buf.length > 200) s.destroy(); return; }
    s.removeListener("data", onData); clearTimeout(t); s.pause();
    const got = Buffer.from(buf.subarray(0, i).toString().trim());
    const want = Buffer.from(crypto.createHmac("sha256", secret).update(nonce).digest("hex"));
    // home says nothing more until a lead's bytes come back: anything else is not home
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want) || buf.length > i + 1) { s.end("NO\n"); setTimeout(() => s.destroy(), 1000); return; }
    s.write("OK\n");
    lastHome = Date.now();
    give(s);
  };
  s.on("data", onData);
});
const leads = net.createServer((l) => {
  l.on("error", () => {});
  const p = idle.shift();
  if (p) { join(l, p); return; }
  const w = { sock: l, timer: setTimeout(() => {
    const i = waiting.indexOf(w);
    if (i !== -1) waiting.splice(i, 1);
    l.end("HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nContent-Length: " + BUSY.length + "\r\nConnection: close\r\n\r\n" + BUSY);
  }, WAIT_MS) };
  waiting.push(w);
  l.once("close", () => { const i = waiting.indexOf(w); if (i !== -1) { clearTimeout(w.timer); waiting.splice(i, 1); } });
});
pool.maxConnections = 64;
leads.maxConnections = 256;
pool.on("error", (e) => fail("pool port: " + e.message));
leads.on("error", (e) => {
  if (!up && e.code === "EADDRINUSE" && Date.now() < portBy) { setTimeout(() => leads.listen(leadPort, "127.0.0.1"), 200); return; }
  fail("lead port: " + e.message);
});
leads.on("listening", () => { up = true; say("${BROKER_OK} " + leads.address().port + " " + pool.address().port); });
let line = "";
// in a terminal the secret is read with echo off (raw), where Enter comes as \r
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
// home sends the secret only after this line, so no echo can show it
say("${BROKER_ASK}");
// home went away before it gave the secret: nothing else ends this terminal
setTimeout(() => { if (secret === "") fail("no secret came"); }, Number(process.env.MISSION_BROKER_ASK_MS) || 60000).unref();
process.stdin.on("data", (d) => {
  if (secret !== "") return;
  line += d;
  const i = line.search(/[\r\n]/);
  if (i === -1) return;
  secret = line.slice(0, i).trim();
  line = "";
  if (secret.length < 32) fail("a secret of 32 signs or more on stdin");
  pool.listen(poolPort, "127.0.0.1", () => { portBy = Date.now() + PORT_MS; leads.listen(leadPort, "127.0.0.1"); });
});
process.stdin.on("end", () => process.exit(0));
setInterval(() => { if (up && idle.length === 0 && pairs === 0 && Date.now() - lastHome > LONE_MS) { say("mission-broker-alone no stream from home in " + LONE_MS + " ms"); process.exit(0); } if (idle.length > 0) lastHome = Date.now(); }, 5000).unref();
`;
