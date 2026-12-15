// The ssh -R tunnels of the lead MCP (server/lead-tunnel.ts), with a stand-in ssh: it says the port as OpenSSH does on
// stderr, then forwards that port on loopback to the local port, as the remote forward would on the host.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { mcpTool, type Run } from "../cmds/mcp.ts";
import { leadStateFile, readLeadState, startLeadMcp } from "../server/lead-mcp.ts";
import { hostsOf, keepTunnels, openTunnel } from "../server/lead-tunnel.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "lead-tunnel-")); dirs.push(d); return d; };

// fake ssh: argv as ssh gets it; -R 127.0.0.1:<want>:127.0.0.1:<lport>; FAKE_SSH_MODE: ok | fail | once (ends after
// 300 ms) | silent (never says a port)
const FAKE = `
const args = process.argv.slice(2);
const r = args[args.indexOf("-R") + 1].split(":");
const want = Number(r[1]);
const lport = Number(r[3]);
const dest = args[args.length - 1];
if (args[args.length - 2] !== "--") { console.error("no -- before the destination"); process.exit(9); }
const mode = process.env.FAKE_SSH_MODE ?? "ok";
if (mode === "silent") { setInterval(() => {}, 1000); process.on("SIGTERM", () => process.exit(0)); return; }
if (mode === "fail") { console.error("ssh: connect to host " + dest + ": Connection refused"); process.exit(255); }
const net = require("node:net");
const srv = net.createServer((c) => { const u = net.connect(lport, "127.0.0.1"); c.pipe(u); u.pipe(c); c.on("error", () => {}); u.on("error", () => {}); });
srv.on("error", (e) => { console.error("Warning: remote port forwarding failed for listen port " + want); process.exit(255); });
srv.listen(want, "127.0.0.1", () => {
  // as OpenSSH: the port is said only when the server picked it
  if (want === 0) console.error("Allocated port " + srv.address().port + " for remote forward to 127.0.0.1:" + lport);
  if (mode === "once") setTimeout(() => process.exit(0), 300);
});
process.on("SIGTERM", () => process.exit(0));
`;
const fakeSsh = (mode: string): string[] => {
  const d = tmp();
  const f = join(d, "ssh.js");
  writeFileSync(f, FAKE);
  return ["/usr/bin/env", `FAKE_SSH_MODE=${mode}`, process.execPath, f];
};
const target = (): Promise<{ port: number; stop: () => void }> => new Promise((done) => {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("here") });
  done({ port: s.port ?? 0, stop: () => { void s.stop(true); } });
});

test("hostsOf reads ssh hosts from the config file and skips the rest", () => {
  const d = tmp();
  const f = join(d, "config.json");
  writeFileSync(f, JSON.stringify({ ledgerDir: "x", hosts: { hostb: { ssh: "hostb", serverId: "srv-b" }, web: { url: "https://x" }, bad: { ssh: "-oProxyCommand=x", serverId: "s" }, noid: { ssh: "h" } } }));
  expect(hostsOf(f)).toEqual([{ name: "hostb", ssh: "hostb", serverId: "srv-b" }]);
  expect(hostsOf(join(d, "none.json"))).toEqual([]);
});

test("openTunnel gives the port ssh allocated, and it reaches the local port", async () => {
  const t = await target();
  const tn = await openTunnel("hostb", t.port, { ssh: fakeSsh("ok") });
  try {
    expect(tn.remotePort).toBeGreaterThan(0);
    expect(tn.alive()).toBe(true);
    expect(await (await fetch(`http://127.0.0.1:${tn.remotePort}/`)).text()).toBe("here");
  } finally { tn.close(); t.stop(); }
  expect(await tn.ended).not.toBe(255);
});

test("openTunnel fails with what ssh said when it ends", async () => {
  const err = await openTunnel("hostb", 1, { ssh: fakeSsh("fail") }).catch((e: Error) => e);
  expect(String(err)).toContain("Connection refused");
});

test("keepTunnels opens again after the tunnel ends and keeps the state current", async () => {
  const t = await target();
  const seen: number[] = [];
  const k = keepTunnels([{ name: "hostb", ssh: "hostb", serverId: "srv-b" }], t.port, (s) => { seen.push(s.hostb?.remotePort ?? -1); }, { ssh: fakeSsh("once") });
  try {
    const until = Date.now() + 8000;
    while (seen.filter((p) => p > 0).length < 2 && Date.now() < until) await Bun.sleep(50);
    expect(seen.filter((p) => p > 0).length).toBeGreaterThanOrEqual(2);
    expect(seen).toContain(0);
    expect(k.state().hostb?.serverId).toBe("srv-b");
  } finally { k.close(); t.stop(); }
}, 15000);

test("startLeadMcp writes the state file (0600) with each host's port, reachable through the tunnel; close removes it", async () => {
  const d = tmp();
  const cfgFile = join(d, "config.json");
  writeFileSync(cfgFile, JSON.stringify({ hosts: { hostb: { ssh: "hostb", serverId: "srv-b" } } }));
  const run: Run = async () => ({ code: 0, out: "", err: "" });
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
  const s = await startLeadMcp({ ledgerDir: d, configFile: cfgFile, ssh: fakeSsh("ok"), scope });
  try {
    const file = leadStateFile(d);
    const until = Date.now() + 8000;
    const read = (): { port: number; hosts: Record<string, { serverId: string; remotePort: number }> } => JSON.parse(readFileSync(file, "utf8"));
    while ((read().hosts.hostb?.remotePort ?? 0) === 0 && Date.now() < until) await Bun.sleep(50);
    const st = read();
    expect(st.port).toBe(s.port);
    expect(st.hosts.hostb?.serverId).toBe("srv-b");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // the lead MCP answers through the far end: no token, so 401
    const r = await fetch(`http://127.0.0.1:${st.hosts.hostb?.remotePort}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
  } finally { await s.close(); await scope.close(); }
  expect(() => statSync(leadStateFile(d))).toThrow();
}, 15000);

test("close stops an ssh that is still opening, and the backoff wait", async () => {
  const kids: { pid?: number; exitCode: number | null; signalCode: string | null }[] = [];
  const t0 = Date.now();
  const k = keepTunnels([{ name: "hostb", ssh: "hostb", serverId: "srv-b" }], 1, () => {}, { ssh: fakeSsh("silent"), child: (p) => { kids.push(p); } });
  while (kids.length === 0 && Date.now() - t0 < 3000) await Bun.sleep(20);
  expect(kids.length).toBe(1);
  k.close();
  const until = Date.now() + 5000;
  while (kids[0]?.exitCode === null && kids[0]?.signalCode === null && Date.now() < until) await Bun.sleep(20);
  expect(kids[0]?.exitCode !== null || kids[0]?.signalCode !== null).toBe(true);
});

test("a throwing onChange does not leak tunnels", async () => {
  const t = await target();
  const kids: unknown[] = [];
  const k = keepTunnels([{ name: "hostb", ssh: "hostb", serverId: "srv-b" }], t.port, () => { throw new Error("disk full"); }, { ssh: fakeSsh("ok"), child: (p) => { kids.push(p); } });
  try {
    const until = Date.now() + 3000;
    while ((k.state().hostb?.remotePort ?? 0) === 0 && Date.now() < until) await Bun.sleep(20);
    await Bun.sleep(1500);
    expect(k.state().hostb?.remotePort).toBeGreaterThan(0);
    expect(kids.length).toBe(1);
  } finally { k.close(); t.stop(); }
});

test("a reconnect asks for the port it had", async () => {
  const t = await target();
  const asked: string[] = [];
  const ssh = fakeSsh("once");
  const k = keepTunnels([{ name: "hostb", ssh: "hostb", serverId: "srv-b" }], t.port, () => {}, { ssh, child: (p) => { asked.push(p.spawnargs[p.spawnargs.indexOf("-R") + 1] ?? ""); } });
  try {
    const until = Date.now() + 8000;
    while (asked.length < 2 && Date.now() < until) await Bun.sleep(50);
    expect(asked[0]).toMatch(/^127[.]0[.]0[.]1:0:127/);
    expect(asked[1]).not.toMatch(/^127[.]0[.]0[.]1:0:127/);
  } finally { k.close(); t.stop(); }
}, 15000);

test("a second lead MCP on the same ledger dir is refused; a dead one's file is not", async () => {
  const d = tmp();
  writeFileSync(leadStateFile(d), JSON.stringify({ pid: process.pid === 1 ? 2 : 1, port: 9, hosts: {} }));
  const run: Run = async () => ({ code: 0, out: "", err: "" });
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
  try {
    // pid 1 lives: refused
    expect(String(await startLeadMcp({ ledgerDir: d, configFile: join(d, "none.json"), scope }).catch((e: Error) => e))).toContain("already runs");
    writeFileSync(leadStateFile(d), JSON.stringify({ pid: 2 ** 22 + 7, port: 9, hosts: {} }));
    expect(readLeadState(d)).toBeNull();
    const s = await startLeadMcp({ ledgerDir: d, configFile: join(d, "none.json"), scope });
    expect(readLeadState(d)?.pid).toBe(process.pid);
    await s.close();
    expect(readLeadState(d)).toBeNull();
  } finally { await scope.close(); }
});
