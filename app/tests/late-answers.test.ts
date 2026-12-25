import { exits } from "@tinkered/cli/test";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { find, finds, toggleFind } from "@/paseo/find";
import { againArchived, loadArchived, shelf } from "@/paseo/resume";
import { offer, offerCommands, unoffer } from "@/paseo/suggest";
import { chooseModel, picks } from "@/paseo/tune";

import { fakeLink, joined } from "./browser/paseo-side";

// The human goes on while the daemon still answers: a newer search, a closed bar, or a / taken away. The daemon here
// answers one call after the other, in the order asked.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const slashes = {
  agentId: "a1",
  commands: [{ name: "compact", description: "Compact the context", argumentHint: "" }],
  error: null,
  requestId: "r1",
};

/** "the" has four pages of matches; any other word has one match. */
function searched(args: readonly unknown[]) {
  const { query, cursor = 1 } = JSON.parse(JSON.stringify(args[0]));
  return query === "the"
    ? { locations: [{ seq: cursor }], nextCursor: cursor < 4 ? cursor + 1 : null }
    : { locations: [{ seq: 77 }], nextCursor: null };
}

/** The archived agents: a search gives one agent with that title. */
function archived(args: readonly unknown[]) {
  const { search = "all" } = JSON.parse(JSON.stringify(args[0]));
  const agent = { id: search, title: search, archivedAt: "2026-12-24T10:00:00Z" };
  return { entries: [{ agent, project: null }], pageInfo: { hasMore: false } };
}

async function tab(clock?: ReturnType<typeof makeTestClock>) {
  let line: Promise<unknown> = Promise.resolve();
  const fake = fakeLink([], false, {
    call: (method, args) => {
      // every session on the host is read for a word: the longer the word, the shorter the read
      if (method === "fetchAgentHistory") {
        const said = archived(args);
        const wait = 100 - 10 * String(said.entries[0]?.agent.id).length;
        return new Promise((done) => setTimeout(() => done(said), wait));
      }
      line = line.then(() => (method === "listCommands" ? slashes : searched(args)));
      return line;
    },
  });
  const backend = paseo({
    store: { getItem: () => null, setItem: () => undefined },
    go: () => undefined,
  });
  return joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    clock,
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
}

const agent = "a1";

test("a new search wins over an older one that still reads its pages", async () => {
  const live = await tab();
  expect(await live.run(toggleFind, { input: { agent } })).toEqual({ kind: "opened" });

  const older = live.run(find, { input: { agent, query: "the" } });
  const newer = live.run(find, { input: { agent, query: "theory" } });

  expect(await newer).toEqual({ kind: "found", seq: 77 });
  expect(await older).toEqual({ kind: "stale" });
  expect(live.resolve(finds)).toMatchObject([{ query: "theory", hits: [77], state: "done" }]);
  await live.close();
});

test("a find bar that closes while the search reads stays closed", async () => {
  const live = await tab();
  await live.run(toggleFind, { input: { agent } });

  const search = live.run(find, { input: { agent, query: "the" } });
  expect(await live.run(toggleFind, { input: { agent } })).toEqual({ kind: "closed" });

  expect(await search).toEqual({ kind: "stale" });
  expect(live.resolve(finds)).toEqual([]);
  await live.close();
});

test("commands that come after the / has gone open no list", async () => {
  const live = await tab();

  const offered = live.run(offerCommands, { input: { agent, query: "", to: 1 } });
  await live.run(unoffer);

  expect(await offered).toEqual({ kind: "stale" });
  expect(live.resolve(offer)).toBeNull();
  await live.close();
});

test("a new search of the archived agents wins over an older one that answers later", async () => {
  const live = await tab();

  const older = live.run(loadArchived, { input: { search: "the" } });
  const newer = live.run(loadArchived, { input: { search: "theory" } });

  expect(await newer).toEqual({ kind: "listed", count: 1 });
  expect(await older).toEqual({ kind: "stale" });
  expect(live.resolve(shelf)).toMatchObject({ state: "done", entries: [{ title: "theory" }] });
  await live.close();
});

test("Paseo is back and the list reads again, while the human types a new search: the new search wins", async () => {
  const live = await tab();
  await live.run(loadArchived, { input: { search: "the" } });

  const again = live.run(againArchived, { input: {} });
  const newer = live.run(loadArchived, { input: { search: "theory" } });

  expect(await newer).toEqual({ kind: "listed", count: 1 });
  expect(await again).toEqual({ kind: "stale" });
  expect(live.resolve(shelf)).toMatchObject({ state: "done", entries: [{ title: "theory" }] });
  await live.close();
});

test("a model Paseo took: the pick shows a short while more, then the agent's own model does", async () => {
  const clock = makeTestClock({ now: 0 });
  const live = await tab(clock);

  const chosen = live.run(chooseModel, { input: { agent, provider: "claude", model: "m2" } });
  expect(live.resolve(picks)[agent]).toMatchObject({ model: { value: "m2", done: false } });
  await expect.poll(() => live.resolve(picks)[agent]?.model?.done).toBe(true);

  clock.advance(1499);
  await new Promise((done) => setTimeout(done, 5));
  expect(live.resolve(picks)[agent]?.model?.value).toBe("m2");

  clock.advance(1);
  expect(await chosen).toEqual({ kind: "chosen" });
  expect(live.resolve(picks)[agent]?.model).toBeUndefined();
  await live.close();
});
