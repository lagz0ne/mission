// The lifecycle fixes of road-loop (the human's yes 12-08): a start takes the next gen, a retire writes the ledger only
// after its leads are archived.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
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
    expect(spawn?.labels).toEqual({ project: "alpha", mission: a1, role: "lead", gen: "3", prev: A.l1.id.slice(0, 7) });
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
    expect(loadState(STATE).calls.filter((c) => c.op === "run").at(-1)?.labels).toEqual({ project: "gamma", mission: "solo", role: "lead", gen: "1" });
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
});
