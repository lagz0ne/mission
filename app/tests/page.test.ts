import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { boardApi } from "@/board/contract";
import { missionPage } from "@/board/page.server";

import { noFirst } from "./browser/first-doer";

// A mission's page and worktree, read as `mission` reads them: a config file, the ledgers, a project's folder and a
// worktree, all in a folder of the test's own.

/** A mission's ledger: its lines, as JSON. */
const ledger = (root: string, key: string, steps: readonly string[]) => {
  mkdirSync(`${root}/ledgers/${key.split("/")[0]}`, { recursive: true });
  const lines = steps.map((text) =>
    JSON.stringify({ t: "2026-12-12T10:00:00Z", by: "human", stream: "-", kind: "step", text }),
  );
  writeFileSync(`${root}/ledgers/${key}.jsonl`, `${lines.join("\n")}\n`);
};

/** A server with the page on `root`, and a tab joined to it by the memory transport. */
async function joined(root: string, env: Record<string, string>) {
  const page = missionPage({
    env,
    ledgers: `${root}/ledgers`,
    host: hostOf({ backend: disk }),
  });
  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      page,
      board.api({
        implement: {
          // the board's other calls: not asked here
          "board.read": operation({
            label: "test.page.board",
            input: boardApi["board.read"].input,
            run: () => ({ projects: [], asks: [] }),
          }),
          "mission.read": operation({
            label: "test.page.detail",
            input: boardApi["mission.read"].input,
            run: () => ({ kind: "missing" }) as const,
          }),
          "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
            label: "test.page.answer",
            input: boardApi["ask.answer"].input,
            run: () => ({ kind: "noted" }) as const,
          }),
          "mission.run": operation({
            label: "test.page.run",
            input: boardApi["mission.run"].input,
            run: () => ({ kind: "failed", why: "not here" }) as const,
          }),
          ...noFirst,
          "doer.run": operation({
            label: "test.page.doer",
            input: boardApi["doer.run"].input,
            run: () => ({ kind: "failed", why: "not here" }) as const,
          }),
          "mission.page": page.read,
          "projects.read": page.projects,
          "project.add": page.add,
        },
      }),
      memory.server({ services: [board.api] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [memory.client({ peer: server }), board.api({ remote: memory.client })],
  }).ready;
  const read = (project: string, slug: string) =>
    tab.run(board.api["mission.page"], { input: { project, slug } });
  return { server, tab, read };
}

test("a config lock that cannot be created reports a write failure", async () => {
  const root = mkdtempSync(`${tmpdir()}/page-`);
  // The config fits in a filename, its .lock sibling exceeds the filesystem limit.
  const file = `${root}/${"a".repeat(254)}`;
  writeFileSync(file, "{}");
  const { tab, server } = await joined(root, { MISSION_CONFIG: file, HOME: root });
  try {
    const result = await tab.run(board.api["project.add"], { input: { name: "toy", dir: root } });
    expect(result).toEqual({ kind: "failed", why: `Could not write ${file}` });
    expect(readFileSync(file, "utf8")).toBe("{}");
  } finally {
    await tab.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a config whose parent is a regular file still reports the failed write", async () => {
  const root = mkdtempSync(`${tmpdir()}/page-`);
  const file = `${root}/blocked/config.json`;
  writeFileSync(`${root}/blocked`, "keep");
  const { tab, server } = await joined(root, { MISSION_CONFIG: file, HOME: root });
  try {
    const result = await tab.run(board.api["project.add"], { input: { name: "toy", dir: root } });
    expect(result).toEqual({ kind: "failed", why: `Could not write ${file}` });
    expect(readFileSync(`${root}/blocked`, "utf8")).toBe("keep");
  } finally {
    await tab.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a mission's page is read where it works, with its worktree as the ledger names it", async () => {
  const root = mkdtempSync(`${tmpdir()}/page-`);
  const home = `${root}/home`;
  const gamma = `${home}/proj/gamma`;
  mkdirSync(`${gamma}/docs/missions`, { recursive: true });
  mkdirSync(`${root}/alpha/docs/missions`, { recursive: true });
  mkdirSync(`${gamma}.worktrees/m-in/docs/missions`, { recursive: true });
  mkdirSync(`${gamma}.worktrees/m-made`, { recursive: true });
  writeFileSync(`${root}/alpha/docs/missions/one.md`, "# One\n");
  writeFileSync(`${gamma}/docs/missions/in.md`, "# In, the main folder's copy\n");
  writeFileSync(
    `${gamma.replace("/gamma", "/gamma.worktrees/m-in")}/docs/missions/in.md`,
    "# In\n",
  );
  writeFileSync(`${gamma}/docs/missions/made.md`, "# Made\n");
  writeFileSync(`${gamma}/docs/missions/big.md`, "x".repeat(70_000));
  mkdirSync(`${home}/.config/mission`, { recursive: true });
  writeFileSync(
    `${home}/.config/mission/config.json`,
    JSON.stringify({
      projects: { alpha: `${root}/alpha`, gamma: "~/proj/gamma", delta: "~/proj/delta" },
      worktrees: { gamma: { setup: "" }, delta: false },
    }),
  );
  ledger(root, "gamma/in", [
    "worktree: /elsewhere on m-old",
    "worktree gone: /elsewhere",
    `worktree: ${gamma}.worktrees/m-in on m-in`,
  ]);
  ledger(root, "gamma/made", [
    `worktree made: ${gamma}.worktrees/m-made on m-made; the next lead starts there`,
    'not json "worktree',
    JSON.stringify({ stream: "s1", kind: "log", text: "worktree: a log line, not a step" }),
  ]);
  ledger(root, "gamma/gone", [`worktree: ${gamma}.worktrees/m-in on m-in`, "worktree gone: x"]);
  ledger(root, "gamma/vanished", [`worktree: ${root}/no-such on m-vanished`]);
  ledger(root, "gamma/plain", ["the road starts"]);
  const { server, tab, read } = await joined(root, { HOME: home });

  // a project with no worktrees: its folder's page; one the config does not name: no page
  expect(await read("alpha", "one")).toEqual({
    page: "# One\n",
    path: "docs/missions/one.md",
    worktree: "off",
    branch: "",
  });
  expect(await read("nowhere", "one")).toEqual({
    page: "",
    path: "docs/missions/one.md",
    worktree: "off",
    branch: "",
  });
  // worktrees off for delta: no row
  expect((await read("delta", "x")).worktree).toBe("off");

  // works in its worktree: the page there (MT3), the main folder's copy is not read
  expect(await read("gamma", "in")).toEqual({
    page: "# In\n",
    path: "docs/missions/in.md",
    worktree: "in",
    branch: "m-in",
  });
  // one made for the next lead: the page is still the main folder's
  expect(await read("gamma", "made")).toMatchObject({
    page: "# Made\n",
    worktree: "made",
    branch: "m-made",
  });
  // gone after it was there, its folder gone, no step at all, no ledger: none
  expect(await read("gamma", "gone")).toMatchObject({ worktree: "none", branch: "" });
  expect(await read("gamma", "vanished")).toMatchObject({ worktree: "none", branch: "" });
  expect(await read("gamma", "plain")).toMatchObject({ worktree: "none", page: "" });
  expect(await read("gamma", "big")).toMatchObject({ worktree: "none" });
  expect((await read("gamma", "big")).page).toHaveLength(60_000);
  // the reporter has no worktree
  expect((await read("gamma", "reporter")).worktree).toBe("off");

  await tab.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

test("the config is read as `mission` reads it: MISSION_CONFIG, a list of worktrees, and a bad file as none", async () => {
  const root = mkdtempSync(`${tmpdir()}/page-`);
  writeFileSync(
    `${root}/list.json`,
    JSON.stringify({ projects: { gamma: root }, worktrees: ["gamma", ""] }),
  );
  writeFileSync(`${root}/bad.json`, "{ not json");
  writeFileSync(`${root}/odd.json`, JSON.stringify({ projects: "gamma", worktrees: 3 }));
  mkdirSync(`${root}/xdg/mission`, { recursive: true });
  writeFileSync(
    `${root}/xdg/mission/config.json`,
    JSON.stringify({ projects: { gamma: root }, worktrees: ["gamma"] }),
  );

  const list = await joined(root, { MISSION_CONFIG: `${root}/list.json` });
  expect((await list.read("gamma", "x")).worktree).toBe("none");
  await list.tab.close();
  await list.server.close();

  const xdg = await joined(root, { XDG_CONFIG_HOME: `${root}/xdg`, HOME: "/nowhere" });
  expect((await xdg.read("gamma", "x")).worktree).toBe("none");
  await xdg.tab.close();
  await xdg.server.close();

  for (const name of ["bad", "odd", "missing"]) {
    const one = await joined(root, { MISSION_CONFIG: `${root}/${name}.json` });
    expect(await one.read("gamma", "x")).toEqual({
      page: "",
      path: "docs/missions/x.md",
      worktree: "off",
      branch: "",
    });
    await one.tab.close();
    await one.server.close();
  }

  rmSync(root, { recursive: true, force: true });
});

test("the config's projects, and a new one put in it: the rest of the file kept; a name it has, no folder, a bad file: why", async () => {
  const root = mkdtempSync(`${tmpdir()}/page-`);
  const home = `${root}/home`;
  mkdirSync(`${home}/dev/alpha`, { recursive: true });
  mkdirSync(`${home}/dev/beta`, { recursive: true });
  mkdirSync(`${root}/elsewhere/gamma`, { recursive: true });
  const config = `${root}/config.json`;
  writeFileSync(
    config,
    JSON.stringify({
      projects: { beta: "~/dev/beta", gamma: `${root}/elsewhere/gamma` },
      worktrees: { beta: { setup: "bun install" } },
      telemetry: { on: false },
    }),
  );
  const one = await joined(root, { MISSION_CONFIG: config, HOME: home });
  const list = () => one.tab.run(board.api["projects.read"], { input: {} });
  const add = (name: string, dir: string) =>
    one.tab.run(board.api["project.add"], { input: { name, dir } });

  // by name, "~" as the home folder; a new one goes where most of them are (the first of a tie)
  expect(await list()).toEqual({
    projects: [
      { name: "beta", dir: `${home}/dev/beta` },
      { name: "gamma", dir: `${root}/elsewhere/gamma` },
    ],
    parent: `${home}/dev`,
  });

  // a new one: only the projects change, "~" kept as it was written
  expect(await add("alpha", `${home}/dev/alpha`)).toEqual({
    kind: "added",
    name: "alpha",
    dir: `${home}/dev/alpha`,
  });
  expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
    projects: { beta: "~/dev/beta", gamma: `${root}/elsewhere/gamma`, alpha: `${home}/dev/alpha` },
    worktrees: { beta: { setup: "bun install" } },
    telemetry: { on: false },
  });
  expect((await list()).parent).toBe(`${home}/dev`);

  // a name it has, a folder that is not there, a path that is not whole: nothing written
  const before = readFileSync(config, "utf8");
  expect(await add("beta", `${home}/dev/alpha`)).toEqual({
    kind: "failed",
    why: "beta is a project already",
  });
  expect(await add("delta", `${home}/dev/delta`)).toEqual({
    kind: "failed",
    why: `${home}/dev/delta is no folder on this machine`,
  });
  expect(await add("delta", "dev/alpha")).toEqual({
    kind: "failed",
    why: "dev/alpha is no folder on this machine",
  });
  expect(readFileSync(config, "utf8")).toBe(before);
  await one.tab.close();
  await one.server.close();

  // a file that is no JSON object is left as it is; none at all: the first project makes it, and none goes in home
  writeFileSync(`${root}/bad.json`, "{ not json");
  const bad = await joined(root, { MISSION_CONFIG: `${root}/bad.json`, HOME: home });
  expect(
    await bad.tab.run(board.api["project.add"], {
      input: { name: "alpha", dir: `${home}/dev/alpha` },
    }),
  ).toEqual({
    kind: "failed",
    why: `${root}/bad.json is no JSON object; it is left as it is`,
  });
  expect(readFileSync(`${root}/bad.json`, "utf8")).toBe("{ not json");
  await bad.tab.close();
  await bad.server.close();

  const enabled = await joined(root, { MISSION_CONFIG: config, HOME: home, APP_LEAST_BUSY: "1" });
  expect(await enabled.tab.run(board.api["projects.read"], { input: {} })).toHaveProperty(
    "least",
    true,
  );
  await enabled.tab.close();
  await enabled.server.close();

  const far = await joined(root, { MISSION_CONFIG: config, HOME: home, APP_FAR_DOER: "1" });
  const flags = await far.tab.run(board.api["projects.read"], { input: {} });
  expect(flags.farDoer).toBe(true);
  expect(flags.least).toBeUndefined();
  await far.tab.close();
  await far.server.close();

  const none = await joined(root, { MISSION_CONFIG: `${root}/none.json`, HOME: home });
  expect(await none.tab.run(board.api["projects.read"], { input: {} })).toEqual({
    projects: [],
    parent: home,
  });
  expect(
    await none.tab.run(board.api["project.add"], {
      input: { name: "alpha", dir: `${home}/dev/alpha` },
    }),
  ).toEqual({
    kind: "added",
    name: "alpha",
    dir: `${home}/dev/alpha`,
  });
  expect(JSON.parse(readFileSync(`${root}/none.json`, "utf8"))).toEqual({
    projects: { alpha: `${home}/dev/alpha` },
  });
  await none.tab.close();
  await none.server.close();

  rmSync(root, { recursive: true, force: true });
});
