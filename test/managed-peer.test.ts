import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Host } from "../src/mission/types.ts";
import { verifyPeers } from "../server/host-ready.ts";
import { hostLeads, managedHostLead, managedVerifier } from "../server/host-start.ts";
import { loadConfig } from "../server/core/config.ts";
import { leadStateFile } from "../server/lead-mcp.ts";
import { leadTokensFile } from "../server/lead-tokens.ts";
import { expectedKit, kitDigest, launchState } from "../server/managed-peer.ts";
import { LINK_TOOLS } from "../shared/lead-tools.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

test("a marked home needs the current launch, its own socket and disabled skill sync", () => {
  const home = mkdtempSync(join(tmpdir(), "peer-"));
  const put = (file: string, data: unknown) => writeFileSync(join(home, file), JSON.stringify(data));
  const listen = "unix://" + join(home, "paseo.sock");
  const configure = (skills: string[]) => put("config.json", { daemon: { listen }, agents: { skills: { selection: { mode: "custom", skills } } } });
  const live = { pid: process.pid, startedAt: new Date().toISOString(), listen: join(home, "paseo.sock") };
  try {
    put(".mission-daemon", true);
    configure([]);
    put("paseo.pid", live);
    expect(launchState(home)).toBe("unmanaged");
    put(".mission-launch.json", { ...live, version: 1 });
    expect(launchState(home)).toBe("managed");
    put("paseo.pid", { ...live, startedAt: "reused" });
    expect(launchState(home)).toBe("unmanaged");
    put("paseo.pid", { ...live, pid: live.pid + 1 });
    expect(launchState(home)).toBe("unmanaged");
    put("paseo.pid", { ...live, listen: "wrong" });
    expect(launchState(home)).toBe("configuration");
    put("paseo.pid", live);
    configure(["personal"]);
    expect(launchState(home)).toBe("skills");
  } finally { rmSync(home, { force: true, recursive: true }); }
});

test("only an unset switch selects legacy starts", async () => {
  const cfg = { ...loadConfig({ HOME: tmpdir(), MISSION_CONFIG: join(tmpdir(), "no-peer-config") }), cacheDir: tmpdir() };
  expect(managedVerifier(cfg, {})).toBeUndefined();
  for (const option of ["", "false", "0"]) {
    const verify = managedVerifier(cfg, { MISSION_MANAGED_PEERS: option });
    await expect(verify!("b")).rejects.toThrow("set MISSION_MANAGED_PEERS to 1 or unset it");
  }
});

const good = { version: 1, launch: "managed", kit: expectedKit };
function peer(report: unknown = good, tools = 1) {
  return {
    listHosts: async () => ({ hosts: [] }),
    getDaemonConfig: async () => ({ config: { pluginsEnabled: true } }),
    listPlugins: async () => [{ id: "mission", enabled: true, status: "running" }],
    getLastServerInfoMessage: () => ({ features: { pluginSubscriptions: true } }),
    invokePluginRpc: async (_id: string, method: string) => method === "mission.peer" ? report : tools,
    observePluginRpc: () => ({ ready: Promise.resolve(), release: async () => {} }),
  };
}
const route = (c: ReturnType<typeof peer>) => async () => ({ c, close: async () => {} });

test("independent checks for home and target, no downgrade for old or malformed plugins", async () => {
  const standalone = peer({ ...good, launch: "unmanaged" });
  expect(await verifyPeers(peer(), "b", route(peer()))).toBe("mission");
  await expect(verifyPeers(standalone, "b", route(peer()))).rejects.toThrow("home: no matching Mission launch");
  await expect(verifyPeers(peer(), "b", route(standalone))).rejects.toThrow("host: no matching Mission launch");
  await expect(verifyPeers(peer(), "b", route(peer(good, 2)))).rejects.toThrow("incompatible Mission tools");
  for (const invalid of [null, { ...good, version: 2 }, { ...good, unexpected: true }])
    await expect(verifyPeers(peer(invalid), "b", route(peer()))).rejects.toThrow("incompatible Mission peer protocol");
  const old = peer();
  old.invokePluginRpc = async () => { throw new Error("private path"); };
  await expect(verifyPeers(old, "b", route(peer()))).rejects.toThrow("home: Mission peer verification unavailable");
});

test("identical unexpected instructions or a missing hook at both ends never pass", async () => {
  const tools = LINK_TOOLS.map(t => "mission_" + t.name);
  const hooks = ["agent.open.before", "terminal.create.before", "agent.archive.after", "agent.turn.after"];
  const methods = ["mission.link", "mission.reply", "mission.check", "mission.mcp"];
  expect(kitDigest(linkedLeadSkill, tools, hooks, methods)).toBe(expectedKit);
  for (const kit of [kitDigest(linkedLeadSkill + " personal", tools, hooks, methods),
    kitDigest(linkedLeadSkill, tools, hooks.slice(1), methods), kitDigest(linkedLeadSkill, tools, hooks, methods.slice(1))]) {
    const wrong = { ...good, kit };
    await expect(verifyPeers(peer(wrong), "b", route(peer(wrong)))).rejects.toThrow("incompatible Mission lead");
  }
});

test("timed out RPC closes the host route", async () => {
  const slow = peer();
  slow.invokePluginRpc = () => new Promise(() => {});
  let closed = false;
  await expect(verifyPeers(peer(), "b", async () => ({ c: slow, close: async () => { closed = true; } }), 30)).rejects.toThrow("host: timed out");
  await Bun.sleep(0);
  expect(closed).toBe(true);
});

test("verify before minting, recheck after checkout, never fall back to a broker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "managed-"));
  try {
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ hosts: { box: { projects: { p: "/repo" } } } }));
    const state = (linked?: string[]) => writeFileSync(leadStateFile(dir), JSON.stringify({
      pid: process.pid, port: 1, hosts: { box: { serverId: "b", remotePort: 40000 } }, linked,
      paseo: [{ label: "box", serverId: "b", online: true }],
    }));
    let approved = false, terminals = 0;
    const host = hostLeads({} as Host, dir, file, undefined, async () => { terminals++; throw new Error("broker"); }, undefined,
      async id => { expect(id).toBe("b"); if (!approved) throw new Error("unmanaged"); return "mission"; });
    const start = async () => host.hostLead!({ host: "box", project: "p", mission: "p/m", taken: [] });
    state();
    await expect(start()).rejects.toThrow("unmanaged");
    approved = true;
    await expect(start()).rejects.toThrow("controller lacks");
    expect(existsSync(leadTokensFile(dir))).toBe(false);
    state([]);
    await expect(managedHostLead({ ledgerDir: dir, configFile: file, host: "box", project: "p", mission: "p/m", taken: [] },
      async () => {
        writeFileSync(leadStateFile(dir), JSON.stringify({ pid: process.pid, port: 1, hosts: {}, linked: [],
          paseo: [{ label: "box", serverId: "replacement", online: true }] }));
        return "mission";
      })).rejects.toThrow("host changed");
    expect(existsSync(leadTokensFile(dir))).toBe(false);
    state([]);
    const plan = await start();
    approved = false;
    await expect(Promise.resolve(plan.install!("/repo", "w"))).rejects.toThrow("unmanaged");
    await plan.revoke();
    approved = true;
    const lost = await start();
    await expect(Promise.resolve(lost.install!("/repo", "w"))).rejects.toThrow("managed Mission link did not connect");
    expect(lost.linked).toBe(false);
    await lost.revoke();
    const next = await start();
    state([next.agentId]);
    await next.install!("/repo", "w");
    expect(next.linked).toBe(true);
    expect(next.servers).toEqual({});
    await next.revoke();
    expect(terminals).toBe(0);
  } finally { rmSync(dir, { force: true, recursive: true }); }
}, 15000);
