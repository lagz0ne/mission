// mission doer start and a reviewer's start (src/mission/doer-cmds.ts) when Paseo answers that the program did not come up in
// its time and no agent was made (codex-vibea): one more try, by itself, under the same key and id. Anything less sure stays
// as it was. The controller's first doer: test/first-doer-keeper.test.ts.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import type { PaseoPort, RunRequest } from "../server/core/port.ts";
import { disk } from "../server/disk.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { fakePort, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const COLD = "Timed out initializing Codex app-server";
/** One mission with a worktree and its lead. cold: how many of the next starts Paseo ends that way; after: what the ones past
 *  them do instead of starting. sent: what each start sent. */
async function world() {
  const dir = mkdtempSync(join(tmpdir(), "cold-"));
  roots.push(dir);
  const proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), file = join(dir, "config.json"), state = join(dir, "home.json");
  for (const d of [join(proj, "docs", "handoff"), join(ledgers, "proj"), join(dir, "ph", "agents")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "one.md"), "# Handoff: one\n");
  for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start"], ["clone", "-q", "--bare", ".", "../origin.git"], ["remote", "add", "origin", "../origin.git"], ["fetch", "-q", "origin"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: proj }).exitCode).toBe(0);
  writeFileSync(file, JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), worktrees: { proj: true }, lead: "codex/lead-model", doer: "codex/doer-model", thinking: "high", reviewer: { model: "codex/rev" } }));
  writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
  const now = Date.parse("2026-12-31T10:00:00Z"), creations: Record<string, Awaited<ReturnType<NonNullable<PaseoPort["creation"]>>>> = {};
  const w = {
    cold: 0, after: undefined as undefined | (() => never), sent: [] as RunRequest[],
    runs: () => loadState(state).calls.filter((c) => c.op === "run"),
    async run(...argv: string[]) {
      let said = "";
      const port = (): PaseoPort => {
        const real = fakePort(state, now);
        return {
          ...real, providers: async () => ["codex"], providerBases: async () => ({}), usage: async () => [], startsOnce: async () => true,
          moveModels: async () => ["codex-auto-review", "doer-model", "lead-model", "rev"].map((id) => ({ id, names: [], efforts: [] })),
          providerModes: async (ids) => Object.fromEntries(ids.map((id) => [id, ["auto", "auto-review", "plan"]])),
          creation: async (key) => creations[key] ?? null,
          run: async (r) => {
            if (r.labels.role === "lead") return real.run(r);
            w.sent.push(r);
            if (w.sent.length > w.cold) return w.after ? w.after() : real.run(r);
            creations[r.birth!.key] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: r.birth!.agentId, error: COLD };
            throw new Error("Failed to create agent: " + COLD);
          },
        };
      };
      const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, controllerVersion: () => 1, out: () => {}, say: () => {}, err: (x) => { said += x; } }) });
      const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: port(), close: async () => {} }) }) });
      const it = mission({ cfg: { ...loadConfig({ HOME: dir, MISSION_CONFIG: file }), cacheDir: join(dir, "cache"), configFile: file }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
      const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), it] }).ready;
      try { return { code: await live.run(it.main, { input: { argv, agentId: "", taskActor: "", cwd: proj, tty: true, tool: false } }), said }; }
      finally { await live.close(); }
    },
  };
  expect((await w.run("start", "proj/one")).code).toBe(0);
  return w;
}
const births = (sent: RunRequest[]) => new Set(sent.map((r) => r.birth!.key + " " + r.birth!.agentId)).size;
const HANDS = [["doer", []], ["reviewer", ["--reviewer"]]] as const;

for (const [hand, more] of HANDS) {
  const start = ["doer", "start", "proj/one", "brief", ...more];

  test("a " + hand + "'s start that timed out in Paseo is tried once more, with the same key and id", async () => {
    const w = await world();
    w.cold = 1;
    const r = await w.run(...start);
    expect([r.code, r.said.split("\n").filter((l) => l.includes("one more try")), w.sent.length, births(w.sent), w.runs().length]).toEqual([0,
      [`mission: the ${hand} of proj/one did not start in time (${COLD}), and Paseo made no agent: one more try`], 2, 1, 2]);
  });

  test("a " + hand + "'s second timeout ends the start, its place given back; an unanswered second try keeps it", async () => {
    const w = await world();
    w.cold = 2;
    const r = await w.run(...start);
    expect([r.code, w.sent.length, r.said.includes(`paseo run failed for the ${hand} of proj/one`)]).toEqual([1, 2, true]);
    w.cold = 0;
    expect([(await w.run(...start)).code, w.runs().length]).toEqual([0, 2]);
    const lost = await world();
    lost.cold = 1;
    lost.after = () => { throw new Error("the connection closed"); };
    const kept = await lost.run(...start);
    expect([kept.code, lost.sent.length, kept.said.includes(`did not say whether the ${hand} of proj/one started: its place is kept`)]).toEqual([1, 2, true]);
  });
}
