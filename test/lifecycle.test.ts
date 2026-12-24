// The lifecycle fixes of road-loop (the human's yes 12-08): a start takes the next gen, a retire writes the ledger only
// after its leads are archived.
import { describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadState } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { agents, buildWorld, fixtures, NOW, ROOT, STATE, settle } from "./world.ts";

const run = async (argv: string[]) => {
  // the binary (src/mission through the Tinker app); the plugin core (server/core) stays the frozen bash CLI
  const r = await runApp({ argv }, NOW);
  settle();
  return r;
};
const setState = (f: (st: ReturnType<typeof loadState>) => void) => { const st = loadState(STATE); f(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); };
const ledger = (p: string, s: string) => { try { return readFileSync(join(ROOT, "ledgers", p, s + ".jsonl"), "utf8"); } catch { return ""; } };

describe("lifecycle fixes", () => {
  test("start after a retire: gen is one more than any lead had, archived ones too, and prev names the newest", async () => {
    buildWorld();
    const fx = fixtures(), A = agents(fx), a1 = fx.missions.alpha[1] ?? "";
    // the records carry when each lead was made (paseo ls hides the archived one, gen 1; the live one has gen 2)
    for (const [a, at] of [[A.gone, "2026-11-28T08:00:00.000Z"], [A.l1, "2026-11-30T08:00:00.000Z"]] as const)
      writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", a.id + ".json"), JSON.stringify({ id: a.id, labels: a.labels, createdAt: at, archivedAt: a.archivedAt }));
    expect((await run(["retire", `alpha/${a1}`])).code).toBe(0);
    expect((await run(["start", `alpha/${a1}`])).code).toBe(0);
    const spawn = loadState(STATE).calls.filter((c) => c.op === "run").at(-1);
    expect(spawn?.labels).toEqual({ launch: expect.stringMatching(/^[0-9a-f-]{36}$/), project: "alpha", mission: a1, role: "lead", gen: "3", prev: A.l1.id.slice(0, 7) });
  });
  test("a gen stored as a JSON number counts; one that is no whole number (1e3, 2.5) does not", async () => {
    buildWorld();
    const fx = fixtures(), A = agents(fx), a1 = fx.missions.alpha[1] ?? "";
    for (const [a, gen, at] of [[A.gone, 4, "2026-11-28T08:00:00.000Z"], [A.l1, "1e3", "2026-11-30T08:00:00Z"]] as const)
      writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", a.id + ".json"), JSON.stringify({ id: a.id, labels: { ...a.labels, gen }, createdAt: at, archivedAt: a.archivedAt }));
    expect((await run(["retire", `alpha/${a1}`])).code).toBe(0);
    expect((await run(["start", `alpha/${a1}`])).code).toBe(0);
    const spawn = loadState(STATE).calls.filter((c) => c.op === "run").at(-1);
    expect(spawn?.labels?.gen).toBe("5");
    expect(spawn?.labels?.prev).toBe(A.l1.id.slice(0, 7));
  });
  test("a first start is gen 1 with no prev, as before", async () => {
    buildWorld();
    expect((await run(["start", "gamma/solo"])).code).toBe(0);
    expect(loadState(STATE).calls.filter((c) => c.op === "run").at(-1)?.labels).toEqual({ launch: expect.stringMatching(/^[0-9a-f-]{36}$/), project: "gamma", mission: "solo", role: "lead", gen: "1" });
  });
  test("a retire whose archive fails writes nothing to the ledger; run again, it does", async () => {
    buildWorld();
    const a1 = fixtures().missions.alpha[1] ?? "", before = ledger("alpha", a1);
    setState((st) => { st.fail = { archive: "the agent is busy" }; });
    const r = await run(["retire", `alpha/${a1}`]);
    expect(r.code).toBe(1);
    expect(ledger("alpha", a1)).toBe(before);
    setState((st) => { st.fail = {}; });
    expect((await run(["retire", `alpha/${a1}`])).code).toBe(0);
    expect(ledger("alpha", a1).slice(before.length)).toContain('"text":"retired: ');
  });
  test("a retire run again after an archive failed half way still lists the files the archived lead edited", async () => {
    buildWorld();
    const fx = fixtures(), A = agents(fx), a1 = fx.missions.alpha[1] ?? "", dir = join(ROOT, "proj", "alpha");
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir }).exitCode).toBe(0);
    writeFileSync(join(dir, "half.txt"), "not shipped\n");
    appendFileSync(join(ROOT, "home", ".claude", "projects", "p1", A.l1.sessionId + ".jsonl"), JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: join(dir, "half.txt") } }] } }) + "\n");
    // the first run archived l1 and made it retired, then stopped before the ledger
    const labels = { ...A.l1.labels, role: "retired" };
    setState((st) => { for (const a of st.agents) if (a.id === A.l1.id) { a.archivedAt = "2026-12-01T03:00:00.000Z"; a.labels = labels; } });
    writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", A.l1.id + ".json"), JSON.stringify({ id: A.l1.id, labels, createdAt: A.l1.createdAt, archivedAt: "2026-12-01T03:00:00.000Z", persistence: { sessionId: A.l1.sessionId } }));
    // every author of the ledger needs an agent record, or retire stops with no word (a bash bug, kept)
    for (const by of new Set(ledger("alpha", a1).match(/"by":"paseo-[0-9a-f]+"/g) ?? [])) {
      const id = `${by.slice(12, -1)}-0000-4000-8000-000000000000`;
      writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", id + ".json"), JSON.stringify({ id, labels: {} }));
    }
    const r = await run(["retire", `alpha/${a1}`]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("  half.txt\n");
    expect(ledger("alpha", a1)).toContain("uncommitted files its leads edited: 1 (half.txt )");
  });
  test("the files of this generation only: a lead from before the last retire is left out, a stream's own 'retired:' step moves nothing", async () => {
    buildWorld();
    const fx = fixtures(), A = agents(fx), a1 = fx.missions.alpha[1] ?? "", dir = join(ROOT, "proj", "alpha");
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir }).exitCode).toBe(0);
    const edits = (a: { sessionId: string }, f: string) => {
      writeFileSync(join(dir, f), "not shipped\n");
      appendFileSync(join(ROOT, "home", ".claude", "projects", "p1", a.sessionId + ".jsonl"), JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: join(dir, f) } }] } }) + "\n");
    };
    edits(A.l1, "half.txt"); edits(A.gone, "old.txt");
    for (const by of new Set(ledger("alpha", a1).match(/"by":"paseo-[0-9a-f]+"/g) ?? [])) {
      const id = `${by.slice(12, -1)}-0000-4000-8000-000000000000`;
      writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", id + ".json"), JSON.stringify({ id, labels: {} }));
    }
    // the last retire of the mission was on 11-29 (gone, made 11-28, was of that generation); a stream step at 11-30 12:00 says "retired: " too
    appendFileSync(join(ROOT, "ledgers", "alpha", a1 + ".jsonl"), [{ t: "2026-11-29T00:00:00Z", by: "human", stream: "-", kind: "step", text: "retired: 0 open streams parked; claims freed: none" },
      { t: "2026-11-30T12:00:00Z", by: "human", stream: "x", kind: "step", text: "retired: the old flag" }].map((l) => JSON.stringify(l) + "\n").join(""));
    const labels = { ...A.l1.labels, role: "retired" };
    setState((st) => { for (const a of st.agents) if (a.id === A.l1.id) { a.archivedAt = "2026-12-01T03:00:00.000Z"; a.labels = labels; } });
    writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", A.l1.id + ".json"), JSON.stringify({ id: A.l1.id, labels, createdAt: "2026-11-30T08:00:00.000Z", persistence: { sessionId: A.l1.sessionId } }));
    writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", A.gone.id + ".json"), JSON.stringify({ id: A.gone.id, labels: { ...A.gone.labels, role: "retired" }, createdAt: "2026-11-28T08:00:00.000Z", persistence: { sessionId: A.gone.sessionId } }));
    const r = await run(["retire", `alpha/${a1}`]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("  half.txt\n");
    expect(r.stdout).not.toContain("old.txt");
  });
});
