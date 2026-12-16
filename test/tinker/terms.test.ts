// Who owns a terminal (src/mission/terms.ts): the record beside the ledgers, and mission term writing it.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../cmds/host.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import { endTerminal, ownTerminal, readOwners } from "../../src/mission/terms.ts";
import type { Host, PaseoPort } from "../../src/mission/types.ts";
import { fakePort } from "../fake-paseo.ts";
import { NOW, ROOT, STATE, worldConfig } from "../world.ts";

const LEAD = "bbbbbbbb-2222-4222-8222-222222222222";
const cfg = { ...worldConfig(), cacheDir: `${ROOT}/cache`, ledgerDir: `${ROOT}/terms-ledgers` };
const FILE = `${cfg.ledgerDir}/terminals.jsonl`;

async function scope(p: PaseoPort = fakePort(STATE, NOW), agentId = "") {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: p, close: async () => {} }) }) });
  const app = mission({ cfg, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  return { live, app, said, agentId };
}

test("the owners: the last own of a terminal holds, an end takes it away, a broken line is passed over", async () => {
  rmSync(cfg.ledgerDir, { recursive: true, force: true });
  const { live } = await scope();
  expect([...(await live.run(readOwners, {})).keys()]).toEqual([]);
  await live.run(ownTerminal, { input: { id: "t1", owner: "alpha/one", name: "apt" } });
  await live.run(ownTerminal, { input: { id: "t2", owner: "alpha", name: "shell" } });
  await live.run(ownTerminal, { input: { id: "t1", owner: "beta/two", name: "apt" } });
  writeFileSync(FILE, readFileSync(FILE, "utf8") + '{"kind":"own","id":"t9"\n');
  await live.run(endTerminal, { input: { id: "t2" } });
  const owners = await live.run(readOwners, {});
  expect([...owners.values()]).toEqual([{ id: "t1", owner: "beta/two", name: "apt", by: "human", t: "2026-12-01T04:00:00Z" }]);
  // the file is the ledger's kind of line, at the root of the ledgers (no project folder reads it)
  expect(readFileSync(FILE, "utf8").split("\n")[0]).toBe('{"t":"2026-12-01T04:00:00Z","by":"human","kind":"own","id":"t1","owner":"alpha/one","name":"apt"}');
  await live.close();
});

test("an owner is a mission or a project, and a terminal has an id", async () => {
  const { live } = await scope();
  for (const [id, owner, err] of [
    ["t1", "", 'owner: a mission <project>/<slug> or a project <project>, not ""'],
    ["t1", "a/b/c", 'owner: a mission <project>/<slug> or a project <project>, not "a/b/c"'],
    ["t1", "../x", 'owner: a mission <project>/<slug> or a project <project>, not "../x"'],
    ["", "alpha", "give the terminal's id"],
  ] as const) {
    const own = async () => live.run(ownTerminal, { input: { id, owner, name: "" } });
    await expect(own()).rejects.toThrow(err);
  }
  await live.close();
});

test("mission term gives its terminal to the caller's mission while it runs, and ends the record after", async () => {
  rmSync(cfg.ledgerDir, { recursive: true, force: true });
  const rec = join(ROOT, "home", ".paseo", "agents", "terms", LEAD + ".json");
  mkdirSync(dirname(rec), { recursive: true });
  writeFileSync(rec, JSON.stringify({ id: LEAD, labels: { project: "alpha", mission: "term-x", role: "lead" } }));
  const seen: string[] = [];
  const base = fakePort(STATE, NOW);
  const p: PaseoPort = {
    ...base,
    agents: async () => [{ id: LEAD, title: "lead", status: "running", labels: {}, metadata: {}, workspaceId: "w1", cwd: ROOT, createdAt: "2026-12-01T00:00:00Z", background: false }],
    setAgentMetadata: async () => {},
    openTerminal: async () => "t7",
    followTerminal: async (_id, chunk) => {
      // while the human types, the terminal has its owner
      seen.push(readFileSync(FILE, "utf8"));
      chunk("\r\n[mission-term-x exit 0]\r\n");
      return "";
    },
    killTerminal: async () => {},
  };
  const { live, app } = await scope(p);
  const code = await live.run(app.main, { input: { argv: ["term", "--", "true"], agentId: LEAD, taskActor: "", cwd: ROOT } });
  // the made-up screen has no mark of this run, so term says the terminal ended first: the record ends all the same
  expect(code).toBe(1);
  expect(seen[0]).toContain('"kind":"own","id":"t7","owner":"alpha/term-x","name":"For you: true"');
  expect([...(await live.run(readOwners, {})).keys()]).toEqual([]);
  expect(readFileSync(FILE, "utf8").trim().split("\n").map((l) => JSON.parse(l).kind)).toEqual(["own", "end"]);
  await live.close();
  rmSync(rec, { force: true });
});
