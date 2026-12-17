// The facts of the agent records come from a cache when a file did not change (its time and size), and from the file
// when it did. A file that changed in the last 2 s is never kept.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { capsule, createScope, operation } from "@tinkered/core";

import { disk } from "../../server/disk.ts";
import { agentIndex } from "../../src/mission/ctx.ts";
import { cfg, host, hostOf } from "../../src/mission/deps.ts";
import type { Config } from "../../src/mission/types.ts";

// a capsule may not export a unit of another one (the mission capsule reaches agentIndex): the probe wraps it
const index = operation({ label: "test.agentIndex", depends: { agentIndex }, run: ({ agentIndex }) => agentIndex.run() });
const probe = capsule({ label: "probe", config: { cfg, host: host.required }, exports: { index } });

test("agent facts: read once, then from the cache until the file changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mission-index-")), dir = join(root, "paseo", "agents", "w");
  mkdirSync(dir, { recursive: true });
  const put = (n: string, v: object, ago: number): void => {
    const f = join(dir, n); writeFileSync(f, JSON.stringify(v)); const t = new Date(Date.now() - ago); utimesSync(f, t, t);
  };
  put("a.json", { id: "aaaaaaa-1", labels: { role: "lead", project: "p", mission: "m" } }, 3_600_000);
  put("b.json", { id: "bbbbbbb-1", labels: {} }, 3_600_000);
  put("c.json", { id: "ccccccc-1", labels: { role: "lead", project: "p", mission: "n" } }, 0);
  const config: Config = { projects: {}, ledgerDir: join(root, "ledgers"), lead: "", mode: "", thinking: "", reporterThinking: "", ctxMax: 1, checkTimeout: "1",
    checkTimeoutRun: "1", home: root, paseoHome: join(root, "paseo"), claudeHome: join(root, "claude"), cacheDir: join(root, "cache"), worktrees: {} };
  const run = async () => {
    const p = probe({ cfg: config, host: hostOf({ backend: disk }) });
    const live = await createScope({ capsules: [p] }).ready;
    const out = await live.run(p.index, {});
    await live.close();
    return out.map((a) => `${a.id7} ${a.live ? "live" : "archived"} ${a.role}`);
  };
  expect(await run()).toEqual(["aaaaaaa live lead", "bbbbbbb live ", "ccccccc live lead"]);
  const cf = join(root, "cache", "agents.json"), cache = JSON.parse(readFileSync(cf, "utf8"));
  expect(Object.keys(cache.files).map((f: string) => f.slice(dir.length + 1))).toEqual(["a.json", "b.json", "c.json"]);
  // a cache written 10 s after the files: its entries are trusted while each file keeps its stat
  const later = (): void => { const t = new Date(Date.now() + 10_000); utimesSync(cf, t, t); };
  cache.files[join(dir, "a.json")][1].role = "kept";
  cache.files[join(dir, "b.json")][1].role = "stale";
  writeFileSync(cf, JSON.stringify(cache)); later();
  expect(await run()).toEqual(["aaaaaaa live kept", "bbbbbbb live stale", "ccccccc live lead"]);
  // a time set back (as cp -p does) changes the ctime: the file is read again
  const back = new Date(Date.now() - 7_200_000);
  utimesSync(join(dir, "b.json"), back, back);
  writeFileSync(cf, JSON.stringify(cache)); later();
  expect(await run()).toEqual(["aaaaaaa live kept", "bbbbbbb live ", "ccccccc live lead"]);
  // the same cache, written now: the files changed less than 2 s before it, so none is trusted
  writeFileSync(cf, JSON.stringify(cache));
  expect(await run()).toEqual(["aaaaaaa live lead", "bbbbbbb live ", "ccccccc live lead"]);
  // a file that is gone counts as bad, as jq -s fails on it; a changed file is read again
  rmSync(join(dir, "a.json"));
  expect(await run()).toEqual(["bbbbbbb live ", "ccccccc live lead"]);
  put("a.json", { id: "aaaaaaa-1", labels: { role: "lead", project: "p", mission: "m" }, archivedAt: "2026-12-01T00:00:00Z" }, 1_800_000);
  expect(await run()).toEqual(["aaaaaaa archived lead", "bbbbbbb live ", "ccccccc live lead"]);
});
