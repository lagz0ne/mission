import { expect, test } from "bun:test";

import { portOn } from "../server/daemon-port.ts";
import { brokerWorkspace, killOldBrokers } from "../server/host-broker.ts";
import { terminalVisibility } from "../server/terminal-visibility.ts";

test("the broker tags new and reused background workspaces without changing their keys", async () => {
  const keys: string[] = [];
  const patches: unknown[] = [];
  const metadata: Record<string, unknown> = { keep: true };
  const workspace = { id: "ws", background: true, metadata };
  const client = {
    createWorkspace: async (input: { background: boolean; idempotencyKey: string }) => {
      expect(input.background).toBe(true);
      keys.push(input.idempotencyKey);
      return { workspace };
    },
    setWorkspaceMetadata: async (id: string, patch: object) => {
      patches.push([id, patch]);
      Object.assign(workspace.metadata, patch);
    },
  };
  expect(await brokerWorkspace(client, "/dir")).toBe("ws");
  expect(await brokerWorkspace(client, "/dir")).toBe("ws");
  workspace.id = "fresh";
  workspace.metadata = { keep: true };
  expect(await brokerWorkspace(client, "/dir", "retry")).toBe("fresh");
  expect(keys).toEqual(["mission-broker:/dir", "mission-broker:/dir", "mission-broker:/dir:retry"]);
  expect(patches).toEqual([["ws", { "mission.internal": "broker" }], ["fresh", { "mission.internal": "broker" }]]);
  expect(workspace.metadata).toEqual({ keep: true, "mission.internal": "broker" });
});

test("the controller still finds old brokers hidden from mission terms", async () => {
  const killed: string[] = [];
  const client = {
    listTerminals: async () => ({ terminals: [
      { id: "broker", name: "mission broker", workspaceId: "ws", cwd: "/dir" },
      { id: "user", name: "tail mission broker log", workspaceId: "scratch", cwd: "/dir" },
    ] }),
    fetchWorkspace: async (id: string) => ({ id, background: true, metadata: id === "ws" ? { "mission.internal": "broker" } : {} }),
    killTerminal: async (id: string) => killed.push(id),
  };
  expect((await portOn(client).listTerminals?.())?.map((row) => row.id)).toEqual(["user"]);
  expect(await killOldBrokers(client, "/dir")).toBe(1);
  expect(killed).toEqual(["broker"]);
});

test("a failed refresh preserves known visibility and a removed tag takes effect on recovery", async () => {
  let time = 0;
  const visible = terminalVisibility(async (id) => {
    if (time === 61000) throw new Error("offline");
    return { id, background: true, metadata: time ? {} : { "mission.internal": "broker" } };
  }, () => time);
  const rows = [{ workspaceId: "w" }];
  expect(await visible(rows)).toEqual([]);
  time = 61000;
  expect(await visible(rows)).toEqual([]);
  time++;
  expect(await visible(rows)).toEqual(rows);
});
