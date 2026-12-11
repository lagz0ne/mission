import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { disk } from "@repo/cmds/host.ts";
import { hostOf } from "@repo/src/mission/deps.ts";

import { board } from "@/board";
import { ledgers } from "@/board/ledgers.server";

// The board reads the scrubbed fixture ledgers of the repo (never a real ledger folder).
const fixtures = new URL("../../test/fixtures/ledgers", import.meta.url).pathname;

/** A server with the board on the fixtures, and a tab joined to it by the memory transport. */
async function joined(dir: string) {
  const store = ledgers({ dir, host: hostOf({ backend: disk }) });
  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      store,
      board.api({ implement: { "board.read": store.read } }),
      memory.server({ services: [board.api] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [memory.client({ peer: server }), board.api({ remote: memory.client })],
  }).ready;
  return { server, tab };
}

test("the board lists each project of the fixtures with its missions and roads", async () => {
  const { server, tab } = await joined(fixtures);
  const got = await tab.run(board.api["board.read"], { input: {} });

  expect(got.projects.map((p) => p.name)).toEqual(["alpha", "beta"]);
  const missions = got.projects.flatMap((p) => p.missions);
  expect(missions.filter((m) => m.project === "alpha").map((m) => m.slug)).toEqual([
    "levuh-r",
    "muke-zamur",
    "temuro-gozako",
    "voca-buhep",
  ]);
  // the reporter's ledger is no mission
  expect(missions.some((m) => m.slug === "reporter")).toBe(false);

  // a leg's last line wins: bobo was an ask, then done
  const muke = missions.filter((m) => m.slug === "muke-zamur");
  expect(muke.flatMap((m) => m.legs.filter((l) => l.leg === "bobo"))).toEqual([
    expect.objectContaining({ state: "done", text: "duhug jebahiru 7239-56-70" }),
  ]);
  expect(muke.map((m) => m.last)).toEqual([expect.stringMatching(/^2026-\d\d-\d\dT/)]);

  // a mission with an ask shows the ask on its strip
  const temuro = missions.filter((m) => m.slug === "temuro-gozako");
  expect(temuro.map((m) => m.state)).toEqual(["ask"]);
  expect(temuro.flatMap((m) => m.legs.filter((l) => l.leg === "lodu").map((l) => l.state))).toEqual(["ask"]);

  await tab.close();
  await server.close();
});

test("what waits on the human is every leg in state ask", async () => {
  const { server, tab } = await joined(fixtures);
  const got = await tab.run(board.api["board.read"], { input: {} });
  const asks = got.projects.flatMap((p) => p.missions.flatMap((m) => m.legs.filter((l) => l.state === "ask")));

  expect(got.asks.length).toBe(asks.length);
  expect(got.asks).toContainEqual(expect.objectContaining({ project: "alpha", slug: "temuro-gozako", leg: "lodu", since: "2026-11-30T16:38:15Z" }));

  await tab.close();
  await server.close();
});

test("a folder with no ledgers gives an empty board", async () => {
  const { server, tab } = await joined(new URL("./no-such-ledgers", import.meta.url).pathname);
  expect(await tab.run(board.api["board.read"], { input: {} })).toEqual({ projects: [], asks: [] });
  await tab.close();
  await server.close();
});

