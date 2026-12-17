import { expect, test } from "bun:test";
import { hostReadiness } from "../server/host-ready.ts";
import { expectedKit } from "../server/managed-peer.ts";

function fake() {
  return {
    listHosts: async () => ({ hosts: [
      { label: "B", serverId: "b", status: "online" },
      { label: "C", serverId: null, status: "offline" },
    ] }),
    getDaemonConfig: async () => ({ config: { pluginsEnabled: true } }),
    listPlugins: async () => [{ id: "mission-test", status: "running", enabled: true }],
    invokePluginRpc: async (_id: string, name: string) => name === "mission.peer" ? { version: 1, launch: "managed", kit: expectedKit } : 1,
    getLastServerInfoMessage: () => ({ features: { pluginSubscriptions: true } }),
    observePluginRpc: (_id: string, _name: string, _input: unknown) => ({ ready: Promise.resolve(), release: async () => {} }),
  };
}

test("probe the running plugin by ID and release both subscriptions and the online route", async () => {
  const c = fake();
  const calls: string[] = [];
  c.observePluginRpc = (id, name, input: any) => {
    expect(input.agent).toStartWith("probe-");
    calls.push(id + " " + name);
    return { ready: Promise.resolve(), release: async () => { calls.push("release"); } };
  };
  const rows = await hostReadiness(c, async (_, id) => {
    expect(id).toBe("b");
    return { c, close: async () => { calls.push("close"); } };
  });
  expect(rows).toEqual(["home: link ready (mission-test)", "B: link ready (mission-test)", "C: not ready: offline"]);
  expect(calls.filter(v => v === "mission-test mission.link")).toHaveLength(2);
  expect(calls.filter(v => v === "release")).toHaveLength(2);
  expect(calls.at(-1)).toBe("close");
});
test("explain disabled, missing, failed, unsupported and old plugins", async () => {
  const c = fake();
  const reason = async () => (await hostReadiness(c, async () => { throw new Error("private details"); }))[0];
  c.observePluginRpc = () => ({ ready: Promise.reject(new Error("missing")), release: async () => {} });
  expect(await reason()).toContain("link unavailable");
  c.getLastServerInfoMessage = () => ({ features: { pluginSubscriptions: false } });
  expect(await reason()).toContain("subscriptions");
  c.listPlugins = async () => [{ id: "mission", status: "failed", enabled: true }];
  expect(await reason()).toContain("failed");
  c.listPlugins = async () => [{ id: "mission-test", status: "disabled", enabled: false }];
  expect(await reason()).toContain("disabled");
  c.listPlugins = async () => [];
  expect(await reason()).toContain("missing");
  c.getDaemonConfig = async () => ({ config: { pluginsEnabled: false } });
  expect(await reason()).toContain("plugins off");
});
test("a slow host cannot hold up the list or leak a late route", async () => {
  const c = fake();
  let closed = false;
  let resolve!: () => void;
  const gate = new Promise<void>(done => { resolve = done; });
  const rows = await hostReadiness(c, async () => {
    await gate;
    return { c, close: async () => { closed = true; } };
  }, 20);
  expect(rows[1]).toContain("timed out");
  resolve();
  await Bun.sleep(0);
  expect(closed).toBe(true);
});
