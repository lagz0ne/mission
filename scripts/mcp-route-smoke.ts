// A granted MCP call from a lead, through home, to an MCP server on another host, over a real Paseo tunnel (b-mcp-route):
// two scratch Paseo daemons, B added to A as a host. lead-mcp's door at home (serveLeadMcp with the route) takes a POST
// and an SSE stream for the server "far" on B's loopback, through openTunnel from A; a mission with no grant gets 403.
// docs/research/controller.md part 6. Run: bun scripts/mcp-route-smoke.ts (about 20 s). Needs paseo on PATH.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { mcpListOf } from "../server/mcp-list.ts";
import { controllerDial, mcpRoute } from "../server/mcp-route.ts";
import { openTunnel } from "../server/tunnel-client.ts";
import { homeReach } from "../server/daemon-port.ts";

const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "mcp-route-smoke");
const homes = { a: join(base, "a"), b: join(base, "b") }, fakeHome = join(base, "home");
mkdirSync(fakeHome, { recursive: true });
const paseo = (home: string, word: string) => spawnSync("paseo", ["daemon", word, "--home", home], { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome } });
let bad = 0;
const t0 = performance.now();
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log("[" + ((performance.now() - t0) / 1000).toFixed(1) + "s] " + (ok ? "ok   " : "FAIL ") + what.split(base).join("<smoke>")); };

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
  const open = async (home: string) => {
    const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen; // a host link goes to this socket
    const { where: listenAt, legacy: listenToken } = homeReach(home);
    const c: any = createHostClient(listenAt, { clientId: "mission-mcp-route-smoke-" + crypto.randomUUID().slice(0, 8), clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } } as any);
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

  // the MCP server on B's loopback (B runs here): JSON to a POST, an SSE stream to a GET; it says the host it was asked for
  const mcp = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      if (req.method === "GET") { res.writeHead(200, { "content-type": "text/event-stream" }); let n = 0; const t = setInterval(() => { res.write("data: tick " + ++n + "\n\n"); if (n === 3) { clearInterval(t); res.end(); } }, 50); return; }
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ echo: body, host: req.headers.host, auth: req.headers.authorization ?? null }));
    });
  });
  await new Promise<void>((ok) => mcp.listen(0, "127.0.0.1", ok));
  cleanup.unshift(() => mcp.close());
  const port = (mcp.address() as any).port;

  // home: the door with the route; the tunnel to B opened from A at the first call
  const dir = mkdtempSync(join(tmpdir(), "mcp-route-smoke-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokens = tokenStore(join(dir, "tokens.json"));
  const run: Run = async () => ({ code: 0, out: "", err: "" });
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
  cleanup.unshift(() => scope.close());
  let tunnels = 0;
  const routes = controllerDial({ serverOf: (h) => { if (h !== "b") throw new Error("no host " + h); return selfB.serverId; }, open: async (id) => { tunnels++; return openTunnel(a.c, id); } });
  cleanup.unshift(() => routes.close());
  const list = mcpListOf({ mcp: { far: { host: "b", url: "http://127.0.0.1:" + port + "/mcp", missions: ["proj/*"] } } });
  const door = await serveLeadMcp({ tokens, scope, mcp: () => list, route: mcpRoute({ dial: routes.dial }) });
  cleanup.unshift(() => door.close());
  const yes = tokens.mint({ mission: "proj/lead", agentId: "agent-yes", serverId: "srv_y" });
  const no = tokens.mint({ mission: "other/lead", agentId: "agent-no", serverId: "srv_y" });
  const at = (tok: string, init: RequestInit = {}) => fetch("http://127.0.0.1:" + door.port + "/s/far", { ...init, headers: { authorization: "Bearer " + tok, ...(init.headers as Record<string, string> | undefined) } });

  const r1 = await at(yes, { method: "POST", body: "hello" });
  const j1: any = await r1.json().catch(() => ({}));
  line(r1.status === 200 && j1.echo === "hello", "a POST of proj/lead reaches the server on B and comes back (" + r1.status + ")");
  line(j1.host === "127.0.0.1:" + port && j1.auth === null, "the server sees its own host and no lead token");
  const r2 = await at(yes, { method: "GET", headers: { accept: "text/event-stream" } });
  const text = await r2.text();
  line(r2.status === 200 && (text.match(/data: tick/g) ?? []).length === 3, "an SSE stream from B comes through whole");
  const r3 = await at(no, { method: "POST", body: "x" });
  line(r3.status === 403, "a mission with no grant is refused (" + r3.status + ")");
  line(tunnels === 1, "one tunnel to B for its calls (" + tunnels + ")");
} catch (e) {
  line(false, (e as Error).message ?? String(e));
} finally {
  for (const c of cleanup) { try { await c(); } catch { /* gone */ } }
}
console.log(bad === 0 ? "PASS" : "FAIL: " + bad);
process.exit(bad === 0 ? 0 : 1);
