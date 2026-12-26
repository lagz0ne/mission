// The controller's hold on one host (server/host-broker.ts keepHost), end to end on this machine: two scratch Paseo
// daemons, B added to A as a host. keepHost starts the broker in a Paseo terminal on B (through A's link; B's terminals
// run here), opens the tunnel and the pool, and a lead's HTTP to B's lead port reaches the service at home. Then the
// broker's terminal is killed on B: keepHost brings it back on the same port, and calls work again.
// docs/research/controller.md, b-controller. Run: bun scripts/controller-smoke.ts (about 40 s). Needs paseo on PATH.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

import { createServer as netServer } from "node:net";

import { brokerWorkspace, keepHost, type HostState } from "../server/host-broker.ts";
import { routedClient } from "../server/tunnel-client.ts";
import { homeReach } from "../server/daemon-port.ts";

const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "controller-smoke");
const homes = { a: join(base, "a"), b: join(base, "b") }, fakeHome = join(base, "home");
// an agent with no model and no account, for one in an old workspace (test/ops/probe-agent.cjs, as scripts/ops-matrix.ts has it)
const probe = { extends: "acp", label: "Probe", models: [{ id: "probe", label: "Probe", isDefault: true }], command: ["node", join(import.meta.dir, "..", "test", "ops", "probe-agent.cjs")], env: { OPS_PROBE_OUT: join(base, "probe") } };
mkdirSync(fakeHome, { recursive: true });
const paseo = (home: string, word: string) => spawnSync("paseo", ["daemon", word, "--home", home], { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome } });
let bad = 0;
const t0 = performance.now();
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log("[" + ((performance.now() - t0) / 1000).toFixed(1) + "s] " + (ok ? "ok   " : "FAIL ") + what.split(base).join("<smoke>")); };

const cleanup: (() => unknown)[] = [];
try {
  // each home listens on its own socket and keeps the relay off, as mission daemon makes a home (cmds/daemon.ts)
  for (const h of Object.values(homes)) {
    paseo(h, "stop"); rmSync(join(h, "hosts.json"), { force: true });
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, "config.json"), JSON.stringify({ daemon: { listen: "unix://" + join(h, "paseo.sock"), relay: { enabled: false } }, agents: { providers: { probe } } }));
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
    const c: any = createHostClient(listenAt, { clientId: "mission-controller-smoke-" + crypto.randomUUID().slice(0, 8), clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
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

  // the service at home (lead-mcp's stand-in)
  const svc = createServer((req, res) => { const parts: Buffer[] = []; req.on("data", (d) => parts.push(d)); req.on("end", () => res.end(Buffer.concat(parts))); });
  await new Promise<void>((ok) => svc.listen(0, "127.0.0.1", ok));
  cleanup.unshift(() => svc.close());
  const svcPort = (svc.address() as any).port;
  // a free port for the broker's lead port on B (this machine)
  const free = netServer(); await new Promise<void>((ok) => free.listen(0, "127.0.0.1", ok));
  const leadPort = (free.address() as any).port; await new Promise<void>((ok) => free.close(() => ok()));

  // what starts before 12-25 left on B: the first workspace archived, and one more for each start
  await b.c.archiveWorkspace(await brokerWorkspace(b.c, base));
  const old: string[] = [];
  for (const n of ["1", "2", "3", "4", "5"]) old.push(await brokerWorkspace(b.c, base, "smoke-" + n));
  // a person works in two of them: a terminal in one, an agent in another
  const mine = (await b.c.createTerminal(base, "tail mission broker log", undefined, { workspaceId: old[2], command: "sleep", args: ["600"] })).terminal?.id;
  const agent = await b.c.createAgent({ config: { provider: "probe", model: "probe", cwd: base }, workspaceId: old[3], title: "a person's agent" });
  cleanup.unshift(async () => { await b.c.archiveAgent(agent.id); if (mine) await b.c.killTerminal(mine); });
  line(!!mine && agent.workspaceId === old[3], "a person's terminal and agent are in two of the old workspaces");
  const said: string[] = [], states: HostState[] = [];
  let upCount = 0;
  const k = keepHost({
    origin: async () => { const o = await open(homes.a); return { c: o.c, close: async () => { await o.c.close().catch(() => {}); } }; },
    serverId: selfB.serverId, leadPort, leadMcpPort: () => svcPort, cwd: base, backoff: [1000],
    onState: (s) => { states.push(s); if (s.up) upCount++; }, say: (l) => { said.push(l); console.log("     " + l.split(base).join("<smoke>")); },
  });
  cleanup.unshift(() => k.close());
  const until = async (f: () => boolean, ms: number) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await Bun.sleep(100); return f(); };
  line(await until(() => upCount >= 1, 40_000), "keepHost: broker up on B through a Paseo terminal" + (states.at(-1)?.error ? " (" + states.at(-1)!.error + ")" : ""));
  line(await until(() => said.some((l) => l.endsWith("old broker workspaces: 2 archived, 2 left, 2 of them in use")), 20_000), "the workspaces that earlier starts left are archived, but the broker's and the two in use");
  const theirs = async () => {
    const t = (await b.c.listTerminals()).terminals.some((x: any) => x.id === mine && x.workspaceId === old[2]);
    const a = (await b.c.fetchAgents({ filter: { includeBackground: true, workspaceId: old[3] }, page: { limit: 200 } })).entries.map((e: any) => e.agent).find((x: any) => x.id === agent.id);
    return t && !!a && !a.archivedAt && a.status !== "closed" && a.status !== "error";
  };
  line(await theirs(), "the person's terminal and agent are alive after the start");
  const call = (body: string) => new Promise<{ status: number; text: string }>((ok, no) => {
    const r = request({ host: "127.0.0.1", port: leadPort, path: "/mcp", method: "POST", agent: false }, (res) => { let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, text: t })); });
    r.on("error", no); r.end(body);
  });
  const one = await call("hello");
  line(one.text === "hello", "a lead's call on B's lead port comes back");

  // kill the broker's terminal on B: keepHost starts it again on the same port
  const rb = await routedClient(a.c, selfB.serverId);
  const terms = await rb.c.listTerminals(base);
  const t = (terms.terminals ?? []).find((x: any) => String(x.name ?? x.title ?? "") === "mission broker");
  line(!!t, "the broker's terminal is listed on B");
  if (t) await rb.c.killTerminal(t.id);
  await rb.close();
  line(await until(() => upCount >= 2, 40_000), "after the kill: up again");
  line(await theirs(), "and after the second start");
  line(states.at(-1)?.remotePort === leadPort, "the same lead port");
  const two = await call("again");
  line(two.text === "again", "calls work again");
} catch (e) {
  line(false, (e as Error).message ?? String(e));
} finally {
  for (const c of cleanup) { try { await c(); } catch { /* gone */ } }
}
console.log(bad === 0 ? "PASS" : "FAIL: " + bad);
process.exit(bad === 0 ? 0 : 1);
