// mission doer start and a reviewer's start (src/mission/doer-cmds.ts) when Paseo answers that the program did not come up in
// its time and no agent was made (codex-vibea): the place comes back and the same start runs once more, as a start of its own,
// with a new key and id. The controller's first doer: test/first-doer-keeper.test.ts.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 *  them do instead of starting. sent: what each start sent; booked: whether its places file named that key then. */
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
    cold: 0, after: undefined as undefined | ((r: RunRequest) => never), during: undefined as undefined | (() => Promise<void>), sent: [] as RunRequest[], booked: [] as boolean[], creations,
    runs: () => loadState(state).calls.filter((c) => c.op === "run"),
    calls: (op: string) => loadState(state).calls.filter((c) => c.op === op) as unknown as { branch: string }[],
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
            await w.during?.();
            const places = readFileSync(join(ledgers, "proj", `.one.${r.labels.role === "doer" ? "crew" : "reviewer"}`), "utf8");
            w.booked.push(places.includes(r.birth!.key) && places.includes(r.birth!.agentId));
            if (w.sent.length > w.cold) return w.after ? w.after(r) : real.run(r);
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
const births = (sent: RunRequest[]) => [new Set(sent.map((r) => r.birth!.key)).size, new Set(sent.map((r) => r.birth!.agentId)).size];
const HANDS = [["doer", []], ["reviewer", ["--reviewer"]]] as const;
const LOST = () => { throw new Error("the connection closed"); };
const trees = (w: Awaited<ReturnType<typeof world>>) => w.runs().length;

for (const [hand, more] of HANDS) {
  const start = ["doer", "start", "proj/one", "brief", ...more];
  const kept = `did not say whether the ${hand} of proj/one started: its place is kept`, failed = `paseo run failed for the ${hand} of proj/one`;

  test("a " + hand + "'s start that timed out in Paseo is made once more, as a new start with its own key and id", async () => {
    const w = await world();
    w.cold = 1;
    const r = await w.run(...start);
    expect([r.code, r.said.split("\n").filter((l) => l.includes("one more try")), w.sent.length, births(w.sent), w.booked, trees(w)]).toEqual([0,
      [`mission: the ${hand} of proj/one did not start in time (${COLD}), and Paseo made no agent: one more try`], 2, [2, 2], [true, true], 2]);
    expect(r.said.includes("Error:")).toBe(false);
  });

  test("a " + hand + "'s second timeout ends the start with no third, and a later start goes", async () => {
    const w = await world();
    w.cold = 2;
    const r = await w.run(...start);
    expect([r.code, w.sent.length, r.said.includes(failed)]).toEqual([1, 2, true]);
    w.cold = 0;
    expect([(await w.run(...start)).code, w.sent.length, births(w.sent)]).toEqual([0, 3, [3, 3]]);
  });

  // the reviewer's case: the first try's record is still there when the advised start runs
  test("a " + hand + "'s second try with a lost answer keeps its own place: the advised start sends that key again", async () => {
    const w = await world();
    w.cold = 1;
    w.after = LOST;
    const r = await w.run(...start);
    expect([r.code, w.sent.length, births(w.sent), r.said.includes(kept)]).toEqual([1, 2, [2, 2], true]);
    expect(w.creations[w.sent[0]!.birth!.key]?.phase).toBe("failed");
    w.after = undefined;
    expect([(await w.run(...start)).code, w.sent.length, births(w.sent), w.sent[2]!.birth, trees(w)]).toEqual([0, 3, [2, 2], w.sent[1]!.birth, 2]);
  });

  test("a " + hand + "'s start with a lost answer is made once more only on its own key's record, and never for a key sent before", async () => {
    // the answer is lost and the record of the key says it: made once more
    const w = await world();
    let tries = 0;
    w.after = (r) => { if (++tries === 1) { w.creations[r.birth!.key] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: r.birth!.agentId, error: COLD }; LOST(); } throw new Error("no such model"); };
    const once = await w.run(...start);
    expect([once.code, w.sent.length, births(w.sent)]).toEqual([1, 2, [2, 2]]);
    // no record: the place is kept, and the start after it sends the same key; a cold record of that key may be of the earlier send
    const held = await world();
    held.after = LOST;
    expect([(await held.run(...start)).said.includes(kept), held.sent.length]).toEqual([true, 1]);
    held.cold = 2;
    const again = await held.run(...start);
    expect([again.code, held.sent.length, births(held.sent), again.said.includes("one more try"), again.said.includes(failed)]).toEqual([1, 2, [1, 1], false, true]);
  });

  test("a " + hand + "'s start that Paseo refuses for another reason is not made again", async () => {
    const w = await world();
    w.after = (r) => { w.creations[r.birth!.key] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: r.birth!.agentId, error: "no such model" }; throw new Error("Failed to create agent: no such model"); };
    const r = await w.run(...start);
    expect([r.code, w.sent.length, r.said.includes(failed)]).toEqual([1, 1, true]);
  });
}

// the mission's lock is held over both tries: a retire that waits for it does not get in between them
test("a retire that waits while the first try runs waits for the second too", async () => {
  const w = await world(), retired: boolean[] = [];
  let retire: Promise<{ code: number }> | undefined, done = false;
  w.during = async () => {
    retired.push(done);
    if (retire) return;
    retire = w.run("retire", "proj/one").then((r) => { done = true; return r; });
    // long enough for its command to be waiting for the lock
    await Bun.sleep(500);
  };
  w.cold = 1;
  const r = await w.run("doer", "start", "proj/one", "brief");
  await retire;
  expect([r.code, w.sent.length, retired]).toEqual([0, 2, [false, false]]);
}, 20_000);

// a tree of its own: the first try made it, the second finds and uses it
for (const [hand, before, more, branch] of [["reviewer", false, ["--reviewer"], "-r"], ["second doer", true, ["--second", "apart"], "-d2"]] as const) {
  test("the " + hand + "'s second try uses the worktree and the brief of the first", async () => {
    const w = await world();
    if (before) expect((await w.run("doer", "start", "proj/one", "brief")).code).toBe(0);
    w.cold = w.sent.length + 1;
    const r = await w.run("doer", "start", "proj/one", "the other brief", ...more), [a, b] = w.sent.slice(-2);
    // the first of the two is the mission's own
    expect([r.code, w.sent.length, w.calls("wt-create").map((c) => c.branch), b!.workspace, b!.prompt]).toEqual([0, before ? 3 : 2, ["m-one", "m-one" + branch], a!.workspace, a!.prompt]);
  });
}
