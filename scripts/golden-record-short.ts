#!/usr/bin/env bun
// golden-record-short: the short form (the human, 12-25) of each road that the golden cases print, in test/golden-new/short-road.json: what the
// bash CLI printed, with the other changes the human said yes to, and what this code prints for it. Both cores must print the same. Read
// the file by hand before a commit.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { sessionStartHook } from "../server/core/hooks.ts";
import { allCases } from "../test/all-cases.ts";
import type { Step } from "../test/cases.ts";
import { fakePort, loadState } from "../test/fake-paseo.ts";
import { delta, isShort, lifecycleFix, listed, noAge, questioned, refusedClaim, ROAD_BLOCK, SHORT_ROADS, stopDelta } from "../test/golden-delta.ts";
import { type Gold, type Ran } from "../test/golden-run.ts";
import { hookCases } from "../test/hook-cases.ts";
import { runApp } from "../test/tinker/run-app.ts";
import { buildWorld, fixtures, GOLDEN, NOW, readGold, ROOT, settle, STATE, toGold, worldConfig } from "../test/world.ts";

rmSync(SHORT_ROADS, { force: true });
const out = new Map<string, string>();
let bad = 0;
const pair = (what: string, bash: string, now: string): void => {
  const a = bash.match(ROAD_BLOCK) ?? [], b = (bash.includes(" · asked ") ? now : noAge(now)).match(ROAD_BLOCK) ?? [];
  if (a.length !== b.length) { bad++; console.log(`${what}: ${a.length} roads, now ${b.length}`); return; }
  a.forEach((x, i) => {
    const y = b[i] ?? "", was = out.get(x);
    if (was !== undefined && was !== y) { bad++; console.log(`${what}: one road has two short forms\n${was}\n---\n${y}`); }
    out.set(x, y);
  });
};
const core = (st: Step, now: number): Promise<Ran> => runCli(st.argv, { cfg: worldConfig(st.env), cwd: st.cwd ?? ROOT, agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", now: () => now, check: runCheckProcess, paseo: async () => fakePort(STATE, now) });
for (const [run, change, fix] of [[runApp, delta, true], [core, questioned, false]] as const) {
  for (const c of allCases(fixtures())) {
    const read: Gold = refusedClaim(c.name, readGold(join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json"))), gold = fix ? lifecycleFix(c.name, read) : read;
    buildWorld();
    c.prep?.();
    if (c.setup) { const st = loadState(STATE); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
    for (const [i, st] of c.steps.entries()) {
      const r = await run(st, st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW), want = change(listed(c.name, st.argv, gold.steps[i]?.stdout ?? ""), st.argv);
      settle();
      if (isShort(want, st.argv)) pair(`${c.name}: ${st.argv.join(" ")}`, want, r.stdout);
    }
  }
}
// the text after a compaction
const hooks: { name: string; stdout: string }[] = readGold(join(import.meta.dir, "..", "test", "golden-hooks.json"));
buildWorld();
for (const [i, c] of hookCases(fixtures()).entries()) {
  if (c.hook !== "session-start") continue;
  const cfg = worldConfig(), id = c.agent ?? "";
  pair(c.name, noAge(questioned(stopDelta(hooks[i]?.stdout ?? ""))), noAge(await sessionStartHook(cfg, id, async (argv) => runCli(argv, { cfg, agentId: id, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }))));
}
const rows = [...out].filter(([bash, short]) => bash !== short).map(([bash, short]) => ({ bash, short }));
writeFileSync(SHORT_ROADS, toGold(JSON.stringify(rows, null, 1)) + "\n");
console.log(`${rows.length} roads${bad > 0 ? `, ${bad} faults` : ""}`);
if (bad > 0) process.exit(1);
