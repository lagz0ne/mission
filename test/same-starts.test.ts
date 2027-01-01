// A lead, a reviewer, a Claude doer and a config doer start with the same run calls as before the profiles of the login
// layer (mission/new-feature, leg profiles). This file uses nothing those profiles added, so it runs on a tree without them
// too, and the values pinned here are what such a tree gives. SAME_STARTS=<file> writes the calls whole, prompts and all.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { disk } from "../server/disk.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { fakePort, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

async function runs() {
  const dir = mkdtempSync(join(tmpdir(), "same-"));
  roots.push(dir);
  const proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), file = join(dir, "config.json"), state = join(dir, "home.json");
  for (const d of [join(proj, "docs", "handoff"), join(ledgers, "proj"), join(dir, "ph", "agents")]) mkdirSync(d, { recursive: true });
  for (const s of ["one", "two"]) writeFileSync(join(proj, "docs", "handoff", s + ".md"), "# Handoff: " + s + "\n");
  for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start"], ["clone", "-q", "--bare", ".", "../origin.git"], ["remote", "add", "origin", "../origin.git"], ["fetch", "-q", "origin"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: proj }).exitCode).toBe(0);
  writeFileSync(file, JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), worktrees: { proj: true }, lead: "codex/lead-model", doer: "codex/doer-model", thinking: "high", rotation: { accounts: ["codex", "codex-b"], fallback: ["claude"] }, reviewer: { model: "codex/rev" } }));
  writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
  const now = Date.parse("2026-12-31T10:00:00Z");
  const port = (): PaseoPort => ({
    ...fakePort(state, now), providers: async () => ["claude", "codex", "codex-b"], providerBases: async () => ({ "codex-b": "codex" }),
    moveModels: async () => ["codex-auto-review", "doer-model", "lead-model", "rev", "claude-opus-5-6"].map((id) => ({ id, names: [], efforts: [] })),
    providerModes: async (ids) => Object.fromEntries(ids.map((id) => [id, ["auto", "auto-review", "plan"]])), usage: async () => [], startsOnce: async () => true,
  });
  for (const argv of [["start", "proj/one"], ["doer", "start", "proj/one", "brief", "--reviewer"], ["doer", "start", "proj/two", "brief", "--model", "claude/claude-opus-5-6"], ["doer", "start", "proj/one", "brief"]]) {
    let said = "";
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, controllerVersion: () => 1, out: () => {}, say: () => {}, err: (x) => { said += x; } }) });
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: port(), close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: file });
    const it = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: file }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), it] }).ready;
    const code = await live.run(it.main, { input: { argv, agentId: "", taskActor: "", cwd: proj, tty: true, tool: false } });
    await live.close();
    expect([argv, code, code === 0 ? "" : said]).toEqual([argv, 0, ""]);
  }
  // what differs from one run to the next: the folder and the random ids
  const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v).replaceAll(dir, "$DIR").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "$ID"));
  return loadState(state).calls.filter((c) => c.op === "run").map((c) => plain(c) as Record<string, any>);
}

test("lead, reviewer, Claude doer and config doer starts give the run calls they gave before", async () => {
  const got = await runs();
  if (process.env.SAME_STARTS) writeFileSync(process.env.SAME_STARTS, JSON.stringify(got, null, 1) + "\n");
  expect(got.map((r) => ({ provider: r.provider, mode: r.mode, thinking: r.thinking, title: r.title, labels: r.labels, mission: r.birth?.metadata.mission }))).toMatchSnapshot();
});
