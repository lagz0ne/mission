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
