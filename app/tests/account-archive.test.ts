import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { accountArchive } from "@/paseo/account-archive.server";
import { workFacts } from "@/paseo/account-move.server";
import { busy, type Lead } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";

import { fakeLink } from "./browser/paseo-side";

// What each piece of work on an account does, and the archive of the ones that need not stay, on a linked server "lab".
// The fake archives as Paseo does: a chat takes the ones it started with it. Every value is fake.

const parent = (id: string) => ({ "paseo.parent-agent-id": id });

const chat = (id: string, more: Partial<Lead> = {}): Lead => ({
  id,
  provider: "max",
  title: id,
  status: "idle",
  updatedAt: "2026-12-20T10:00:00.000Z",
  labels: {},
  ...more,
});

async function fixture(agents: Lead[]) {
  const asked: string[] = [];
  const state = {
    agents,
    /** what happens right before each read */
    before: (_read: number) => undefined as void,
    reads: 0,
    refuse: "",
    deaf: false,
    down: false,
  };
  const gone = (id: string): void => {
    state.agents = state.agents.filter((one) => one.id !== id);
    const under = state.agents.filter((one) => one.labels?.["paseo.parent-agent-id"] === id);
    under.forEach((one) => gone(one.id));
  };
  const answers: Record<string, (args: readonly unknown[]) => unknown> = {
    fetchAgents: () => {
      if (state.down) throw new Error("offline");
      state.before(++state.reads);
      return {
        entries: state.agents.map((agent) => ({ agent: structuredClone(agent) })),
        pageInfo: { nextCursor: null },
      };
    },
    archiveAgent: ([id]) => {
      asked.push(String(id));
      if (id === state.refuse) throw new Error("Paseo refused");
      if (!state.deaf) gone(String(id));
      return {};
    },
  };
  const fake = fakeLink([], false, {
    call: async (method, args = [], server) => {
      if (server !== "lab") throw new Error("not the server asked for");
      const answer = answers[method];
      if (!answer) throw new Error("Unexpected call " + method);
      return answer(args);
    },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;

  const archive = (ids: string[], keep: string[] = []) =>
    scope.run(accountArchive, { input: { server: "lab", from: "max", agents: ids, keep } });
  const facts = (id: string) =>
    scope.run(workFacts, { input: state.agents })(state.agents.find((one) => one.id === id)!);
  return { scope, state, asked, archive, facts };
}

test("each piece of work says what it does; a chat counts the ones it started, for an archive takes them too", async () => {
  const lead = { role: "lead", project: "create", mission: "tool-max" };
  const { scope, facts } = await fixture([
    chat("turn", { status: "running" }),
    chat("job", { backgroundWork: { count: 2, runningCount: 1 } }),
    chat("asks", { pendingPermissions: [{}] }),
    chat("rest", { lastUserMessageAt: "2026-12-21T10:00:00.000Z" }),
    chat("closed", { status: "closed", updatedAt: undefined }),
    chat("top", { status: "closed" }),
    chat("mid", { labels: parent("top"), updatedAt: "2026-12-24T10:00:00.000Z" }),
    chat("low", { labels: parent("mid"), provider: "other", status: "running" }),
    chat("old-lead", { labels: lead, status: "closed", createdAt: "2026-12-01T10:00:00.000Z" }),
    chat("lead", { labels: { ...lead, ...parent("rest") }, createdAt: "2026-12-02T10:00:00.000Z" }),
    chat("beat", { labels: { role: "heartbeat" } }),
  ]);

  expect(["turn", "job", "asks", "rest", "closed", "top"].map((id) => facts(id).state)).toEqual([
    "works",
    "works",
    "asks",
    "rest",
    "closed",
    "works",
  ]);
  expect(facts("top")).toMatchObject({ under: ["mid", "low"], at: "2026-12-24T10:00:00.000Z" });
  expect(facts("closed").at).toBe("");

  const key = "create/tool-max";
  expect(facts("lead").missions).toEqual([{ role: "lead", key }]);
  // a newer lead has the mission now
  expect(facts("old-lead").missions).toEqual([]);
  expect(facts("rest")).toMatchObject({
    missions: [{ role: "started", key }],
    at: "2026-12-21T10:00:00.000Z",
  });
  expect(facts("beat").heartbeat).toBe(true);
  await scope.close();
});

test("the picked chats are archived on their server; one archived with the chat that started it counts too", async () => {
  const { scope, state, asked, archive } = await fixture([
    chat("a"),
    chat("a1", { labels: parent("a") }),
    chat("b", { status: "closed" }),
    chat("keep", { status: "running" }),
    chat("else", { provider: "team" }),
  ]);

  const said = await archive(["a", "a1", "b"], ["keep"]);
  expect(said).toMatchObject({
    kind: "archived",
    lines: [{ state: "archived" }, { state: "archived" }, { state: "archived" }],
  });
  expect(asked).toEqual(["a", "b"]);
  expect(state.agents.map((one) => one.id)).toEqual(["keep", "else"]);
  await scope.close();
});

test("one that began to work, asks, moved, or started a chat that works or stays is not archived, and says why", async () => {
  const { scope, state, asked, archive } = await fixture([
    chat("a"),
    chat("turn"),
    chat("asks"),
    chat("moved"),
    chat("top"),
    chat("low", { provider: "team", labels: parent("top") }),
    chat("boss"),
    chat("stays", { labels: parent("boss") }),
  ]);
  // the list was read before; now, right before the first archive, they changed
  state.before = (read) => {
    if (read !== 2) return;

    const set = (id: string, more: Partial<Lead>) =>
      Object.assign(
        state.agents.find((one) => one.id === id)!,
        more,
      );
    set("turn", { status: "running" });
    set("asks", { pendingPermissions: [{}] });
    set("moved", { provider: "team" });
    set("low", { status: "running" });
  };

  const said = await archive(["a", "turn", "asks", "moved", "top", "boss"], ["stays"]);
  expect(said.kind === "archived" && said.lines.map((one) => one.name + ": " + one.why)).toEqual([
    "a: ",
    "turn: It works now.",
    "asks: It waits for you.",
    "moved: It is on another account now.",
    "top: It works now.",
    "boss: It started stays, which stays.",
  ]);
  expect(asked).toEqual(["a"]);
  await scope.close();
});

test("a new chat on the account stops it before the first archive; so does another change, or no answer", async () => {
  const { scope, state, asked, archive } = await fixture([chat("a"), chat("new")]);
  expect(await archive(["a"])).toEqual({
    kind: "refused",
    why: "New on this account: new. Look again.",
  });

  const changing = await scope.resolve(busy);
  changing.add("lab");
  expect(await archive(["a"], ["new"])).toMatchObject({ kind: "refused" });
  changing.delete("lab");

  state.down = true;
  expect(await archive(["a"], ["new"])).toMatchObject({ kind: "failed" });
  expect(asked).toEqual([]);
  expect(changing.has("lab")).toBe(false);
  await scope.close();
});

test("an archive Paseo refuses, or answers and does not do, is not called archived; the rest go on", async () => {
  const { scope, state, archive } = await fixture([chat("a"), chat("b"), chat("c")]);
  state.refuse = "a";
  const why = "Paseo did not archive it. Try again.";
  expect(await archive(["a", "b"], ["c"])).toMatchObject({
    lines: [
      { id: "a", state: "failed", why },
      { id: "b", state: "archived" },
    ],
  });

  state.deaf = true;
  expect(await archive(["c"], ["a"])).toMatchObject({ lines: [{ id: "c", state: "failed", why }] });
  await scope.close();
});
