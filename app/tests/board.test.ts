import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  existsSync,
  writeFileSync,
  renameSync,
  utimesSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, operation, resource } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { boardApi } from "@/board/contract";
import { ledgers } from "@/board/ledgers.server";
import { moveQuestions, seeAnswer } from "@/questions/keeper.server";

import { noFirst } from "./browser/first-doer";

// The board reads the scrubbed fixture ledgers of the repo (never a real ledger folder).
const fixtures = new URL("../../test/fixtures/ledgers", import.meta.url).pathname;

/** A server with the board on the fixtures, and a tab joined to it by the memory transport. */
async function joined(dir: string) {
  const store = ledgers({ dir, host: hostOf({ backend: disk }) });
  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      store,
      board.api({
        implement: {
          "board.read": store.read,
          "mission.read": store.detail,
          "question.stands": store.stands,
          "ask.answer": store.answer,
          "projects.read": operation({
            label: "test.board.projects",
            input: boardApi["projects.read"].input,
            run: () => ({ projects: [], parent: "" }),
          }),
          "project.add": operation({
            label: "test.board.addProject",
            input: boardApi["project.add"].input,
            run: () => ({ kind: "failed", why: "not here" }) as const,
          }),
          "mission.page": operation({
            label: "test.board.page",
            input: boardApi["mission.page"].input,
            run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
          }),
          ...noFirst,
          "doer.run": operation({
            label: "test.board.doer",
            input: boardApi["doer.run"].input,
            run: () => ({ kind: "failed", why: "not here" }) as const,
          }),
          "mission.run": operation({
            label: "test.board.run",
            input: boardApi["mission.run"].input,
            run: () => ({ kind: "failed", why: "not here" }) as const,
          }),
        },
      }),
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
  expect(temuro.flatMap((m) => m.legs.filter((l) => l.leg === "lodu").map((l) => l.state))).toEqual(
    ["ask"],
  );

  await tab.close();
  await server.close();
});

test("a Done-when review is not something that landed; a stream still open is not either", async () => {
  const dir = mkdtempSync(`${tmpdir()}/landed-`);
  mkdirSync(`${dir}/p`);
  const line = (o: Record<string, string>) =>
    JSON.stringify({ t: "2026-12-12T10:00:00Z", by: "paseo-1", ...o });
  writeFileSync(
    `${dir}/p/x.jsonl`,
    [
      line({ stream: "dw.1", kind: "open", text: "Done when 1 holds" }),
      line({ stream: "dw.1", kind: "close", text: "holds" }),
      line({ stream: "s1", kind: "open", text: "the panel" }),
      line({ t: "2026-12-12T11:00:00Z", stream: "s1", kind: "close", text: "shipped abc" }),
      line({ stream: "s2", kind: "open", text: "still open" }),
    ].join("\n") + "\n",
  );
  const { server, tab } = await joined(dir);
  const got = await tab.run(board.api["board.read"], { input: {} });

  expect(got.projects[0]?.missions[0]?.landed).toEqual([
    {
      at: "2026-12-12T11:00:00Z",
      kind: "ship",
      leg: "s1",
      title: "the panel",
      text: "shipped abc",
      result: "",
      proof: "none",
    },
  ]);

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("each open stream says its leg and who opened it; a closed one is not listed; none open, no list", async () => {
  // pair-phone: a doer's row names the leg it holds by the streams it opened (the open line's `by`)
  const dir = mkdtempSync(`${tmpdir()}/open-`);
  mkdirSync(`${dir}/p`);
  const line = (o: Record<string, string>) =>
    JSON.stringify({ t: "2026-12-22T10:00:00Z", by: "paseo-1234567", ...o });
  writeFileSync(
    `${dir}/p/x.jsonl`,
    [
      line({ kind: "leg", leg: "build", state: "now", text: "the build" }),
      line({ kind: "leg", leg: "work", state: "next", text: "the work" }),
      line({ kind: "leg", leg: "fix", state: "cut", text: "the fix" }),
      line({ stream: "build.1", kind: "open", text: "the text", leg: "build" }),
      line({ by: "paseo-abcdef0", stream: "logo.x", kind: "open", text: "the logo" }),
      // no --leg: its leg as the ledger finds it: a leg's name first (work), then a word and a leg (fix.build)
      line({ by: "paseo-abcdef0", stream: "work.build.2", kind: "open", text: "more work" }),
      // a cut leg is off the road (fix): the word and the leg (build); a --leg off the road, or no leg found: none
      line({ by: "paseo-abcdef0", stream: "fix.build.3", kind: "open", text: "more build" }),
      line({ stream: "gone.1", kind: "open", text: "gone", leg: "gone" }),
      line({ stream: "old.1", kind: "open", text: "old" }),
      line({ t: "2026-12-22T11:00:00Z", stream: "old.1", kind: "close", text: "done" }),
    ].join("\n") + "\n",
  );
  writeFileSync(
    `${dir}/p/y.jsonl`,
    line({ kind: "leg", leg: "plan", state: "now", text: "x" }) + "\n",
  );
  const { server, tab } = await joined(dir);
  const got = await tab.run(board.api["board.read"], { input: {} });
  const of = (slug: string) => got.projects[0]?.missions.find((one) => one.slug === slug);

  expect([...(of("x")?.open ?? [])].sort((a, b) => a.stream.localeCompare(b.stream))).toEqual([
    { stream: "build.1", leg: "build", by: "paseo-1234567", at: "2026-12-22T10:00:00Z" },
    { stream: "fix.build.3", leg: "build", by: "paseo-abcdef0", at: "2026-12-22T10:00:00Z" },
    { stream: "gone.1", leg: "", by: "paseo-1234567", at: "2026-12-22T10:00:00Z" },
    { stream: "logo.x", leg: "", by: "paseo-abcdef0", at: "2026-12-22T10:00:00Z" },
    { stream: "work.build.2", leg: "work", by: "paseo-abcdef0", at: "2026-12-22T10:00:00Z" },
  ]);
  expect(of("y")).not.toHaveProperty("open");

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a leg under a leg names its parent, a leg that waits names what it waits on; a flat leg has neither", async () => {
  const dir = mkdtempSync(`${tmpdir()}/depth-`);
  mkdirSync(`${dir}/p`);
  const line = (o: Record<string, string>) =>
    JSON.stringify({ t: "2026-12-14T04:00:00Z", by: "paseo-1", kind: "leg", ...o });
  const lines = [
    line({ leg: "brief", state: "now", text: "first wording" }),
    line({ leg: "brief", state: "now", text: "the brief", t: "2026-12-14T04:10:00Z" }),
    line({ leg: "tint", state: "next", text: "the hues", under: "brief" }),
    line({ leg: "fence", state: "next", text: "the fence", waits: "brief,tint" }),
  ];
  writeFileSync(`${dir}/p/x.jsonl`, lines.join("\n") + "\n");
  const { server, tab } = await joined(dir);

  const got = await tab.run(board.api["board.read"], { input: {} });
  const [x] = got.projects.flatMap((p) => p.missions);
  expect(x?.legs).toEqual([
    {
      leg: "brief",
      state: "now",
      text: "the brief",
      since: "2026-12-14T04:00:00Z",
      textAt: "2026-12-14T04:10:00Z",
    },
    {
      leg: "tint",
      state: "next",
      text: "the hues",
      since: "2026-12-14T04:00:00Z",
      textAt: "2026-12-14T04:00:00Z",
      under: "brief",
    },
    {
      leg: "fence",
      state: "next",
      text: "the fence",
      since: "2026-12-14T04:00:00Z",
      textAt: "2026-12-14T04:00:00Z",
      waits: ["brief", "tint"],
    },
  ]);

  const one = await tab.run(board.api["mission.read"], { input: { project: "p", slug: "x" } });
  expect(one.kind === "found" ? one.legs.map((l) => [l.leg, l.under, l.waits]) : []).toEqual([
    ["brief", undefined, undefined],
    ["tint", "brief", undefined],
    ["fence", undefined, ["brief", "tint"]],
  ]);

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a retired mission: its asks leave what waits on the human, its retire is in what landed, until a lead writes", async () => {
  const dir = mkdtempSync(`${tmpdir()}/retired-`);
  mkdirSync(`${dir}/p`);
  const line = (o: Record<string, string>) =>
    JSON.stringify({ t: "2026-12-12T10:00:00Z", by: "paseo-1", ...o });
  const lines = [
    line({ kind: "leg", leg: "logo", state: "ask", text: "Which logo?" }),
    line({
      t: "2026-12-13T00:01:12Z",
      by: "human",
      stream: "-",
      kind: "step",
      text: "retired: 0 open streams parked; claims freed: none",
    }),
  ];
  writeFileSync(`${dir}/p/x.jsonl`, lines.join("\n") + "\n");
  const { server, tab } = await joined(dir);
  const got = await tab.run(board.api["board.read"], { input: {} });

  const [x] = got.projects.flatMap((p) => p.missions);
  expect(x).toMatchObject({ retired: "2026-12-13T00:01:12Z", legs: [{ state: "ask" }] });
  expect(got.asks).toEqual([]);
  expect(x?.landed).toEqual([
    {
      at: "2026-12-13T00:01:12Z",
      kind: "retire",
      leg: "",
      title: "Retired",
      text: "0 open streams parked; claims freed: none",
      result: "",
      proof: "",
    },
  ]);
  await tab.close();
  await server.close();

  // started again: its new lead's first line ends the retire, and the ask waits on the human again
  writeFileSync(
    `${dir}/p/x.jsonl`,
    [...lines, line({ t: "2026-12-13T01:00:00Z", stream: "-", kind: "step", text: "back" })].join(
      "\n",
    ) + "\n",
  );
  const again = await joined(dir);
  const now = await again.tab.run(board.api["board.read"], { input: {} });
  expect(now.projects).toMatchObject([{ missions: [{ retired: "" }] }]);
  expect(now.asks.map((one) => one.leg)).toEqual(["logo"]);

  await again.tab.close();
  await again.server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("each mission keeps what landed last: streams closed with what they were for and their check, legs done", async () => {
  const { server, tab } = await joined(fixtures);
  const got = await tab.run(board.api["board.read"], { input: {} });
  const of = (slug: string) =>
    got.projects.flatMap((p) => p.missions).find((m) => m.slug === slug)?.landed ?? [];

  // the newest first, at most 8; a leg done the last time it was
  const muke = of("muke-zamur");
  expect(muke).toHaveLength(8);
  expect(muke[0]).toEqual({
    at: "2026-11-29T04:54:35Z",
    kind: "leg",
    leg: "bobo",
    title: "bobo",
    text: "duhug jebahiru 7239-56-70",
    result: "",
    proof: "",
  });
  // a closed stream: what it opened for, what the close said, its check at close
  expect(muke[2]).toMatchObject({
    kind: "ship",
    leg: "b7-lafadipo",
    title: "zewik Jas nir lafadipo muke + voca cahe Muke · Levuh R (duhug 7239-56-70)",
    text: "caracan 61c889ma; ZI-5..ZI-95 cahe b: levuh-r (F482)",
    proof: "proxy",
  });
  expect(of("levuh-r")[0]).toMatchObject({ kind: "ship", result: "ok", proof: "fact" });
  expect(of("levuh-r").map((one) => one.at)).toEqual(
    of("levuh-r")
      .map((one) => one.at)
      .sort()
      .reverse(),
  );

  await tab.close();
  await server.close();
});

test("what waits on the human is every leg in state ask", async () => {
  const { server, tab } = await joined(fixtures);
  const got = await tab.run(board.api["board.read"], { input: {} });
  const asks = got.projects.flatMap((p) =>
    p.missions.flatMap((m) => m.legs.filter((l) => l.state === "ask")),
  );

  expect(got.asks.length).toBe(asks.length);
  expect(got.asks).toContainEqual(
    expect.objectContaining({
      project: "alpha",
      slug: "temuro-gozako",
      leg: "lodu",
      since: "2026-11-30T16:38:15Z",
    }),
  );

  await tab.close();
  await server.close();
});

test("an ask is answered by a human: note on its leg after it was asked; asked again, it is open again", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  cpSync(fixtures, dir, { recursive: true });
  const file = `${dir}/alpha/temuro-gozako.jsonl`;
  const add = (line: object) => appendFileSync(file, `${JSON.stringify(line)}\n`);
  const { server, tab } = await joined(dir);
  const lodu = async () => {
    const got = await tab.run(board.api["board.read"], { input: {} });
    const ask = got.asks.find((one) => one.slug === "temuro-gozako" && one.leg === "lodu");
    const leg = got.projects
      .find((p) => p.name === "alpha")
      ?.missions.find((m) => m.slug === "temuro-gozako")
      ?.legs.find((l) => l.leg === "lodu");
    return { ask: ask?.answered, leg: leg?.answered };
  };

  // a human: note from before it was asked, and a lead's own note after: not its answer
  add({ t: "2026-11-30T16:00:00Z", by: "human", kind: "note", leg: "lodu", text: "human: old" });
  add({ t: "2026-12-01T09:00:00Z", by: "lead", kind: "note", leg: "lodu", text: "still waits" });
  add({
    t: "2026-12-01T09:30:00Z",
    by: "human",
    kind: "note",
    leg: "wonago",
    text: "human: other leg",
  });
  expect(await lodu()).toEqual({ ask: undefined, leg: undefined });

  // the answer, as a lead passes one on from the chat: by the lead, its text a human: note
  add({ t: "2026-12-01T10:00:00Z", by: "lead", kind: "note", leg: "lodu", text: "human: yes" });
  expect(await lodu()).toEqual({ ask: "2026-12-01T10:00:00Z", leg: "2026-12-01T10:00:00Z" });

  // a follow-up ask line on the same leg (no now between: the same since): a new question, open again
  add({
    t: "2026-12-01T10:10:00Z",
    by: "lead",
    kind: "leg",
    leg: "lodu",
    state: "ask",
    text: "and the size?",
  });
  expect(await lodu()).toEqual({ ask: undefined, leg: undefined });
  add({ t: "2026-12-01T10:20:00Z", by: "human", kind: "note", leg: "lodu", text: "Human: small" });
  expect(await lodu()).toEqual({ ask: "2026-12-01T10:20:00Z", leg: "2026-12-01T10:20:00Z" });

  // the same leg asked again (its lead moved it on, then asked once more): a new since, open again
  add({
    t: "2026-12-01T10:30:00Z",
    by: "lead",
    kind: "leg",
    leg: "lodu",
    state: "now",
    text: "on it",
  });
  add({
    t: "2026-12-01T11:00:00Z",
    by: "lead",
    kind: "leg",
    leg: "lodu",
    state: "ask",
    text: "again?",
  });
  expect(await lodu()).toEqual({ ask: undefined, leg: undefined });

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("one mission in full: each leg with its goal, notes and streams; no such ledger is missing", async () => {
  const { server, tab } = await joined(fixtures);
  const got = await tab.run(board.api["mission.read"], {
    input: { project: "alpha", slug: "temuro-gozako" },
  });
  if (got.kind !== "found") throw new Error(`temuro-gozako: ${got.kind}`);

  const wonago = got.legs.find((l) => l.leg === "wonago");
  expect(wonago).toEqual(
    expect.objectContaining({
      state: "now",
      // the leg's first text is its goal, as `mission leg show` prints it; its last word is `text`
      goal: "B1: Wonago (794) cahe KI.Wonago.B5-B7; fojo .wonago tu puvel, mire, nelag, digabe, jetoma",
    }),
  );
  // its own stream, and one named for it by the tools' word rule (`<x>.wonago`)
  expect(wonago?.streams.map((s) => [s.stream, s.open, s.check, s.result])).toEqual([
    ["wonago.wuca", true, "true 7634447126", ""],
    ["lodu.wonago", true, "true 5647977324", "ok"],
  ]);
  expect(got.legs.map((l) => l.leg)).toContain("civow-ratotes");

  for (const slug of ["no-such-one", "reporter"]) {
    expect(await tab.run(board.api["mission.read"], { input: { project: "alpha", slug } })).toEqual(
      {
        kind: "missing",
      },
    );
  }
  await tab.close();
  await server.close();
});

test("an answer to an ask goes on its leg as `mission note` writes it; no such leg is refused", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  cpSync(fixtures, dir, { recursive: true });
  const { server, tab } = await joined(dir);
  const ask = { project: "alpha", slug: "temuro-gozako", leg: "lodu" };

  expect(
    await tab.run(board.api["ask.answer"], { input: { ...ask, text: "  yes, go on  " } }),
  ).toEqual({
    kind: "noted",
  });
  const lines = readFileSync(`${dir}/alpha/temuro-gozako.jsonl`, "utf8").trim().split("\n");
  expect(JSON.parse(lines.at(-1) ?? "{}")).toEqual({
    t: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
    by: "human",
    kind: "note",
    leg: "lodu",
    text: "human: yes, go on",
  });
  // the sheet reads it as the newest note of the leg
  const got = await tab.run(board.api["mission.read"], {
    input: { project: "alpha", slug: "temuro-gozako" },
  });
  const notes = got.kind === "found" ? got.legs.find((l) => l.leg === "lodu")?.notes : [];
  expect(notes?.[0]?.text).toBe("human: yes, go on");

  for (const where of [
    { ...ask, leg: "no-such-leg" },
    { ...ask, slug: "reporter" },
    { ...ask, slug: "gone" },
  ]) {
    expect(await tab.run(board.api["ask.answer"], { input: { ...where, text: "yes" } })).toEqual({
      kind: "refused",
      why: `no leg ${where.leg} on the road of alpha/${where.slug}`,
    });
  }

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function questionLedger() {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  mkdirSync(`${dir}/p`);
  const doer = { worker: "b-1", owner: "paseo-b", task: "Make the menu" };
  const leg = { kind: "leg", leg: "a", by: "paseo-b", ...doer };
  const file = `${dir}/p/one.jsonl`;
  const before = [
    {
      t: "2026-12-24T10:00:00Z",
      by: "paseo-a",
      kind: "leg",
      leg: "a",
      state: "next",
      text: "Make the menu",
    },
    {
      t: "2026-12-24T10:01:00Z",
      ...leg,
      state: "now",
      text: "building the menu",
      review: "building",
    },
    {
      t: "2026-12-24T10:02:00Z",
      ...leg,
      by: "paseo-a",
      state: "ask",
      text: "Left or right?",
      review: "ask",
    },
  ];
  writeFileSync(file, before.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const { server, tab } = await joined(dir);

  const since = "2026-12-24T10:02:00Z";
  const ask = { project: "p", slug: "one", leg: "a", text: "left", since, answered: "" };
  const later = {
    ...leg,
    t: "2026-12-24T10:03:00Z",
    state: "ask",
    review: "ask",
    text: "Publish now?",
  };
  const append = (row: object) => appendFileSync(file, JSON.stringify(row) + "\n");
  const read = () => readFileSync(file, "utf8");
  const answer = (input = ask) => tab.run(board.api["ask.answer"], { input });
  const close = async () => {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { answer, append, ask, later, read, close, tab, file, dir, doer };
}

test("an answer to a leg that a doer holds sends it back to that doer, as `mission note` does", async () => {
  const { close, tab, file, doer } = await questionLedger();
  try {
    const ask = { project: "p", slug: "one", leg: "a", text: "left" };
    expect(await tab.run(board.api["ask.answer"], { input: ask })).toEqual({ kind: "noted" });

    const written = readFileSync(file, "utf8").trim().split("\n").slice(3);
    expect(written.map((line) => JSON.parse(line))).toMatchObject([
      { kind: "note", leg: "a", text: "human: left" },
      { kind: "leg", leg: "a", state: "now", review: "building", ...doer },
    ]);
    const { asks } = await tab.run(board.api["board.read"], { input: {} });
    expect(asks).toEqual([]);
  } finally {
    await close();
  }
});

test("an answer on a retired mission is a note only: it stays retired, and its ask stays, answered", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  mkdirSync(`${dir}/p`);
  const doer = { worker: "b-1", owner: "paseo-b", task: "Make the menu" };
  const leg = { kind: "leg", leg: "a", by: "paseo-b", ...doer };
  const file = `${dir}/p/one.jsonl`;
  const before = [
    { t: "2026-12-24T10:01:00Z", ...leg, state: "now", text: "building", review: "building" },
    {
      t: "2026-12-24T10:02:00Z",
      ...leg,
      by: "paseo-a",
      state: "ask",
      text: "Left?",
      review: "ask",
    },
    {
      t: "2026-12-24T11:00:00Z",
      by: "human",
      stream: "-",
      kind: "step",
      text: "retired: 0 open streams parked",
    },
  ];
  writeFileSync(file, before.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const { server, tab } = await joined(dir);
  const row = async () => {
    const { projects } = await tab.run(board.api["board.read"], { input: {} });
    return projects.flatMap((one) => one.missions)[0];
  };

  try {
    const retired = (await row())?.retired;
    expect(retired).toBeTruthy();

    const ask = { project: "p", slug: "one", leg: "a", text: "left" };
    expect(await tab.run(board.api["ask.answer"], { input: ask })).toEqual({ kind: "noted" });

    const written = readFileSync(file, "utf8").trim().split("\n").slice(3);
    expect(written.map((line) => JSON.parse(line))).toMatchObject([
      { kind: "note", by: "human", leg: "a", text: "human: left" },
    ]);
    const after = await row();
    expect(after).toMatchObject({ retired, state: "ask", legs: [{ leg: "a", state: "ask" }] });
    expect(after?.legs[0]?.answered).toBeTruthy();
  } finally {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a ledger with a line cut in the middle keeps its mission and every other one on the board", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  cpSync(fixtures, dir, { recursive: true });
  const { server, tab } = await joined(dir);
  const read = () => tab.run(board.api["board.read"], { input: {} });

  try {
    const whole = await read();
    writeFileSync(`${dir}/alpha/temuro-gozako.jsonl`, '{"t":"2026-12-24T10:00:00Z","kind":"st', {
      flag: "a",
    });

    expect(await read()).toEqual(whole);
  } finally {
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a folder with no ledgers gives an empty board", async () => {
  const { server, tab } = await joined(new URL("./no-such-ledgers", import.meta.url).pathname);
  expect(await tab.run(board.api["board.read"], { input: {} })).toEqual({ projects: [], asks: [] });
  await tab.close();
  await server.close();
});

/** A server that follows a copy of the fixtures, and a tab that reads its live board. */
async function following(dir: string) {
  const store = ledgers({ dir, host: hostOf({ backend: disk }) });
  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      store,
      board.live({ serve: true }),
      board.pins({
        implement: {
          "pin.off": store.unpin,
          "question.move": moveQuestions,
          "question.seen": seeAnswer,
        },
      }),
      memory.server({ services: [board.live, board.pins] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      board.pins({ remote: memory.client }),
    ],
  }).ready;
  return { server, tab };
}

/** The tab's missions as `<project>/<slug> <state>`, once they read `want`. */
async function shows(tab: Awaited<ReturnType<typeof following>>["tab"], want: string[]) {
  const all = tab.resolve(board.live.missions.where({}));
  const seen = () =>
    all
      .get()
      .map((m) => `${m.project}/${m.slug} ${m.state}`)
      .sort();
  const stop = all.watch(() => undefined);

  await expect.poll(seen, { timeout: 3000 }).toEqual(want);
  const members = all.get();

  stop();
  return members;
}

test("the live board skips unchanged refreshes and publishes account waits and resets", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  mkdirSync(`${dir}/p`);
  writeFileSync(`${dir}/p/one.jsonl`, "");
  const { server, tab } = await following(dir);
  const follow = server.resolve(ledgers.follow);
  const all = tab.resolve(board.live.missions.where({}));
  const wait = () => all.get()[0]?.accountWait;
  const updates: (string | undefined)[] = [];
  const stop = all.watch(() => updates.push(wait()));

  try {
    await expect.poll(wait, { timeout: 3000 }).toBe("");
    updates.length = 0;
    follow.all();
    follow.one("p", "one");

    // The next real update also bounds the wait for any duplicate replies from the refreshes.
    const path = `${dir}/.account-waits.json`;
    writeFileSync(path, JSON.stringify({ "p/one": Date.parse("2099-01-02T03:04:00Z") }));
    await expect.poll(wait, { timeout: 3000 }).toContain("2099-01-02 03:04 UTC");
    expect(updates).not.toContain("");

    rmSync(path);
    await expect.poll(wait, { timeout: 3000 }).toBe("");
  } finally {
    stop();
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the live board follows the ledgers: a leg that changes, a ledger that goes, a project that comes", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  cpSync(fixtures, dir, { recursive: true });
  const { server, tab } = await following(dir);

  const before = await shows(tab, [
    "alpha/levuh-r now",
    "alpha/muke-zamur done",
    "alpha/temuro-gozako ask",
    "alpha/voca-buhep now",
    "beta/juted done",
    "beta/vogo-nohu now",
  ]);

  // Two asks wait on temuro-gozako: its row shows the first and one more.
  expect(before.find((m) => m.slug === "temuro-gozako")?.focus).toEqual(
    expect.objectContaining({ more: 1 }),
  );

  // A lead answers the ask: the mission moves on, and the tab hears it.
  appendFileSync(
    `${dir}/alpha/temuro-gozako.jsonl`,
    [
      `${JSON.stringify({ t: "2026-12-02T00:00:00Z", by: "paseo-1", kind: "leg", leg: "civow-ratotes", state: "done", text: "answered" })}\n`,
      `${JSON.stringify({ t: "2026-12-02T00:00:00Z", by: "paseo-1", kind: "leg", leg: "lodu", state: "done", text: "answered" })}\n`,
    ].join(""),
  );
  rmSync(`${dir}/beta/juted.jsonl`);
  mkdirSync(`${dir}/gamma`);
  writeFileSync(
    `${dir}/gamma/new-one.jsonl`,
    `${JSON.stringify({ t: "2026-12-02T00:00:00Z", by: "paseo-2", kind: "leg", leg: "start", state: "now", text: "begun" })}\n`,
  );

  const after = await shows(tab, [
    "alpha/levuh-r now",
    "alpha/muke-zamur done",
    "alpha/temuro-gozako now",
    "alpha/voca-buhep now",
    "beta/vogo-nohu now",
    "gamma/new-one now",
  ]);

  // What a lead wrote last on the now leg is what the row says.
  const focus = (slug: string) => after.find((m) => m.slug === slug)?.focus;
  expect(focus("new-one")).toEqual({ leg: "start", text: "begun", more: 0 });
  expect(focus("muke-zamur")).toEqual(expect.objectContaining({ more: 0 }));

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true });
});

/** One leg line of a scratch ledger, in `state`. */
const legLine = (state: string) =>
  `${JSON.stringify({ t: "2026-12-02T00:00:00Z", by: "paseo-1", kind: "leg", leg: "a", state, text: "x" })}\n`;

/** A followed folder with two missions and the folders that are no project, and each read of it that starts. */
async function counted() {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  for (const one of ["p", "old", "profiles/codex", "evidence/app", "_reporter"]) {
    mkdirSync(`${dir}/${one}`, { recursive: true });
  }
  writeFileSync(`${dir}/p/one.jsonl`, legLine("now"));
  writeFileSync(`${dir}/old/was.jsonl`, legLine("now"));

  const { server, tab } = await following(dir);
  await shows(tab, ["old/was now", "p/one now"]);
  const follow = server.resolve(ledgers.follow);
  const reads: string[] = [];
  const { all, one } = follow;
  follow.all = () => (reads.push("all"), all());
  follow.one = (project, slug) => (reads.push(`${project}/${slug}`), one(project, slug));

  return {
    dir,
    reads,
    /** One change: that it starts a read, and what the board then shows. */
    makes: async (change: () => void, want: string[]) => {
      reads.length = 0;
      change();
      await expect.poll(() => reads, { timeout: 3000 }).not.toEqual([]);
      await shows(tab, want);
    },
    close: async () => {
      await tab.close();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("old names go to the tab as names.json has them; a file that is bad, or gone, means none", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  mkdirSync(`${dir}/p`);
  for (const slug of ["now", "merged"]) writeFileSync(`${dir}/p/${slug}.jsonl`, legLine("now"));
  const { server, tab } = await following(dir);
  const all = tab.resolve(board.live.formerNames.where({}));
  const stop = all.watch(() => undefined);
  const seen = () =>
    all
      .get()
      .map(
        (one) =>
          `${one.project}/${one.slug} > ${one.to.project}/${one.to.slug}${one.own ? " own" : ""}`,
      )
      .sort();
  const put = (text: string) => writeFileSync(`${dir}/names.json`, text);
  const good = JSON.stringify({
    "p/before": { key: "p/now", show: true },
    "p/merged": { key: "p/now" },
  });

  try {
    await shows(tab, ["p/merged now", "p/now now"]);
    expect(seen()).toEqual([]);

    // written while the board runs; the merged mission has its own old ledger
    put(good);
    await expect
      .poll(seen, { timeout: 3000 })
      .toEqual(["p/before > p/now", "p/merged > p/now own"]);

    // the old ledger goes: its name only leads on
    rmSync(`${dir}/p/merged.jsonl`);
    await expect.poll(seen, { timeout: 3000 }).toEqual(["p/before > p/now", "p/merged > p/now"]);

    // no JSON; a chain, which the mission command refuses too: no names, and the missions stay
    for (const bad of ["{", JSON.stringify({ "p/a": { key: "p/b" }, "p/b": { key: "p/now" } })]) {
      put(bad);
      await expect.poll(seen, { timeout: 3000 }).toEqual([]);
      await shows(tab, ["p/now now"]);
      put(good);
      await expect.poll(seen, { timeout: 3000 }).toHaveLength(2);
    }

    rmSync(`${dir}/names.json`);
    await expect.poll(seen, { timeout: 3000 }).toEqual([]);
  } finally {
    stop();
    await tab.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file the board does not read starts no read: profiles, evidence, state files, locks", async () => {
  const { dir, reads, close } = await counted();

  try {
    // the files that change all the time, some by temp file and rename, some new folders deep in one
    for (let i = 0; i < 3; i++) {
      for (const name of [
        "profiles/codex/log.jsonl",
        "evidence/app/shot.txt",
        "evidence/note.md",
        "_reporter/state.jsonl",
        "p/one.jsonl.road.lock",
        "p/.one.lock",
        "account-logins.json",
        ".account-probes.json",
        "terminals.jsonl",
      ]) {
        writeFileSync(`${dir}/${name}`, String(i));
      }
      writeFileSync(`${dir}/.lead-mcp.json.1`, String(i));
      renameSync(`${dir}/.lead-mcp.json.1`, `${dir}/.lead-mcp.json`);
      mkdirSync(`${dir}/profiles/codex/s${i}/deep`, { recursive: true });
      await new Promise((done) => setTimeout(done, 200));
    }
    expect(reads).toEqual([]);
  } finally {
    await close();
  }
});

test("a ledger that changes, comes, is written by rename, is renamed or goes: a read each, and the board shows it", async () => {
  const { dir, makes, close } = await counted();

  try {
    await makes(
      () => appendFileSync(`${dir}/p/one.jsonl`, legLine("done")),
      ["old/was now", "p/one done"],
    );

    // a new mission; a ledger written by temp file and rename; one renamed; one removed
    await makes(
      () => writeFileSync(`${dir}/p/two.jsonl`, legLine("now")),
      ["old/was now", "p/one done", "p/two now"],
    );

    await makes(() => {
      writeFileSync(`${dir}/p/two.jsonl.tmp`, legLine("ask"));
      renameSync(`${dir}/p/two.jsonl.tmp`, `${dir}/p/two.jsonl`);
    }, ["old/was now", "p/one done", "p/two ask"]);
    await makes(
      () => renameSync(`${dir}/p/two.jsonl`, `${dir}/p/three.jsonl`),
      ["old/was now", "p/one done", "p/three ask"],
    );

    await makes(() => rmSync(`${dir}/p/three.jsonl`), ["old/was now", "p/one done"]);
  } finally {
    await close();
  }
});

test("a project that comes, is renamed, goes or is moved in: a read each, and its ledgers are followed", async () => {
  const { dir, makes, close } = await counted();

  try {
    // a new project: its folder first, its first ledger later, then a line in it
    await makes(() => mkdirSync(`${dir}/new`), ["old/was now", "p/one now"]);
    await makes(
      () => writeFileSync(`${dir}/new/first.jsonl`, legLine("now")),
      ["new/first now", "old/was now", "p/one now"],
    );
    await makes(
      () => appendFileSync(`${dir}/new/first.jsonl`, legLine("done")),
      ["new/first done", "old/was now", "p/one now"],
    );

    // a project renamed, a line in it under its new name, then a project removed
    await makes(
      () => renameSync(`${dir}/old`, `${dir}/fresh`),
      ["fresh/was now", "new/first done", "p/one now"],
    );
    await makes(
      () => appendFileSync(`${dir}/fresh/was.jsonl`, legLine("done")),
      ["fresh/was done", "new/first done", "p/one now"],
    );

    await makes(() => rmSync(`${dir}/new`, { recursive: true }), ["fresh/was done", "p/one now"]);

    // a project moved in whole, with its ledger, by one rename
    mkdirSync(`${dir}/evidence/in`);
    writeFileSync(`${dir}/evidence/in/kept.jsonl`, legLine("now"));
    await makes(
      () => renameSync(`${dir}/evidence/in`, `${dir}/in`),
      ["fresh/was done", "in/kept now", "p/one now"],
    );
  } finally {
    await close();
  }
});

test("a change of the ledger folder itself, which the watch gives no name: a read each, and none throws", async () => {
  const { dir, reads, makes, close } = await counted();

  try {
    const board = ["old/was now", "p/one now"];
    await makes(() => utimesSync(dir, new Date(), new Date()), board);
    expect(reads).toEqual(["all"]);

    await makes(() => chmodSync(dir, 0o755), board);
    expect(reads).toEqual(["all"]);

    // the watch still works after them
    await makes(
      () => appendFileSync(`${dir}/p/one.jsonl`, legLine("done")),
      ["old/was now", "p/one done"],
    );
  } finally {
    await close();
  }
});

test("how a mission runs, as its ledger says (new-new): a long run, the main checkout; nothing for one from before", async () => {
  const dir = mkdtempSync(`${tmpdir()}/runs-`);
  mkdirSync(`${dir}/p`);
  const step = (text: string, t = "2026-12-15T05:00:00Z") =>
    JSON.stringify({ t, by: "human", stream: "-", kind: "step", text });
  const leg = JSON.stringify({
    t: "2026-12-15T05:01:00Z",
    by: "paseo-1",
    kind: "leg",
    leg: "r1",
    state: "now",
    text: "round 1",
  });
  writeFileSync(
    `${dir}/p/long.jsonl`,
    [step("checkout: main"), step("run: long"), leg].join("\n") + "\n",
  );
  // a worktree made after main: it works there now
  writeFileSync(
    `${dir}/p/moved.jsonl`,
    [
      step("checkout: main"),
      step("worktree made: /w on m-moved; the next lead starts there", "2026-12-15T05:02:00Z"),
      leg,
    ].join("\n") + "\n",
  );
  writeFileSync(`${dir}/p/old.jsonl`, leg + "\n");
  writeFileSync(
    `${dir}/.account-waits.json`,
    JSON.stringify({ "p/long": Date.parse("2099-01-02T03:04:00Z") }),
  );
  const { server, tab } = await joined(dir);
  const got = await tab.run(board.api["board.read"], { input: {} });
  expect(
    got.projects.flatMap((p) => p.missions).find((m) => m.slug === "long")?.accountWait,
  ).toContain("2099-01-02 03:04 UTC");
  const by = Object.fromEntries(
    got.projects.flatMap((p) => p.missions).map((m) => [m.slug, [m.long, m.main]]),
  );
  expect(by).toEqual({
    long: [true, true],
    moved: [undefined, undefined],
    old: [undefined, undefined],
  });

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("the host a mission's lead runs on, as its ledger's last host step names it; none for one here or from before", async () => {
  const dir = mkdtempSync(`${tmpdir()}/hosts-`);
  mkdirSync(`${dir}/p`);
  const step = (text: string, t: string) =>
    JSON.stringify({ t, by: "mission", stream: "-", kind: "step", text });
  const leg = JSON.stringify({
    t: "2026-12-15T05:01:00Z",
    by: "paseo-1",
    kind: "leg",
    leg: "r1",
    state: "now",
    text: "round 1",
  });
  const there = step("host: far (ssh /w there; gen 2)", "2026-12-15T05:00:00Z");
  writeFileSync(`${dir}/p/far.jsonl`, [there, leg].join("\n") + "\n");
  // started here again after: the last step says here
  writeFileSync(
    `${dir}/p/back.jsonl`,
    [there, step("host: here", "2026-12-15T05:02:00Z"), leg].join("\n") + "\n",
  );
  writeFileSync(`${dir}/p/old.jsonl`, leg + "\n");
  // a label with a space: all of the name before its checkout
  const other = JSON.stringify({
    t: "2026-12-15T05:05:00Z",
    by: "paseo-1",
    stream: "r1",
    kind: "step",
    text: "host: here",
  });
  writeFileSync(
    `${dir}/p/mac.jsonl`,
    [
      step("host: Build Mac (main folder /w x there; gen 3)", "2026-12-15T05:00:00Z"),
      leg,
      other,
    ].join("\n") + "\n",
  );
  const { server, tab } = await joined(dir);
  const got = await tab.run(board.api["board.read"], { input: {} });
  const by = Object.fromEntries(
    got.projects.flatMap((p) => p.missions).map((m) => [m.slug, m.host]),
  );
  expect(by).toEqual({ far: "far", back: undefined, old: undefined, mac: "Build Mac" });

  // A fresh read after creation sees only the last host step on stream "-", even before board refresh.
  const detail = (slug: string) =>
    tab.run(board.api["mission.read"], { input: { project: "p", slug } });
  expect(await detail("mac")).toMatchObject({ kind: "found", host: "Build Mac" });
  expect(await detail("back")).not.toHaveProperty("host");
  expect(await detail("old")).not.toHaveProperty("host");

  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A line of a scratch ledger at a minute of 12-02. */
const at = (minute: number) => `2026-12-02T00:${String(minute).padStart(2, "0")}:00Z`;

const jsonl = (...lines: object[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join("");

const pinLine = (minute: number, pin: string, text: string, more: object = {}, by = "paseo-a") => ({
  t: at(minute),
  by,
  kind: "pin",
  pin,
  text,
  ...more,
});

/** A followed scratch folder with p/one, and the pins of a chat as a tab hears them. */
async function pinned(first: string) {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  mkdirSync(`${dir}/p`);
  const file = `${dir}/p/one.jsonl`;
  writeFileSync(file, first);
  const { server, tab } = await following(dir);
  const stops: (() => void)[] = [];
  const pinsIn = (slug: string) => {
    const row = tab.resolve(board.live.pins.of({ project: "p", slug }));
    stops.push(row.watch(() => undefined));
    return () => row.get()?.pins.map((one) => `${one.pin}: ${one.text}`) ?? [];
  };

  return {
    dir,
    file,
    tab,
    pinsIn,
    add: (...lines: object[]) => appendFileSync(file, jsonl(...lines)),
    /** Card files of the chat, beside its ledger. */
    card: (name: string, text: string) => {
      mkdirSync(`${dir}/p/one.pins`, { recursive: true });
      writeFileSync(`${dir}/p/one.pins/${name}`, text);
      return name;
    },
    written: () =>
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    close: async () => {
      for (const stop of stops) stop();
      await tab.close();
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("the pins of a chat come live, the newest first: two agents pin at once, one changes, one goes with its leg", async () => {
  const { pinsIn, add, card, tab, close } = await pinned(
    jsonl({ t: at(0), by: "paseo-a", kind: "leg", leg: "logo", state: "ask", text: "Which logo?" }),
  );

  try {
    const pins = pinsIn("one");
    expect(pins()).toEqual([]);
    // two agents in the same second: both stand
    card("logo-0123456789ab.md", "# Two logos");
    add(
      pinLine(1, "logo", "Which logo?", { ask: "logo", card: "logo-0123456789ab.md" }),
      pinLine(1, "down", "The server is down", {}, "paseo-b"),
    );
    await expect
      .poll(pins, { timeout: 3000 })
      .toEqual(["down: The server is down", "logo: Which logo?"]);
    expect(tab.resolve(board.live.pins.of({ project: "p", slug: "one" })).get()?.pins[1]).toEqual({
      pin: "logo",
      text: "Which logo?",
      card: "# Two logos",
      leg: "logo",
      by: "paseo-a",
      at: at(1),
    });

    // changed: its new line, and the newest now
    add(pinLine(2, "logo", "Round or square?"));
    await expect
      .poll(pins, { timeout: 3000 })
      .toEqual(["logo: Round or square?", "down: The server is down"]);
    // its leg leaves the state ask: no line says so, the pin goes
    add({ t: at(3), by: "paseo-a", kind: "leg", leg: "logo", state: "done", text: "round" });
    await expect.poll(pins, { timeout: 3000 }).toEqual(["down: The server is down"]);
    add({ t: at(4), by: "paseo-b", kind: "unpin", pin: "down", who: "agent" });
    await expect.poll(pins, { timeout: 3000 }).toEqual([]);
  } finally {
    await close();
  }
});

test("the Project chat has pins too, from the reporter's ledger, which is still no mission", async () => {
  const { dir, tab, pinsIn, close } = await pinned(legLine("now"));

  try {
    await shows(tab, ["p/one now"]);
    const pins = pinsIn("reporter");
    writeFileSync(`${dir}/p/reporter.jsonl`, jsonl(pinLine(1, "plan", "Pick the next mission")));
    await expect.poll(pins, { timeout: 3000 }).toEqual(["plan: Pick the next mission"]);
    await shows(tab, ["p/one now"]);

    const off = await tab.run(board.pins["pin.off"], {
      input: { project: "p", slug: "reporter", pin: "plan", at: at(1) },
    });
    expect(off).toEqual({ kind: "off" });
    await expect.poll(pins, { timeout: 3000 }).toEqual([]);

    writeFileSync(`${dir}/p/reporter.jsonl`, jsonl(pinLine(2, "plan", "Pick again")));
    await expect.poll(pins, { timeout: 3000 }).toEqual(["plan: Pick again"]);
    rmSync(`${dir}/p/reporter.jsonl`);
    await expect.poll(pins, { timeout: 3000 }).toEqual([]);
  } finally {
    await close();
  }
});

test("the human takes a pin off: one line, as mission unpin writes it; one that changed meanwhile stays", async () => {
  const { dir, add, written, tab, pinsIn, close } = await pinned(
    jsonl(pinLine(1, "logo", "Which logo?")),
  );
  const off = (input: object) =>
    tab.run(board.pins["pin.off"], {
      input: { project: "p", slug: "one", pin: "logo", at: at(1), ...input },
    });

  try {
    const pins = pinsIn("one");
    await expect.poll(pins, { timeout: 3000 }).toEqual(["logo: Which logo?"]);
    // the agent changes it while the human takes the old one off: the new line stays, and nothing is written
    add(pinLine(2, "logo", "Round or square?"));
    expect(await off({})).toEqual({ kind: "changed" });
    expect(written()).toHaveLength(2);
    await expect.poll(pins, { timeout: 3000 }).toEqual(["logo: Round or square?"]);

    expect(await off({ at: at(2) })).toEqual({ kind: "off" });
    expect(written().at(-1)).toEqual({
      t: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
      by: "human",
      kind: "unpin",
      pin: "logo",
      who: "human",
    });
    await expect.poll(pins, { timeout: 3000 }).toEqual([]);

    // off already (an agent was first), or no such pin, or no such chat: nothing more is written
    expect(await off({ at: at(2) })).toEqual({ kind: "off" });
    expect(await off({ pin: "other" })).toEqual({ kind: "off" });
    expect(await off({ slug: "gone" })).toEqual({ kind: "off" });
    expect(written()).toHaveLength(3);
    expect(() => readFileSync(`${dir}/p/gone.jsonl`)).toThrow();
    // a name cannot leave the folder of the ledgers
    await expect(off({ project: "../p" })).rejects.toThrow();
  } finally {
    await close();
  }
});

test("while another command holds the ledger, a pin is not taken off, and says why", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  mkdirSync(`${dir}/p`);
  const first = jsonl(pinLine(1, "logo", "Which logo?"));
  writeFileSync(`${dir}/p/one.jsonl`, first);
  const held = resource({
    label: "test.heldDisk",
    depends: { disk },
    factory: ({ disk }) => ({ ...disk, flock: async () => "busy" as const }),
  });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      ledgers({ dir, host: hostOf({ backend: held }) }),
    ],
  }).ready;

  try {
    const off = await scope.run(ledgers.unpin, {
      input: { project: "p", slug: "one", pin: "logo", at: at(1) },
    });
    expect(off).toEqual({ kind: "refused", why: "the ledger is busy. Try again." });
    expect(readFileSync(`${dir}/p/one.jsonl`, "utf8")).toBe(first);
  } finally {
    await scope.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a card is read only from its file beside the ledger; one that is gone, too big or elsewhere is said to be gone", async () => {
  const { dir, add, card, tab, pinsIn, close } = await pinned(legLine("now"));

  try {
    writeFileSync(`${dir}/p/two.jsonl`, legLine("now"));
    const pins = pinsIn("one");
    add(
      pinLine(1, "fine", "one", { card: card("fine-0123456789ab.md", "# Card") }),
      pinLine(2, "gone", "two", { card: "gone-0123456789ab.md" }),
      pinLine(3, "out", "three", { card: "../two.jsonl" }),
      pinLine(4, "big", "four", { card: card("big-0123456789ab.md", "x".repeat(32 * 1024 + 1)) }),
      pinLine(5, "none", "five"),
    );
    await expect.poll(pins, { timeout: 3000 }).toHaveLength(5);

    const got = tab.resolve(board.live.pins.of({ project: "p", slug: "one" })).get();
    expect(got?.pins.map((one) => [one.pin, one.card, one.gone])).toEqual([
      ["none", "", undefined],
      ["big", "", true],
      ["out", "", true],
      ["gone", "", true],
      ["fine", "# Card", undefined],
    ]);
  } finally {
    await close();
  }
});

test("a pin is not what the row of its mission says, and a cut line in the ledger loses no pin", async () => {
  const { file, tab, pinsIn, close } = await pinned(
    jsonl(
      { t: at(0), by: "paseo-a", kind: "leg", leg: "a", state: "now", text: "Make the menu" },
      pinLine(1, "ask-a", "Left or right?", { ask: "a" }),
    ),
  );

  try {
    appendFileSync(file, `{"t":"2026-12\n${jsonl(pinLine(2, "down", "The server is down"))}`);
    const pins = pinsIn("one");
    await expect
      .poll(pins, { timeout: 3000 })
      .toEqual(["down: The server is down", "ask-a: Left or right?"]);
    expect((await shows(tab, ["p/one now"]))[0]?.focus.text).toBe("Make the menu");
  } finally {
    await close();
  }
});

test("an older answer cannot close a replacement question under the road lock", async () => {
  const { append, later, answer, read, tab, close } = await questionLedger();
  try {
    append(later);
    const before = read();
    expect(await answer()).toEqual({
      kind: "refused",
      why: "The question changed. Check it before trying again.",
    });
    expect(read()).toBe(before);

    const { asks } = await tab.run(board.api["board.read"], { input: {} });
    expect(asks.map((one) => one.text)).toEqual(["Publish now?"]);
  } finally {
    await close();
  }
});

test("retry after a lost reply leaves one note even when the leg has moved on", async () => {
  const { answer, read, close, tab } = await questionLedger();
  try {
    expect(await answer()).toEqual({ kind: "noted" });
    const saved = read();
    expect((await tab.run(board.api["board.read"], { input: {} })).asks).toEqual([]);

    expect(await answer()).toEqual({ kind: "noted" });
    expect(read()).toBe(saved);
    expect(read().split("human: left")).toHaveLength(2);
  } finally {
    await close();
  }
});

test("the same words on a new question are a new note, a retry of the old one is not", async () => {
  const { append, later, answer, ask, read, close } = await questionLedger();
  try {
    append({ kind: "note", leg: "a", by: "human", text: "human: left", t: ask.since });
    append(later);
    const before = read();
    expect(await answer()).toEqual({ kind: "noted" });
    expect(read()).toBe(before);

    expect(await answer({ ...ask, since: later.t })).toEqual({ kind: "noted" });
    expect(read().split("human: left")).toHaveLength(3);
  } finally {
    await close();
  }
});

test("only an exact human note on this leg counts, and old tabs still append", async () => {
  const { append, answer, ask, read, tab, close } = await questionLedger();
  try {
    const note = { kind: "note", leg: "a", by: "human", text: "human: left", t: ask.since };
    append({ ...note, by: "lead" });
    append({ ...note, leg: "b" });
    append({ ...note, text: "human: left please" });
    const before = read();
    expect(await answer()).toEqual({ kind: "noted" });
    expect(read().slice(before.length)).toContain("human: left");

    const { since: _since, answered: _answered, ...old } = ask;
    const saved = read();
    expect(await tab.run(board.api["ask.answer"], { input: old })).toEqual({ kind: "noted" });
    expect(read().slice(saved.length)).toContain("human: left");
  } finally {
    await close();
  }
});

test("a lead question without a doer stays ask and gets an answer time", async () => {
  const { append, later, ask, read, close, answer, tab } = await questionLedger();
  try {
    append({
      kind: "leg",
      leg: "a",
      by: "paseo-a",
      state: "ask",
      review: "ask",
      t: later.t,
      text: "Publish now?",
    });
    const send = () => answer({ ...ask, since: later.t });
    expect(await send()).toEqual({ kind: "noted" });
    const saved = read();

    const { asks } = await tab.run(board.api["board.read"], { input: {} });
    expect(asks).toMatchObject([{ leg: "a", answered: expect.any(String) }]);
    expect(await send()).toEqual({ kind: "noted" });
    expect(read()).toBe(saved);
  } finally {
    await close();
  }
});

test("a different answer under the lock refuses the stale draft but accepts a fresh one", async () => {
  const { append, ask, answer, read, close } = await questionLedger();
  try {
    const t = "2026-12-24T10:04:00Z";
    append({ kind: "note", by: "human", leg: "a", text: "human: right", t });
    const saved = read();
    expect(await answer()).toEqual({
      kind: "refused",
      why: "Another answer came first. Check it before trying again.",
    });
    expect(read()).toBe(saved);

    expect(await answer({ ...ask, answered: t, text: "bottom" })).toEqual({ kind: "noted" });
    expect(read().slice(saved.length)).toContain("human: bottom");
  } finally {
    await close();
  }
});

test("question.stands reads the ledger fresh under the lock: ask and pin keys", async () => {
  const { append, tab, close } = await questionLedger();
  const stands = (input: { ask?: string; pin?: string }) =>
    tab.run(board.api["question.stands"], { input });
  const ask = "p/one a 2026-12-24T10:02:00Z";
  try {
    expect(await stands({ ask })).toEqual({ kind: "stands" });
    // answered, but the same asking still stands
    append({ t: "2026-12-24T10:02:30Z", by: "human", kind: "note", leg: "a", text: "human: left" });
    expect(await stands({ ask })).toEqual({ kind: "stands" });
    // replaced: a newer ask on the same leg
    append({
      t: "2026-12-24T10:03:00Z",
      by: "paseo-a",
      kind: "leg",
      leg: "a",
      state: "ask",
      review: "ask",
      text: "Publish now?",
    });
    expect(await stands({ ask })).toEqual({ kind: "changed", newer: true });
    const newer = "p/one a 2026-12-24T10:03:00Z";
    expect(await stands({ ask: newer })).toEqual({ kind: "stands" });
    // closed: the leg went on
    append({
      t: "2026-12-24T10:04:00Z",
      by: "paseo-a",
      kind: "leg",
      leg: "a",
      state: "now",
      review: "building",
      text: "building",
    });
    expect(await stands({ ask: newer })).toEqual({ kind: "changed", newer: false });
    // unknown mission and a key that does not read
    expect(await stands({ ask: "p/nope a 2026-12-24T10:02:00Z" })).toEqual({
      kind: "changed",
      newer: false,
    });
    expect(await stands({ ask: "not a key" })).toEqual({ kind: "changed", newer: false });
    expect(await stands({ pin: "not json" })).toEqual({ kind: "changed", newer: false });

    // pins: there, rewritten (new at), then off
    append(pinLine(1, "plan", "Pick the plan"));
    const pinKey = (minute: number) => JSON.stringify(["p", "one", "lead", "plan", at(minute)]);
    expect(await stands({ pin: pinKey(1) })).toEqual({ kind: "stands" });
    append(pinLine(2, "plan", "Pick another plan"));
    expect(await stands({ pin: pinKey(1) })).toEqual({ kind: "changed", newer: false });
    expect(await stands({ pin: pinKey(2) })).toEqual({ kind: "stands" });
    append({ t: at(3), by: "human", kind: "unpin", pin: "plan", who: "human" });
    expect(await stands({ pin: pinKey(2) })).toEqual({ kind: "changed", newer: false });
    expect(await stands({ pin: JSON.stringify(["p", "nope", "lead", "plan", at(1)]) })).toEqual({
      kind: "changed",
      newer: false,
    });
  } finally {
    await close();
  }
});


test("question.stands reads a reporter pin, refuses traversal before touching files, and reads ask and pin in their own ledgers", async () => {
  const { tab, close, dir } = await questionLedger();
  const stands = (input: { ask?: string; pin?: string }) =>
    tab.run(board.api["question.stands"], { input });
  try {
    writeFileSync(`${dir}/p/reporter.jsonl`, jsonl(pinLine(1, "plan", "Pick the plan")));
    const key = (minute: number) => JSON.stringify(["p", "reporter", "lead", "plan", at(minute)]);
    expect(await stands({ pin: key(1) })).toEqual({ kind: "stands" });
    appendFileSync(`${dir}/p/reporter.jsonl`, jsonl(pinLine(2, "plan", "Pick another plan")));
    expect(await stands({ pin: key(1) })).toEqual({ kind: "changed", newer: false });
    expect(await stands({ pin: key(2) })).toEqual({ kind: "stands" });

    const before = existsSync(`${dir}/../x.jsonl.road.lock`);
    expect(await stands({ ask: "../x a 2026-12-24T10:02:00Z" })).toEqual({
      kind: "changed",
      newer: false,
    });
    expect(await stands({ pin: JSON.stringify(["..", "x", "lead", "plan", at(1)]) })).toEqual({
      kind: "changed",
      newer: false,
    });
    expect(await stands({ ask: "p/a/one a 2026-12-24T10:02:00Z" })).toEqual({
      kind: "changed",
      newer: false,
    });
    expect(existsSync(`${dir}/../x.jsonl.road.lock`)).toBe(before);
  } finally {
    await close();
  }
});
