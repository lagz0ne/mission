import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { find, finds, toggleFind } from "@/paseo/find";
import { offer, offerCommands, unoffer } from "@/paseo/suggest";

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

async function tab() {
  let line: Promise<unknown> = Promise.resolve();
  const fake = fakeLink([], false, {
    call: (method, args) => {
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
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
}

const agent = "a1";

test("a new search wins over an older one that still reads its pages", async () => {
  const live = await tab();
  await live.run(toggleFind, { input: { agent } });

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
  await live.run(toggleFind, { input: { agent } });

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
