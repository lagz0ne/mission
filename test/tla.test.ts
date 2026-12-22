// The models of tla/ and their runner (scripts/tla.ts), without the checker: each rule has a planted bug that can break it,
// each bug still fits the shipped code, and only a finished search with no error is a pass. `bun run tla` runs the checker.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { known, models, page, planted, verdictOf } from "../scripts/tla.ts";
import { breaks } from "../tla/breaks.ts";

const ROOT = join(import.meta.dir, "..");

test("each model has a rule, and each rule a planted bug that names it", () => {
  const all = models();
  expect(all.length).toBeGreaterThan(0);
  for (const m of all) expect([m.model, m.rules.length > 0]).toEqual([m.model, true]);
  const rules = all.flatMap((m) => m.rules.map((r) => `${m.model} ${r.rule}`)).sort();
  expect([...new Set(breaks.map((b) => `${b.model} ${b.rule}`))].sort()).toEqual(rules);
});

test("each planted bug fits the shipped code once, and changes it", () => {
  for (const b of breaks) {
    const source = readFileSync(join(ROOT, b.file), "utf8");
    expect(planted(b, source)).not.toBe(source);
  }
});

test("a bug whose text moved is refused, not skipped", () => {
  const b = { model: "m", rule: "r", file: "f.ts", old: "x", next: "y" };
  expect(() => planted(b, "none")).toThrow("f.ts has the text of the break of m r 0 times, not once");
  expect(() => planted(b, "x x")).toThrow("2 times");
});

const DONE = "Model checking completed. No error has been found.\n1381 states generated, 1,208 distinct states found, 0 states left on queue.\n";

test("only a finished search with no error is a pass", () => {
  expect(verdictOf(0, DONE)).toEqual({ kind: "passed", states: 1208, steps: 1381 });
  expect(verdictOf(12, "Error: Invariant small is violated.\n")).toEqual({ kind: "broken", rule: "small" });
  expect(verdictOf(0, "7 states generated, 7 distinct states found, 4 states left on queue.").kind).toBe("unclear");
  expect(verdictOf(null, DONE).kind).toBe("unclear");
  expect(verdictOf(75, 'Error: The first argument of Assert evaluated to FALSE; the second argument was:\n"tla-ts can\'t run the host\'s URL"\n'))
    .toEqual({ kind: "unclear", why: 'exit 75: Error: The first argument of Assert evaluated to FALSE; the second argument was:\n"tla-ts can\'t run the host\'s URL"' });
});

test("the exits of an op come from tinker.graph, and what the tests read of it from tinker.effects", () => {
  const graph = "# tinker.graph 4\na.load.more exits{x}\na.load exits{failed,read} faults{link} reads{}\n";
  expect(known("a.load", graph, "a.load failed writes{a}\na.load.more x writes{}\n")).toEqual({ exits: ["failed", "read"], seen: ["failed writes{a}"] });
  expect(known("b", graph, "")).toEqual({ exits: [], seen: [] });
});

test("docs/tla.md lists each model with its rules, bounds and what it leaves out, as the models say them now", () => {
  const plain = (s: string): string => s.replace(/^Last run: .*?; /gm, "");
  const now = page(new Map());
  expect(now).not.toMatch(/^(Bounds|Leaves out): $/m);
  expect(plain(readFileSync(join(ROOT, "docs/tla.md"), "utf8"))).toBe(plain(now));
});

test("a model with an export tla-ts skips is not a pass", () => {
  expect(verdictOf(0, `tla-ts calls no steps: it is a generator\n${DONE}`)).toEqual({ kind: "unclear", why: "tla-ts calls no steps: it is a generator" });
});
