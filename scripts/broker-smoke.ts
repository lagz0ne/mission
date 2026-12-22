// End to end on this machine, no other machine: two scratch Paseo daemons, A and B, with B added to A as a host (as
// Mission's daemon has its hosts). A broker runs here, standing in for one on B (B's loopback is this machine's). Home
// opens Paseo's routed tunnel A -> B (server/tunnel-client.ts), keeps a pool of proven streams to the broker
// (server/pool.ts), and a lead's HTTP to the broker's lead port reaches a service at home and comes back: one call, 20 at
// once, an event stream, 1 MiB each way, and 503 once the tunnel is gone. docs/research/controller.md, b-broker.
// Run: bun scripts/broker-smoke.ts (about 30 s). Needs paseo on PATH. Prints PASS or FAIL: n; no folder names.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

import { BROKER, BROKER_OK } from "../server/broker.ts";
import { brokerPool, dialTunnel, toLocal } from "../server/pool.ts";
import { openTunnel, type Tunnel } from "../server/tunnel-client.ts";
import { homeReach } from "../server/daemon-port.ts";

const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "broker-smoke");
const homes = { a: join(base, "a"), b: join(base, "b") }, fakeHome = join(base, "home");
mkdirSync(fakeHome, { recursive: true });
const paseo = (home: string, word: string) => spawnSync("paseo", ["daemon", word, "--home", home], { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome } });
let bad = 0;
const t0 = performance.now();
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log("[" + ((performance.now() - t0) / 1000).toFixed(1) + "s] " + (ok ? "ok   " : "FAIL ") + what.split(base).join("<smoke>")); };
const SECRET = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");

const cleanup: (() => unknown)[] = [];
try {
  // each home listens on its own socket and keeps the relay off, as mission daemon makes a home (cmds/daemon.ts)
  for (const h of Object.values(homes)) {
    paseo(h, "stop"); rmSync(join(h, "hosts.json"), { force: true });
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, "config.json"), JSON.stringify({ daemon: { listen: "unix://" + join(h, "paseo.sock"), relay: { enabled: false } } }));
  }
  for (const [n, h] of Object.entries(homes)) {
    const r = paseo(h, "start");
    line(r.status === 0, "daemon " + n + " start");
    if (r.status !== 0) throw new Error("daemon " + n + ": " + (r.stdout + r.stderr).trim().slice(0, 300));
    cleanup.push(() => paseo(h, "stop"));
  }
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const open = async (home: string) => {
    const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen; // a host link goes to this socket
    const { where: listenAt, legacy: listenToken } = homeReach(home);
    const c: any = createHostClient(listenAt, { clientId: "mission-broker-smoke-" + crypto.randomUUID().slice(0, 8), clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
    await c.connect();
    cleanup.unshift(() => c.close().catch(() => {}));
    return { c, api: createPaseoApi(c), listen };
  };
  const a = await open(homes.a), b = await open(homes.b);
  const selfB = (await b.api.hosts.list()).self;
  const added = await a.api.hosts.add({ connection: b.listen, label: "b" });
  cleanup.unshift(() => a.api.hosts.remove(added.registrationId).catch(() => {}));
  let row: any = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await a.api.hosts.list()).hosts.find((h: any) => h.registrationId === added.registrationId) ?? row; }
  line(row.status === "online", "A's link to B: " + row.status);

  // the service at home
  const svc = createServer((req, res) => {
    if (req.url === "/sse") { res.writeHead(200, { "content-type": "text/event-stream" }); let n = 0; const t = setInterval(() => { res.write("data: " + ++n + "\n\n"); if (n === 3) { clearInterval(t); res.end(); } }, 20); return; }
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => { const body = Buffer.concat(parts); res.setHeader("x-auth", req.headers.authorization ?? ""); res.end(body); });
  });
  await new Promise<void>((ok) => svc.listen(0, "127.0.0.1", ok));
  cleanup.unshift(() => svc.close());
  const svcPort = (svc.address() as any).port;

  // the broker, as on B
  const file = join(base, "mission-broker.cjs");
  writeFileSync(file, BROKER);
  const br = spawn("node", [file, "0", "0"], { stdio: ["pipe", "pipe", "inherit"] });
  cleanup.unshift(() => br.kill());
  const first = await new Promise<string>((ok) => { let o = ""; br.stdout!.on("data", (d) => { o += d; const l = o.split("\n").find((x) => x.startsWith("mission-broker-ok") || x.startsWith("mission-broker-failed")); if (l !== undefined) ok(l); }); br.stdin!.write(SECRET + "\n"); });
  const [okWord, lp, pp] = first.split(" ");
  line(okWord === BROKER_OK, "broker up (node)");
  const leadPort = Number(lp), poolPort = Number(pp);

  // home: tunnel A -> B, the pool over it
  let tun: Tunnel = await openTunnel(a.c, selfB.serverId);
  line(true, "tunnel A -> B");
  const pool = brokerPool({ dial: dialTunnel(() => tun, poolPort), secret: SECRET, serve: toLocal(() => svcPort), size: 4 });
  cleanup.unshift(() => pool.close());
  await pool.ready(15_000);
  line(pool.state().idle > 0, "pool ready: " + pool.state().idle + " proven streams");

  const call = (path: string, body?: Buffer) => new Promise<{ status: number; body: Buffer; auth: string }>((ok, no) => {
    const r = request({ host: "127.0.0.1", port: leadPort, path, method: body ? "POST" : "GET", agent: false, headers: { authorization: "Bearer smoke" } }, (res) => {
      const parts: Buffer[] = []; res.on("data", (d) => parts.push(d)); res.on("end", () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(parts), auth: String(res.headers["x-auth"] ?? "") }));
    });
    r.on("error", no); r.end(body);
  });
  const one = await call("/mcp", Buffer.from("{\"jsonrpc\":\"2.0\",\"id\":1}"));
  line(one.status === 200 && one.body.toString() === "{\"jsonrpc\":\"2.0\",\"id\":1}" && one.auth === "Bearer smoke", "a lead's call through the tunnel and back");
  const many = await Promise.all(Array.from({ length: 20 }, (_, i) => call("/mcp", Buffer.from(String(i)))));
  line(many.every((r, i) => r.body.toString() === String(i)), "20 calls at once");
  const sse = await call("/sse");
  line(sse.body.toString() === "data: 1\n\ndata: 2\n\ndata: 3\n\n", "an event stream");
  const big = Buffer.alloc(1024 * 1024); for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 255;
  const bigBack = await Promise.race([call("/mcp", big), Bun.sleep(15_000).then(() => null)]);
  if (bigBack === null) console.log("stall: tunnel " + JSON.stringify(tun.stats()) + " pool " + JSON.stringify(pool.state()));
  line(bigBack !== null && Buffer.compare(bigBack.body, big) === 0, "1 MiB each way");

  tun.close("smoke: tunnel gone");
  await Bun.sleep(300);
  const s0 = performance.now();
  const down = await call("/mcp", Buffer.from("x"));
  line(down.status === 503 && performance.now() - s0 < 3000, "tunnel gone: 503 in " + Math.round(performance.now() - s0) + " ms");
  tun = await openTunnel(a.c, selfB.serverId);
  await pool.ready(15_000);
  const back = await call("/mcp", Buffer.from("again"));
  line(back.body.toString() === "again", "a new tunnel: the pool fills again and calls work");
  tun.close();
} catch (e) {
  line(false, (e as Error).message ?? String(e));
} finally {
  for (const c of cleanup) { try { await c(); } catch { /* gone */ } }
}
console.log(bad === 0 ? "PASS" : "FAIL: " + bad);
process.exit(bad === 0 ? 0 : 1);
