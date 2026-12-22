// A granted MCP call from a lead, through home, to a stdio MCP server on another host, over a real Paseo tunnel
// (b-mcp-stdio): two scratch Paseo daemons, B added to A as a host. The controller's way to run a bridge on a host
// (keepBridge over hostBridgeStart) starts it in a Paseo terminal on B through A's link; the server's envFile is read
// there. lead-mcp's door at home (with the route and the bridge) takes calls for it; the bridge's terminal is killed and
// the keeper brings it back. docs/research/controller.md part 6. Run: bun scripts/mcp-stdio-smoke.ts (about 30 s).
// Needs paseo and node on PATH.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { type BridgeState, bridgeSpec, hostBridgeStart, keepBridge } from "../server/mcp-bridge.ts";
import { mcpListOf } from "../server/mcp-list.ts";
import { controllerDial, mcpRoute } from "../server/mcp-route.ts";
import { openTunnel, routedClient } from "../server/tunnel-client.ts";
import { homeReach } from "../server/daemon-port.ts";

const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "mcp-stdio-smoke");
const homes = { a: join(base, "a"), b: join(base, "b") }, fakeHome = join(base, "home"), work = join(base, "work");
mkdirSync(fakeHome, { recursive: true });
mkdirSync(work, { recursive: true });
const paseo = (home: string, word: string) => spawnSync("paseo", ["daemon", word, "--home", home], { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome } });
let bad = 0;
const t0 = performance.now();
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log("[" + ((performance.now() - t0) / 1000).toFixed(1) + "s] " + (ok ? "ok   " : "FAIL ") + what.split(base).join("<smoke>")); };
const until = async (f: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await Bun.sleep(100); } return f(); };

// the stdio server on B: answers tools/call env (its login, from the envFile on B) and pid, by id
const FAKE = join(work, "fake-mcp.cjs"), ENV = join(work, "fake.env");
writeFileSync(FAKE, [
  '"use strict";',
  'const rl = require("node:readline").createInterface({ input: process.stdin });',
  'const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");',
  'rl.on("line", (l) => { const m = JSON.parse(l); if (m.id === undefined) return;',
  '  if (m.method === "initialize") return out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });',
  '  const t = m.params && m.params.name === "env" ? process.env.FAKE_LOGIN : String(process.pid);',
  '  out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: String(t) }] } }); });',
].join("\n"));
writeFileSync(ENV, "FAKE_LOGIN=read-on-b\n", { mode: 0o600 });

const cleanup: (() => unknown)[] = [];
try {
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
  const connectTo = async (home: string) => {
    const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen; // a host link goes to this socket
    const { where: listenAt, legacy: listenToken } = homeReach(home);
    const c: any = createHostClient(listenAt, { clientId: "mission-mcp-stdio-smoke-" + crypto.randomUUID().slice(0, 8), clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
    await c.connect();
    return { c, close: async () => { await Promise.resolve().then(() => c.close()).catch(() => {}); } };
  };
  const a = await connectTo(homes.a), b = await connectTo(homes.b);
  cleanup.unshift(() => a.close(), () => b.close());
  const apiA = createPaseoApi(a.c), apiB = createPaseoApi(b.c);
  const selfB = (await apiB.hosts.list()).self;
  const listenB: string = JSON.parse(readFileSync(join(homes.b, "paseo.pid"), "utf8")).listen;
  const added = await apiA.hosts.add({ connection: listenB, label: "b" });
  cleanup.unshift(() => apiA.hosts.remove(added.registrationId).catch(() => {}));
  let row: any = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await apiA.hosts.list()).hosts.find((h: any) => h.registrationId === added.registrationId) ?? row; }
  line(row.status === "online", "A's link to B: " + row.status);

  // a free port for the bridge (B runs on this machine, so its loopback is this one's)
  const free = netServer();
  await new Promise<void>((ok) => free.listen(0, "127.0.0.1", () => ok()));
  const port = (free.address() as { port: number }).port;
  await new Promise<void>((ok) => free.close(() => ok()));
  const list = mcpListOf({ mcp: { fake: { host: "b", command: "node", args: [FAKE], envFile: ENV, port, missions: ["proj/*"] } } });
  const server = list.servers[0];
  if (!server) throw new Error("no server: " + list.errors.join("; "));

  // the keeper of the bridge on B, as the controller holds it
  let st: BridgeState = { up: false, port, error: "it is starting" }, ups = 0;
  const keeper = keepBridge({
    port, backoff: [500],
    start: hostBridgeStart({ origin: () => connectTo(homes.a), serverId: selfB.serverId, cwd: work, spec: bridgeSpec(server) }),
    onState: (s) => { st = s; if (s.up) ups++; },
    say: (l) => console.log("  keeper: " + l),
  });
  cleanup.unshift(() => keeper.close());
  line(await until(() => st.up, 40_000), "the bridge is up on B in a Paseo terminal (port " + st.port + ")" + (st.error ? " (" + st.error + ")" : ""));

  // home: the door with the route and the bridge's state; the tunnel to B opened from A at the first call
  const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-smoke-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokens = tokenStore(join(dir, "tokens.json"));
  const run: Run = async () => ({ code: 0, out: "", err: "" });
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
  cleanup.unshift(() => scope.close());
  const routes = controllerDial({ serverOf: (h) => { if (h !== "b") throw new Error("no host " + h); return selfB.serverId; }, open: (id) => openTunnel(a.c, id) });
  cleanup.unshift(() => routes.close());
  const door = await serveLeadMcp({ tokens, scope, mcp: () => list, route: mcpRoute({ dial: routes.dial, bridge: () => (st.up ? { port: st.port } : { why: st.error || "it is starting" }) }) });
  cleanup.unshift(() => door.close());
  const yes = tokens.mint({ mission: "proj/lead", agentId: "agent-yes", serverId: "srv_y" });
  const no = tokens.mint({ mission: "other/lead", agentId: "agent-no", serverId: "srv_y" });
  const at = (tok: string, body: unknown) => fetch("http://127.0.0.1:" + door.port + "/s/fake", { method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer " + tok, "content-type": "application/json" } });
  const call = (id: number, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
  const textOf = (m: any): string => m?.result?.content?.[0]?.text ?? "";

  const r0 = await at(yes, { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } });
  const j0: any = await r0.json().catch(() => ({}));
  line(r0.status === 200 && j0?.result?.serverInfo?.name === "fake", "initialize of proj/lead reaches the stdio server on B (" + r0.status + ")");
  const r1 = await at(yes, call(1, "env"));
  line(r1.status === 200 && textOf(await r1.json()) === "read-on-b", "the server's login came from its envFile on B");
  const r2 = await at(no, call(2, "env"));
  line(r2.status === 403, "a mission with no grant is refused (" + r2.status + ")");
  const pid1 = textOf(await (await at(yes, call(3, "pid"))).json());

  // the bridge's terminal on B is killed: the keeper says it is down, then starts it again
  const rb = await routedClient(a.c, selfB.serverId);
  const ts = await rb.c.listTerminals(work).catch(() => ({ terminals: [] }));
  const mine = (ts?.terminals ?? []).filter((t: any) => String(t.name ?? t.title ?? "") === "mission mcp fake");
  for (const t of mine) await rb.c.killTerminal(t.id).catch(() => {});
  await rb.close();
  line(mine.length === 1, "one bridge terminal on B, killed");
  line(await until(() => ups >= 2 && st.up, 40_000), "the keeper brought the bridge back (" + ups + " ups)");
  const r4 = await at(yes, call(4, "pid"));
  const pid2 = textOf(await r4.json());
  line(r4.status === 200 && pid2 !== "" && pid2 !== pid1, "calls work again, on a new server process");
} catch (e) {
  line(false, (e as Error).message ?? String(e));
} finally {
  for (const c of cleanup) { try { await c(); } catch { /* gone */ } }
}
console.log(bad === 0 ? "PASS" : "FAIL: " + bad);
process.exit(bad === 0 ? 0 : 1);
