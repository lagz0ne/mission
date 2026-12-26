import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { terms } from "@/terms/contract";
import { termsServer } from "@/terms/owners.server";

// Who owns a terminal, on the server: `terminals.jsonl` at the root of a ledger folder made for the test, read into the
// live cell, and the human's lines written to it. The file the command line writes (src/mission/terms.ts of the repo).

/** A line of the file, as the command line writes it. */
const line = (o: Record<string, string>) =>
  JSON.stringify({ t: "2026-12-16T08:00:00Z", by: "paseo-1", ...o });

/** A server on `dir`, and a tab joined to it by the memory transport, the tab reading the live owners. */
async function joined(dir: string) {
  const owners = termsServer({ dir, host: hostOf({ backend: disk }) });
  const server = await createScope({
    clock: makeTestClock({ now: Date.parse("2026-12-16T09:00:00Z") }),
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      owners,
      terms.api({
        implement: { "terms.own": owners.own, "terms.end": owners.end, "terms.hand": owners.hand },
      }),
      terms.live({ serve: true }),
      memory.server({ services: [terms.api, terms.live] }),
    ],
  }).ready;

  const tab = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      memory.client({ peer: server }),
      terms.api({ remote: memory.client }),
      terms.live({ read: memory.client }),
    ],
  }).ready;

  const live = tab.resolve(terms.live.termOwners.where({}));
  const stop = live.watch(() => undefined);

  return {
    owners,
    server,
    tab,
    live,
    close: async () => {
      stop();
      await tab.close();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("the owners read as the file says: the last own holds, hand sets, end removes, a broken line is passed over", async () => {
  const dir = mkdtempSync(`${tmpdir()}/terms-`);
  writeFileSync(
    `${dir}/terminals.jsonl`,
    [
      JSON.stringify({
        t: "2026-12-16T08:00:00Z",
        by: "paseo-1",
        kind: "own",
        id: "t1",
        owner: "mission/app",
        name: "Build",
        made: true,
      }),
      '{"kind":"own","id":"t9",',
      line({ kind: "own", id: "t2", owner: "mission", name: "Shell" }),
      line({ kind: "own", id: "t3", owner: "/no good", name: "Bad" }),
      line({ kind: "hand", id: "t2", to: "mission/app" }),
      line({ kind: "own", id: "t2", owner: "mission", name: "Shell again" }),
      line({ kind: "hand", id: "t1", to: "mission/app" }),
      line({ kind: "hand", id: "t7", to: "mission/app" }),
      line({ kind: "hand", id: "t8", to: "mission/app" }),
      line({ kind: "hand", id: "t8", to: "" }),
      line({ kind: "own", id: "t4", owner: "mission/old", name: "Gone" }),
      line({ kind: "end", id: "t4" }),
      line({ kind: "own", id: "", owner: "mission", name: "No id" }),
      "",
    ].join("\n"),
  );
  const { owners, server, live, close } = await joined(dir);

  // an own clears a hand-over; a hand-over of a terminal with no owner keeps it with owner "", until it is taken back
  expect(server.run(owners.read)).toEqual([
    {
      id: "t1",
      owner: "mission/app",
      name: "Build",
      t: "2026-12-16T08:00:00Z",
      made: true,
      handedTo: "mission/app",
    },
    {
      id: "t2",
      owner: "mission",
      name: "Shell again",
      t: "2026-12-16T08:00:00Z",
      made: false,
      handedTo: "",
    },
    {
      id: "t7",
      owner: "",
      name: "",
      t: "2026-12-16T08:00:00Z",
      made: false,
      handedTo: "mission/app",
    },
  ]);
  // the live cell, as each tab reads it
  await expect
    .poll(() =>
      live
        .get()
        .map((one) => `${one.id} ${one.owner} ${one.handedTo}`)
        .sort(),
    )
    .toEqual(["t1 mission/app mission/app", "t2 mission ", "t7  mission/app"]);
  expect(server.run(owners.sync)).toBe(3);

  await close();
});

test("the human's lines: an owner made or adopted, a hand-over and back, an end; each refusal says why", async () => {
  const dir = mkdtempSync(`${tmpdir()}/terms-`);
  const { owners, server, tab, live, close } = await joined(dir);

  // Exercise an empty sync even when the server closes before the startup timer fires.
  expect(server.run(owners.sync)).toBe(0);
  expect(live.get()).toEqual([]);

  const own = (id: string, owner: string, made: boolean) =>
    tab.run(terms.api["terms.own"], { input: { id, owner, name: `T ${id}`, made } });
  const hand = (id: string, to: string) => tab.run(terms.api["terms.hand"], { input: { id, to } });

  expect(await own("t1", "no good/at all", true)).toEqual({
    kind: "refused",
    why: 'an owner is a mission <project>/<slug> or a project, not "no good/at all"',
  });
  // a terminal with no owner goes to a mission, not to a project
  expect(await hand("t3", "mission")).toEqual({
    kind: "refused",
    why: 'terminal t3 goes only to a mission, not "mission"',
  });
  expect(await hand("t3", "mission/app")).toEqual({ kind: "written" });
  await expect
    .poll(() => live.get().map((one) => `${one.id} ${one.owner} ${one.handedTo}`))
    .toEqual(["t3  mission/app"]);
  expect(await hand("t3", "")).toEqual({ kind: "written" });
  await expect.poll(() => live.get()).toEqual([]);

  expect(await own("t1", "mission/app", true)).toEqual({ kind: "written" });
  expect(await own("t2", "mission", false)).toEqual({ kind: "written" });
  await expect
    .poll(() =>
      live
        .get()
        .map((one) => `${one.id} ${one.owner} ${one.made}`)
        .sort(),
    )
    .toEqual(["t1 mission/app true", "t2 mission false"]);

  // one with an owner goes only to its owner mission: not another mission, not a project's
  expect(await hand("t1", "mission/other")).toEqual({
    kind: "refused",
    why: 'terminal t1 goes only to its owner mission, not "mission/other"',
  });
  expect(await hand("t2", "mission")).toEqual({
    kind: "refused",
    why: 'terminal t2 goes only to its owner mission, not "mission"',
  });
  expect(await hand("t1", "mission/app")).toEqual({ kind: "written" });
  await expect.poll(() => live.get().find((one) => one.id === "t1")?.handedTo).toBe("mission/app");
  expect(await hand("t1", "")).toEqual({ kind: "written" });
  await expect.poll(() => live.get().find((one) => one.id === "t1")?.handedTo).toBe("");

  expect(await tab.run(terms.api["terms.end"], { input: { id: "t2" } })).toEqual({
    kind: "written",
  });
  await expect.poll(() => live.get().map((one) => one.id)).toEqual(["t1"]);

  // each line by the human, at the server's time, as the command line reads them
  const at = { t: "2026-12-16T09:00:00.000Z", by: "human" };
  expect(
    readFileSync(`${dir}/terminals.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map((one) => JSON.parse(one)),
  ).toEqual([
    { ...at, kind: "hand", id: "t3", to: "mission/app" },
    { ...at, kind: "hand", id: "t3", to: "" },
    { ...at, kind: "own", id: "t1", owner: "mission/app", name: "T t1", made: true },
    { ...at, kind: "own", id: "t2", owner: "mission", name: "T t2", made: false },
    { ...at, kind: "hand", id: "t1", to: "mission/app" },
    { ...at, kind: "hand", id: "t1", to: "" },
    { ...at, kind: "end", id: "t2" },
  ]);

  await close();
});

test("a line the command line writes reaches each tab", async () => {
  const dir = mkdtempSync(`${tmpdir()}/terms-`);
  writeFileSync(
    `${dir}/terminals.jsonl`,
    line({ kind: "own", id: "t1", owner: "mission/app", name: "Build" }) + "\n",
  );
  const { live, close } = await joined(dir);
  await expect.poll(() => live.get().map((one) => one.id)).toEqual(["t1"]);

  appendFileSync(
    `${dir}/terminals.jsonl`,
    line({ kind: "own", id: "t2", owner: "mission/app", name: "Sudo" }) + "\n",
  );
  await expect
    .poll(
      () =>
        live
          .get()
          .map((one) => one.id)
          .sort(),
      { timeout: 5000 },
    )
    .toEqual(["t1", "t2"]);
  appendFileSync(`${dir}/terminals.jsonl`, line({ kind: "end", id: "t1" }) + "\n");
  await expect.poll(() => live.get().map((one) => one.id), { timeout: 5000 }).toEqual(["t2"]);

  await close();
});
