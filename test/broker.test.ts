// server/broker.ts on this machine (node or bun runs it, as on a host) with server/pool.ts at home over plain TCP: a
// lead's HTTP reaches the service through the broker and back; the challenge keeps out anyone without the secret.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, connect } from "node:net";
import { createServer as httpServer, request, Agent, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BROKER, BROKER_OK, BROKER_FAILED } from "../server/broker.ts";
import { brokerPool, toLocal, type Pool } from "../server/pool.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-broker-"));
const file = join(dir, "mission-broker.cjs");
writeFileSync(file, BROKER);
const SECRET = "s".repeat(16) + crypto.randomUUID().replaceAll("-", "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** starts a broker; resolves its first line */
function broker(args: string[], secret = SECRET, env: Record<string, string> = {}): Promise<{ p: ChildProcess; line: string }> {
  const p = spawn(process.execPath, [file, ...args], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
  return new Promise((ok) => {
    let out = "";
    p.stdout!.on("data", (d) => { out += d; const l = out.split("\n").find((x) => x.startsWith("mission-broker-ok") || x.startsWith("mission-broker-failed")); if (l !== undefined) ok({ p, line: l }); });
    p.stdin!.write(secret + "\n");
  });
}

/** the service at home: echoes method, path and the bearer; /sse sends three events */
let svc: HttpServer, svcPort = 0;
let b: { p: ChildProcess; line: string }, leadPort = 0, poolPort = 0, pool: Pool;
beforeAll(async () => {
  svc = httpServer((req, res) => {
    if (req.url === "/sse") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      const t = setInterval(() => { res.write("data: " + ++n + "\n\n"); if (n === 3) { clearInterval(t); res.end(); } }, 10);
      return;
    }
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ method: req.method, path: req.url, auth: req.headers.authorization ?? "", body })); });
  });
  await new Promise<void>((ok) => svc.listen(0, "127.0.0.1", ok));
  svcPort = (svc.address() as any).port;
  b = await broker(["0", "0"], SECRET, { MISSION_BROKER_WAIT_MS: "300" });
  const m = b.line.split(" ");
  expect(m[0]).toBe(BROKER_OK);
  leadPort = Number(m[1]); poolPort = Number(m[2]);
  pool = brokerPool({ dial: async () => connect(poolPort, "127.0.0.1"), secret: SECRET, serve: toLocal(() => svcPort), size: 3 });
  await pool.ready(5000);
});
afterAll(() => { pool?.close(); b?.p.kill(); svc?.close(); rmSync(dir, { recursive: true, force: true }); });

function call(path: string, o: { agent?: Agent; body?: string; port?: number } = {}): Promise<{ status: number; text: string }> {
  return new Promise((ok, no) => {
    const r = request({ host: "127.0.0.1", port: o.port ?? leadPort, path, method: o.body ? "POST" : "GET", agent: o.agent ?? false, headers: { authorization: "Bearer t0k" } }, (res) => {
      let text = "";
      res.on("data", (d) => { text += d; });
      res.on("end", () => ok({ status: res.statusCode ?? 0, text }));
    });
    r.on("error", no);
    r.end(o.body);
  });
}

describe("broker and pool", () => {
  test("a lead's request reaches the service and comes back", async () => {
    const r = await call("/mcp", { body: "{\"jsonrpc\":\"2.0\"}" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ method: "POST", path: "/mcp", auth: "Bearer t0k", body: "{\"jsonrpc\":\"2.0\"}" });
  });

  test("20 leads at once", async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => call("/mcp?i=" + i, { body: String(i) })));
    rs.forEach((r, i) => expect(JSON.parse(r.text).body).toBe(String(i)));
  });

  test("keep-alive: three requests on one connection", async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    for (let i = 0; i < 3; i++) expect(JSON.parse((await call("/k" + i, { agent })).text).path).toBe("/k" + i);
    agent.destroy();
  });

  test("an event stream passes as it comes", async () => {
    const r = await call("/sse");
    expect(r.text).toBe("data: 1\n\ndata: 2\n\ndata: 3\n\n");
  });

  test("a 1 MiB reply arrives whole when the service closes right after it", async () => {
    const big = Buffer.alloc(1024 * 1024, 7);
    const svc2 = httpServer((_req, res) => { res.setHeader("connection", "close"); res.end(big); });
    await new Promise<void>((ok) => svc2.listen(0, "127.0.0.1", ok));
    const b4 = await broker(["0", "0"], SECRET, { MISSION_BROKER_WAIT_MS: "300" });
    const [, lp, pp] = b4.line.split(" ").map(Number);
    const p4 = brokerPool({ dial: async () => connect(pp, "127.0.0.1"), secret: SECRET, serve: toLocal(() => (svc2.address() as any).port), size: 1 });
    await p4.ready(5000);
    const r = await new Promise<number>((ok, no) => {
      const q = request({ host: "127.0.0.1", port: lp, path: "/", agent: false }, (res) => { let n = 0; res.on("data", (d) => { n += d.length; }); res.on("end", () => ok(n)); });
      q.on("error", no); q.end();
    });
    expect(r).toBe(big.length);
    p4.close(); b4.p.kill(); svc2.close();
  });

  test("silent lead connections do not starve the pool", async () => {
    const b5 = await broker(["0", "0"], SECRET, { MISSION_BROKER_WAIT_MS: "300", MISSION_BROKER_FIRST_MS: "300" });
    const [, lp, pp] = b5.line.split(" ").map(Number);
    const p5 = brokerPool({ dial: async () => connect(pp, "127.0.0.1"), secret: SECRET, serve: toLocal(() => svcPort), size: 2 });
    await p5.ready(5000);
    const silent = Array.from({ length: 4 }, () => connect(lp, "127.0.0.1"));
    await sleep(150);
    // home heard LEAD on each joined stream and dialed more
    expect(p5.state().served).toBeGreaterThanOrEqual(2);
    await sleep(500);
    const r = await call("/mcp", { port: lp, body: "after" });
    expect(JSON.parse(r.text).body).toBe("after");
    silent.forEach((s) => s.destroy()); p5.close(); b5.p.kill();
  });

  // what Claude Code and Codex send at a session's start, and what a running session sends (measured 12-27)
  const rpc = (method: string, params: object = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const alone = async (env: Record<string, string>) => {
    const x = await broker(["0", "0"], SECRET, env), [, lp, pp] = x.line.split(" ").map(Number);
    return { lp, kill: () => x.p.kill(), out: (f: (l: string) => void) => { x.p.stdout!.on("data", (d) => f(String(d))); }, home: () => brokerPool({ dial: async () => connect(pp, "127.0.0.1"), secret: SECRET, serve: toLocal(() => svcPort), size: 2 }) };
  };
  const timed = async <T>(p: Promise<T>): Promise<{ r: T; ms: number }> => { const at = Date.now(), r = await p; return { r, ms: Date.now() - at }; };

  test("home comes back after 40 s: a session that started meanwhile has its tools; a call of a running one had its 503 after 2 s", async () => {
    // the broker as a host runs it, with its own times
    const h = await alone({});
    // one start of Claude Code: a try lasts 30 s, the next one comes 0.5 s later
    const start = async (): Promise<{ status: number; text: string; tries: number }> => {
      for (let tries = 1; ; tries++) {
        const got = await new Promise<{ status: number; text: string } | null>((ok) => {
          const q = request({ host: "127.0.0.1", port: h.lp, path: "/mcp", method: "POST", agent: false, headers: { authorization: "Bearer t0k" } }, (res) => { let text = ""; res.on("data", (d) => { text += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, text })); });
          const t = setTimeout(() => { q.destroy(); ok(null); }, 30_000);
          q.on("close", () => clearTimeout(t)); q.on("error", () => ok(null));
          q.end(rpc("initialize"));
        });
        if (got) return { ...got, tries };
        await sleep(500);
      }
    };
    const began = timed(start());
    const one = await timed(call("/mcp", { port: h.lp, body: rpc("tools/call", { name: "status" }) }));
    await sleep(35_000 - one.ms);
    const two = await timed(call("/mcp", { port: h.lp, body: rpc("mission/hold") }));
    for (const c of [one, two]) { expect(c.r).toEqual({ status: 503, text: "mission: home not reached\n" }); expect(c.ms).toBeGreaterThan(1900); expect(c.ms).toBeLessThan(3000); }
    await sleep(40_000 - 35_000 - two.ms);
    const p = h.home();
    const s = await began;
    expect([s.r.status, s.r.tries, JSON.parse(s.r.text)]).toEqual([200, 2, { method: "POST", path: "/mcp", auth: "Bearer t0k", body: rpc("initialize") }]);
    expect(s.ms).toBeGreaterThan(39_000); expect(s.ms).toBeLessThan(43_000);
    expect((await call("/mcp", { port: h.lp, body: rpc("tools/call", { name: "status" }) })).status).toBe(200);
    p.close(); h.kill();
  }, 60_000);

  test("home away: only the requests of a session's start wait, also in pieces and for a granted server", async () => {
    const h = await alone({ MISSION_BROKER_WAIT_MS: "300", MISSION_BROKER_HOLD_MS: "3000" });
    const held = ["server/discover", "initialize", "notifications/initialized", "tools/list"].map((m) => call(m === "tools/list" ? "/s/docs" : "/mcp", { port: h.lp, body: rpc(m) }));
    // a request whose bytes come one part at a time
    const text = rpc("initialize", { note: "é" }), n = Buffer.byteLength(text);
    const parts = new Promise<string>((ok) => {
      const c = connect(h.lp, "127.0.0.1"); let got = "";
      c.on("data", (d) => { got += d; if (got.includes("t0k")) c.destroy(); }); c.on("close", () => ok(got)); c.on("error", () => {});
      const all = Buffer.from("POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\nCONTENT-LENGTH: " + n + "\r\n\r\n" + text);
      [all.subarray(0, 20), all.subarray(20, all.length - 5), all.subarray(all.length - 5)].forEach((b, i) => setTimeout(() => c.write(b), i * 60));
    });
    // the word initialize inside a call, a batch, no JSON, a big call, a GET
    const others = [rpc("tools/call", { name: "send", arguments: { method: "initialize", text: "\"method\":\"initialize\"" } }), "[" + rpc("initialize") + "]", "initialize", rpc("tools/call", { text: "x".repeat(300_000) }), undefined];
    const quick = await timed(Promise.all(others.map((body) => call("/mcp", { port: h.lp, body }))));
    expect(quick.r.map((r) => r.status)).toEqual([503, 503, 503, 503, 503]);
    expect(quick.ms).toBeLessThan(1500);
    const p = h.home();
    expect((await Promise.all(held)).map((r) => [r.status, JSON.parse(JSON.parse(r.text).body).method])).toEqual([[200, "server/discover"], [200, "initialize"], [200, "notifications/initialized"], [200, "tools/list"]]);
    expect(await parts).toContain("HTTP/1.1 200");
    p.close(); h.kill();
  });

  test("home comes back: 20 held starts and 10 calls each get a stream, the calls first; a client that went takes none", async () => {
    const h = await alone({ MISSION_BROKER_WAIT_MS: "1500", MISSION_BROKER_HOLD_MS: "8000" });
    const order: string[] = [], one = async (m: string, i: number) => { const r = await call("/mcp?i=" + i, { port: h.lp, body: rpc(m, { i }) }); order.push(m); return [r.status, JSON.parse(r.text).body === rpc(m, { i })]; };
    const starts = Array.from({ length: 20 }, (_, i) => one(i % 2 ? "initialize" : "tools/list", i));
    const gone = Array.from({ length: 10 }, () => { const c = connect(h.lp, "127.0.0.1"), body = rpc("initialize"); c.on("error", () => {}); c.write("POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Length: " + body.length + "\r\n\r\n" + body); return c; });
    await sleep(300);
    // half of them end their side, half cut the connection
    gone.forEach((c, i) => (i % 2 ? c.destroy() : c.end()));
    const calls = Array.from({ length: 10 }, (_, i) => one("tools/call", 100 + i));
    await sleep(300);
    const p = h.home();
    expect(await Promise.all([...starts, ...calls])).toEqual(Array.from({ length: 30 }, () => [200, true]));
    // two streams at once: the first eight answers are of the ten calls
    expect(order.slice(0, 8)).toEqual(Array.from({ length: 8 }, () => "tools/call"));
    await p.ready(5000); await sleep(100);
    expect(p.state()).toMatchObject({ idle: 2, served: 30 });
    p.close(); h.kill();
  });

  test("what the broker cannot tell soon has its 503 after the wait of today, and it says no word of a request", async () => {
    const h = await alone({ MISSION_BROKER_WAIT_MS: "400", MISSION_BROKER_HOLD_MS: "5000" }), said: string[] = [];
    h.out((l) => said.push(l));
    const raw = (parts: string[]) => new Promise<{ got: string; ms: number }>((ok) => {
      const c = connect(h.lp, "127.0.0.1"), at = Date.now(); let got = "";
      c.on("data", (d) => { got += d; }); c.on("error", () => {}); c.on("close", () => ok({ got, ms: Date.now() - at }));
      parts.forEach((x, i) => setTimeout(() => { if (!c.destroyed) c.write(x); }, i * 250));
    });
    const body = rpc("initialize"), head = (n: number) => "POST /mcp HTTP/1.1\r\nAuthorization: Bearer t0k-secret\r\nContent-Length: " + n + "\r\n\r\n";
    const all = await Promise.all([
      raw(["POST /mcp HTTP/1.1\r\nAuthorization: Bearer t0k-secret\r\n"]), // no end of the head
      raw([head(body.length) + body.slice(0, 20), body.slice(20, 30), body.slice(30)]), // too slow
      raw([head(20_000) + rpc("initialize", { x: "y".repeat(20_000) }).slice(0, 20_000)]), // a start as big as no start is
      raw([head(body.length) + "{" + body.slice(1, -1) + "x"]), // no JSON
      raw(["POST /mcp HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n" + body.length.toString(16) + "\r\n" + body + "\r\n0\r\n\r\n"]), // no length
    ]);
    for (const r of all) { expect(r.got).toStartWith("HTTP/1.1 503 "); expect(r.ms).toBeGreaterThan(300); expect(r.ms).toBeLessThan(1500); }
    // a held one that sends on past the limit
    const more = await raw([head(body.length) + body, "z".repeat(20_000)]);
    expect(more.got).toStartWith("HTTP/1.1 503 "); expect(more.ms).toBeLessThan(1500);
    expect(said.join("")).not.toMatch(/t0k|Bearer|initialize/);
    h.kill();
  });

  test("home does not come: a held start ends with the 503 too, and one whose client let go takes no stream", async () => {
    const h = await alone({ MISSION_BROKER_WAIT_MS: "200", MISSION_BROKER_HOLD_MS: "900" });
    const r = await timed(call("/mcp", { port: h.lp, body: rpc("initialize") }));
    expect(r.r.status).toBe(503); expect(r.ms).toBeGreaterThan(800);
    const c = connect(h.lp, "127.0.0.1"), body = rpc("initialize");
    c.write("POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Length: " + body.length + "\r\n\r\n" + body);
    await sleep(300); c.destroy(); await sleep(100);
    const p = h.home();
    await p.ready(5000); await sleep(200);
    expect(p.state()).toMatchObject({ idle: 2, served: 0 });
    p.close(); h.kill();
  });

  test("streams home closed while idle are not handed to a lead", async () => {
    const b6 = await broker(["0", "0"], SECRET, { MISSION_BROKER_WAIT_MS: "300" });
    const [, lp, pp] = b6.line.split(" ").map(Number);
    const p6 = brokerPool({ dial: async () => connect(pp, "127.0.0.1"), secret: SECRET, serve: toLocal(() => svcPort), size: 2 });
    await p6.ready(5000);
    p6.close();
    await sleep(100);
    const r = await call("/mcp", { port: lp });
    expect(r.status).toBe(503);
    b6.p.kill();
  });

  test("the pool fills again after use", async () => {
    await sleep(100);
    expect(pool.state().idle).toBe(3);
    expect(pool.state().served).toBeGreaterThan(20);
  });

  test("a dialer without the secret gets no lead's bytes, and the lead gets 503", async () => {
    const b2 = await broker(["0", "0"], SECRET, { MISSION_BROKER_WAIT_MS: "300" });
    const [, lp, pp] = b2.line.split(" ").map(Number);
    const bad = brokerPool({ dial: async () => connect(pp, "127.0.0.1"), secret: "x".repeat(40), serve: () => { throw new Error("served without the secret"); }, size: 2, backoff: [50] });
    await sleep(200);
    expect(bad.state().up).toBe(false);
    expect(bad.state().lastError).toContain("refused");
    const r = await call("/mcp", { port: lp });
    expect(r.status).toBe(503);
    expect(r.text).toBe("mission: home not reached\n");
    bad.close(); b2.p.kill();
  });

  test("a raw dialer that writes first is closed", async () => {
    const s = connect(poolPort, "127.0.0.1");
    const closed = new Promise<string>((ok) => { let got = ""; s.on("data", (d) => { got += d; }); s.on("close", () => ok(got)); });
    s.write("GET / HTTP/1.1\r\n\r\n");
    const got = await closed;
    expect(got.startsWith("MISSION-BROKER 1 ")).toBe(true);
    expect(got.split("\n")).not.toContain("OK");
  });

  test("home down: a lead gets 503 inside the wait", async () => {
    const b3 = await broker(["0", "0"], SECRET, { MISSION_BROKER_WAIT_MS: "300" });
    const lp = Number(b3.line.split(" ")[1]);
    const t0 = performance.now();
    const r = await call("/mcp", { port: lp });
    expect(r.status).toBe(503);
    expect(performance.now() - t0).toBeLessThan(2000);
    b3.p.kill();
  });

  test("a port taken first: the broker does not start", async () => {
    const at = Date.now(), r = await broker([String(leadPort), "0"], SECRET, { MISSION_BROKER_PORT_MS: "700" });
    expect(r.line).toStartWith(BROKER_FAILED + " lead port: ");
    // it waited for the port first
    expect(Date.now() - at).toBeGreaterThan(600);
  });

  test("a broker that gets no secret ends", async () => {
    const p = spawn(process.execPath, [file, "0", "0"], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, MISSION_BROKER_ASK_MS: "300" } });
    let out = "";
    p.stdout!.on("data", (d) => { out += d; });
    expect(await new Promise((ok) => p.once("exit", ok))).toBe(1);
    expect(out).toContain(BROKER_FAILED + " no secret came");
  });

  test("a short secret is refused", async () => {
    const r = await broker(["0", "0"], "short");
    expect(r.line.startsWith(BROKER_FAILED)).toBe(true);
  });
});
