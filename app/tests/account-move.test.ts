import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import type { AccountEntry } from "@/paseo/account-contract";
import type { MoveAsk } from "@/paseo/account-move-contract";
import {
  accountMove,
  accountWork,
  moveOne,
  movedTo,
  workFrom,
  workName,
} from "@/paseo/account-move.server";
import { accountCall, usageOf } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { cli } from "@/paseo/profile-cli.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

// Move work here (account-move.server.ts) on a linked server "far": profiles a and b are two Codex logins, c shares
// a's login folder, z is Claude Code. Every value is fake.

type Agent = {
  id: string;
  provider: string;
  status?: string;
  title?: string | null;
  labels: Record<string, string>;
  model?: string;
  currentModeId?: string;
  thinkingOptionId?: string;
};

async function fixture() {
  const switched: { id: string; options: unknown; server?: string }[] = [];

  const agents: Agent[] = [
    {
      id: "lead-1",
      provider: "a",
      status: "idle",
      labels: { role: "lead", project: "demo", mission: "fix" },
      model: "gpt-test",
      currentModeId: "auto",
      thinkingOptionId: "high",
    },
    { id: "chat-1", provider: "a", status: "running", title: "Notes", labels: {} },
    { id: "chat-2", provider: "z", status: "idle", title: "Claude chat", labels: {} },
    { id: "chat-3", provider: "c", status: "idle", title: null, labels: {} },
    { id: "chat-4", provider: "b", status: "idle", title: "Here", labels: {} },
  ];

  const config = {
    providers: {
      a: { extends: "codex", env: { CODEX_HOME: "/a" } },
      b: { extends: "codex", env: { CODEX_HOME: "/b" } },
      c: { extends: "codex", env: { CODEX_HOME: "/a" } },
      z: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/z" } },
    },
  };

  const state: {
    wrong: boolean;
    down: boolean;
    full: boolean;
    sticky: boolean;
    refuse: boolean;
    usageDown: boolean;
    hold?: Promise<void>;
  } = {
    wrong: false,
    usageDown: false,
    down: false,
    full: false,
    sticky: false,
    refuse: false,
  };

  const switchAgent = async (args: readonly unknown[], server?: string) => {
    const [id, options] = args;
    if (typeof id !== "string") throw new Error("no id");
    switched.push({ id, options, server });
    if (state.hold) await state.hold;
    if (state.refuse) throw new Error("Paseo refused");

    const agent = agents.find((one) => one.id === id);
    if (agent?.status === "running") return { deliveryStatus: "queued" };
    if (agent && !state.sticky) agent.provider = "b";
    return {};
  };

  const reads: Record<string, (args: readonly unknown[], server?: string) => unknown> = {
    getLastServerInfoMessage: (_, server) => (state.wrong ? {} : { serverId: server ?? "home" }),
    getDaemonConfig: () => structuredClone({ config }),
    getProvidersSnapshot: () => ({
      entries: Object.keys(config.providers).map((provider) => ({
        provider,
        label: provider.toUpperCase(),
        status: "ready",
        source: "custom",
        models: [{ id: "gpt-test" }],
      })),
    }),
    fetchAgents: () => ({
      entries: agents.map((agent) => ({ agent: { ...agent } })),
      pageInfo: { nextCursor: null },
    }),
    listAgentQueue: () => ({ items: [] }),
    fetchAgent: ([id]) => ({ agent: agents.find((one) => one.id === id) }),
    listUsageReports: ([ask]) => ({
      reports: [
        {
          sourceId: "codex",
          report: {
            status: "available",
            windows: [
              { id: "daily", usedPct: Object(ask).agentId === "chat-4" && state.full ? 100 : 10 },
            ],
          },
        },
      ],
    }),
    listProviderUsage: () => {
      if (state.usageDown) throw new Error("usage offline");
      return {
        providers: [
          { providerId: "codex", status: "available", windows: [{ usedPct: 10 }] },
          {
            providerId: "codex",
            status: "available",
            windows: [{ usedPct: state.full ? 100 : 10 }],
          },
        ],
      };
    },
    createTerminal: () => ({ terminal: { id: "check" } }),
    captureTerminal: () => ({ lines: ["LOGIN_YES"] }),
    killTerminal: () => ({}),
    switchAgentProvider: switchAgent,
  };

  const fake = fakeLink([], false, {
    call: async (method, args = [], server) => {
      if (state.down && method !== "getLastServerInfoMessage") throw new Error("offline");

      const workspace = loginWorkspace(method, args, server);
      if (workspace) return workspace;
      const read = reads[method];
      if (!read) throw new Error("Unexpected call " + method);
      return read(args, server);
    },
  });

  const run = async () => ({ code: 0, out: "" });

  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  }).ready;

  return {
    scope,
    state,
    agents,
    switched,
    move: (input: MoveAsk) => scope.run(accountMove, { input }),
    work: (to: string, server = "far") => scope.run(accountWork, { input: { server, to } }),
  };
}

const entry = (id: string, base: string, shared: string[] = []): AccountEntry => ({
  id,
  label: id,
  base,
  enabled: true,
  status: "ready",
  models: [],
  modes: [],
  shared,
  leads: [],
});

test("the work list: the same harness on that server, not the same login, with the account it is on", async () => {
  const { scope, work } = await fixture();
  const read = await work("b");
  expect(read).toMatchObject({
    kind: "read",
    server: "far",
    to: "b",
    work: [
      { id: "lead-1", name: "demo/fix", lead: true, on: "a", onName: "A", running: false },
      { id: "chat-1", name: "Notes", lead: false, on: "a", onName: "A", running: true },
      { id: "chat-3", name: "chat-3", lead: false, on: "c", onName: "C", running: false },
      { id: "chat-4", name: "Here", lead: false, on: "b", onName: "B", running: false },
    ],
  });

  // c shares a's login folder: work on a cannot move onto c
  const shared = await work("c");
  expect(shared.kind === "read" && shared.work.map((one) => one.id)).toEqual(["chat-3", "chat-4"]);
  await scope.close();
});

test("the work list refuses an account that is not on that server, and fails when the server does not answer", async () => {
  const { scope, state, work } = await fixture();
  expect(await work("ghost")).toEqual({
    kind: "refused",
    why: "This account is not on this server.",
  });

  state.wrong = true;
  expect(await work("b")).toEqual({ kind: "failed", error: "This server did not answer." });

  state.wrong = false;
  state.down = true;
  expect(await work("b")).toEqual({
    kind: "failed",
    error: "Could not read the work on this server.",
  });
  await scope.close();
});

test("a move switches an idle lead with its model, mode and thinking, queued behind a turn, and reads it back", async () => {
  const { scope, agents, switched, move, work } = await fixture();
  const moved = await move({ server: "far", to: "b", agents: ["lead-1", "lead-1"] });
  expect(moved).toEqual({
    kind: "moved",
    lines: [{ id: "lead-1", name: "demo/fix", state: "moved", why: "" }],
  });

  expect(switched).toEqual([
    {
      id: "lead-1",
      server: "far",
      options: expect.objectContaining({
        provider: "b",
        model: "gpt-test",
        modeId: "auto",
        thinkingOptionId: "high",
        activeTurnBehavior: "queue",
      }),
    },
  ]);

  expect(agents.find((one) => one.id === "lead-1")?.provider).toBe("b");
  const read = await work("b");
  expect(read.kind === "read" && read.work.find((one) => one.id === "lead-1")?.on).toBe("b");
  await scope.close();
});

test("a running chat is not switched mid-turn: it waits for its turn to end", async () => {
  const { scope, agents, move } = await fixture();
  expect(await move({ server: "far", to: "b", agents: ["chat-1"] })).toEqual({
    kind: "moved",
    lines: [{ id: "chat-1", name: "Notes", state: "queued", why: "Waits for its turn to end." }],
  });

  expect(agents.find((one) => one.id === "chat-1")?.provider).toBe("a");
  await scope.close();
});

test("each line says why it did not move: gone, already here, another harness, a refused switch", async () => {
  const { scope, state, switched, move } = await fixture();
  const lines = await move({ server: "far", to: "b", agents: ["gone", "chat-4", "chat-2"] });
  expect(lines).toEqual({
    kind: "moved",
    lines: [
      { id: "gone", name: "gone", state: "failed", why: "Not found on this server." },
      { id: "chat-4", name: "Here", state: "moved", why: "" },
      {
        id: "chat-2",
        name: "Claude chat",
        state: "failed",
        why: "This account cannot take it: another harness, the same login, signed out, or out of room.",
      },
    ],
  });
  expect(switched).toEqual([]);

  state.refuse = true;
  expect(await move({ server: "far", to: "b", agents: ["lead-1"] })).toEqual({
    kind: "moved",
    lines: [
      {
        id: "lead-1",
        name: "demo/fix",
        state: "failed",
        why: "Paseo did not switch it. Try again.",
      },
    ],
  });
  await scope.close();
});

test("a full account takes no work, and eligible is asked once for each account the work is on", async () => {
  const { scope, state, switched, move } = await fixture();

  // The page just read room on b, but the last slot went before the move.
  await scope.run(usageOf, { input: { server: "far" } });
  state.full = true;
  const moved = await move({ server: "far", to: "b", agents: ["lead-1", "chat-1"] });
  expect(moved.kind === "moved" && moved.lines.map((one) => one.state)).toEqual([
    "failed",
    "failed",
  ]);

  expect(switched).toEqual([]);
  await scope.close();
});

test("a switch that is not seen on the new account is not called moved", async () => {
  const { scope, state, move } = await fixture();

  state.sticky = true;
  expect(await move({ server: "far", to: "b", agents: ["lead-1"] })).toEqual({
    kind: "moved",
    lines: [
      {
        id: "lead-1",
        name: "demo/fix",
        state: "failed",
        why: "Switched, but not seen on this account. Refresh and check it.",
      },
    ],
  });

  await scope.close();
});

test("a move refuses a second change on the same server, a missing account, and fails on a lost server", async () => {
  const { scope, state, move } = await fixture();
  let open = () => {};
  state.hold = new Promise((done) => (open = done));
  const first = move({ server: "far", to: "b", agents: ["lead-1"] });
  await expect
    .poll(() => scope.run(accountMove, { input: { server: "far", to: "b", agents: ["chat-4"] } }))
    .toEqual({
      kind: "refused",
      why: "Another account change is in progress on this server.",
    });

  open();
  expect((await first).kind).toBe("moved");
  state.hold = undefined;

  expect(await move({ server: "far", to: "ghost", agents: ["lead-1"] })).toEqual({
    kind: "refused",
    why: "This account is not on this server.",
  });

  state.wrong = true;
  expect(await move({ server: "far", to: "b", agents: ["lead-1"] })).toEqual({
    kind: "failed",
    error: "This server did not answer.",
  });

  state.wrong = false;
  state.down = true;
  expect(await move({ server: "far", to: "b", agents: ["lead-1"] })).toEqual({
    kind: "failed",
    error: "Could not reach this server. Refresh and check each lead.",
  });
  await scope.close();
});

test("a lead's name is its mission, a chat's its title, else the id", async () => {
  const { scope } = await fixture();
  const name = (agent: Agent) => scope.run(workName, { input: agent });

  expect(
    name({ id: "x", provider: "a", labels: { role: "lead", project: "p", mission: "m" } }),
  ).toBe("p/m");
  expect(name({ id: "x", provider: "a", labels: { role: "lead" } })).toBe("x");
  expect(name({ id: "x", provider: "a", title: "T", labels: {} })).toBe("T");
  expect(name({ id: "x", provider: "a", labels: {} })).toBe("x");
  await scope.close();
});

test("work comes from the same harness, never from the same login folder", async () => {
  const { scope } = await fixture();
  const entries = [
    entry("a", "codex", ["c"]),
    entry("b", "codex"),
    entry("c", "codex", ["a"]),
    entry("z", "claude"),
  ];
  const from = (to: AccountEntry) =>
    scope.run(workFrom, { input: { entries, to } }).map((one) => one.id);

  expect(from(entry("b", "codex"))).toEqual(["a", "c"]);
  expect(from(entry("c", "codex", ["a"]))).toEqual(["b"]);
  await scope.close();
});

test("a read back: seen on the new account, or not within its tries", async () => {
  const { scope, agents } = await fixture();
  const seen = (id: string) => scope.run(movedTo, { input: { server: "far", id, to: "b" } });

  expect(await seen("chat-4")).toBe(true);
  expect(await seen("lead-1")).toBe(false);
  expect(agents.length).toBe(5);
  await scope.close();
});

test("one move with no account under it fails its line", async () => {
  const { scope, agents } = await fixture();
  agents.push({ id: "lost", provider: "gone", labels: {} });

  const line = await scope.run(moveOne, {
    input: {
      server: "far",
      entries: [entry("b", "codex")],
      config: {},
      to: entry("b", "codex"),
      id: "lost",
      ready: new Map(),
    },
  });
  expect(line).toEqual({
    id: "lost",
    name: "lost",
    state: "failed",
    why: "Its account is not on this server.",
  });
  await scope.close();
});

test("a move reads each agent again before its switch, and a line that cannot be checked fails alone", async () => {
  const { scope, agents, switched, move } = await fixture();
  const chat = agents.find((one) => one.id === "chat-3");
  if (chat) chat.provider = "z";

  const moved = await move({ server: "far", to: "b", agents: ["lead-1", "chat-3"] });
  expect(moved.kind === "moved" && moved.lines.map((one) => one.state)).toEqual([
    "moved",
    "failed",
  ]);
  expect(switched.map((one) => one.id)).toEqual(["lead-1"]);

  await scope.close();
});

test("a move with no usage answer fails only the line that needs a check", async () => {
  const { scope, state, move } = await fixture();
  state.usageDown = true;
  expect(await move({ server: "far", to: "b", agents: ["chat-4", "chat-1"] })).toEqual({
    kind: "moved",
    lines: [
      { id: "chat-4", name: "Here", state: "moved", why: "" },
      {
        id: "chat-1",
        name: "chat-1",
        state: "failed",
        why: "Could not check it on this server. Refresh and check it.",
      },
    ],
  });
  await scope.close();
});

test("the next read after a move asks the server again", async () => {
  const { scope, state, move } = await fixture();
  try {
    const result = await move({ server: "far", to: "b", agents: ["lead-1"] });
    expect(result.kind === "moved" && result.lines[0]?.state).toBe("moved");
    state.usageDown = true;
    expect(await scope.run(usageOf, { input: { server: "far" } })).toBeUndefined();
  } finally {
    await scope.close();
  }
});

test("a chat switch clears the usage answer on the agent's server", async () => {
  const { scope, state } = await fixture();
  const read = () => scope.run(usageOf, { input: { server: "far" } });
  try {
    expect(await read()).toBeDefined();
    const answer = await scope.run(accountCall, {
      input: { method: "switchAgentProvider", args: ["lead-1", { provider: "b" }], server: "far" },
    });
    expect(answer.kind).toBe("done");

    expect((await scope.run(accountCall, { input: { method: "unknown", args: [] } })).kind).toBe(
      "failed",
    );
    state.usageDown = true;
    expect(await read()).toBeUndefined();
  } finally {
    await scope.close();
  }
});
