// The short road (the human, 12-25: "make it short"): what waits on the human, what is in work, the last 3 done, a count for the rest; --all prints
// every leg. Both cores print the same (shared/road-short.ts).
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { barOf } from "../../shared/road-short.ts";
import { fakePort } from "../fake-paseo.ts";
import { buildWorld, NOW, ROOT, settle, STATE, worldConfig } from "../world.ts";
import { runApp } from "./run-app.ts";

const K = "gamma/solo";
/** A ledger from its lines, one minute apart, the last one a minute ago; min: minutes ago in its place. */
const put = (...ls: Record<string, unknown>[]): void => {
  buildWorld();
  mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true });
  writeFileSync(join(ROOT, "ledgers", "gamma", "solo.jsonl"), ls.map(({ min, ...l }, i) => JSON.stringify({ t: new Date(NOW - (typeof min === "number" ? min : ls.length - i) * 60_000).toISOString().slice(0, 19) + "Z", by: "x", ...l }) + "\n").join(""));
};
const leg = (id: string, state: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "leg", leg: id, state, text: `the text of ${id}`, ...more });
const open = (stream: string, on: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "open", stream, leg: on, text: `work of ${stream}`, ...more });
/** What both cores print; they print the same. */
const road = async (...more: string[]): Promise<string[]> => {
  const argv = ["road", K, ...more], a = await runApp({ argv }, NOW);
  settle();
  const b = await runCli(argv, { cfg: worldConfig(), cwd: ROOT, agentId: "", taskActor: "", now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  expect({ code: a.code, err: a.stderr }).toEqual({ code: 0, err: "" });
  const lines = a.stdout.trimEnd().split("\n"), core = b.stdout.trimEnd().split("\n");
  // the core of the server draws no lanes in the whole road: the same legs and the same two lines at the top
  if (more.includes("--all")) expect([core.slice(0, 2), names(core).sort()]).toEqual([lines.slice(0, 2), names(lines).sort()]);
  else expect(core).toEqual(lines);
  return lines;
};
/** The legs a road shows: the mark and the name. */
const names = (lines: readonly string[]): string[] => lines.flatMap((l) => { const m = /^ {2}(?:│ )?(✔ |✔☺|✔\?|▶ |○ |\? ) (\S+)/.exec(l); return m && m[2] !== "…" ? [`${m[1]?.trim()} ${m[2]}`] : []; });
const counts = (lines: readonly string[]): string[] => lines.filter((l) => / {2}\S {2}… /.test(l));

describe("mission road is short", () => {
  test("a road of 350 legs: under 100 lines, each ask whole, each leg in work, the last 3 done, and counts that add up to all legs", async () => {
    const question = (i: number): string => `Question ${i}: ` + Array.from({ length: 60 }, (_, k) => `word${i}-${k}`).join(" ") + ". My pick: A";
    const lines = [leg("root", "next"), leg("gone", "next"), leg("gone", "cut")];
    for (let i = 0; i < 240; i++) lines.push(leg(`done-${i}`, "done", i % 7 === 0 ? { under: "root" } : {}));
    for (let i = 0; i < 91; i++) lines.push(leg(`next-${i}`, "next", { ...(i % 5 === 0 ? { under: "root" } : {}), ...(i < 4 ? { waits: "ask-0,now-1" } : {}) }));
    for (let i = 0; i < 15; i++) lines.push(leg(`now-${i}`, "now", i % 2 === 0 ? { under: "root" } : {}));
    for (let i = 0; i < 3; i++) lines.push(leg(`ask-${i}`, "ask", { text: question(i) }));
    for (let i = 0; i < 9; i++) lines.push(open(`now-0.${i}`, "now-0"), open(`next-3.${i}`, "next-3"));
    lines.push(open("done-5.x", "done-5"), open("now-1.x", "now-1", { check: "exit 1" }));
    put(...lines);
    const short = await road(), all = await road("--all");
    expect(short.length).toBeLessThan(100);
    expect(short[0]).toBe(`${K} · road · 12-01 04:00 UTC`);
    expect(short[1]).toBe(`${"█".repeat(27)}${"░".repeat(13)}  240 of 350 legs done · 0 proven by a run · now: now-0, now-2, now-4, now-6, now-8 and 10 more · waits on you: ask-0, ask-1, ask-2`);
    const shown = names(short), nows = Array.from({ length: 15 }, (_, i) => `▶ now-${i}`);
    expect(shown.slice(0, 3)).toEqual(["? ask-0", "? ask-1", "? ask-2"]);
    expect([...shown.slice(3, 18)].sort()).toEqual([...nows].sort());
    expect(shown.slice(18)).toEqual(["✔? done-237", "✔? done-238", "✔? done-239"]);
    const words = short.map((l) => l.trim()).join(" ");
    for (let i = 0; i < 3; i++) expect(words).toContain(question(i));
    expect(words).toContain("shapes: next-0 (next), next-1 (next), next-2 (next), next-3 (next)");
    expect(words).toContain("blocks: next-0 (next), next-1 (next), next-2 (next), next-3 (next)");
    // its 3 newest streams
    expect(short.filter((l) => l.includes("· now-0.")).map((l) => l.trim().split(" ")[1])).toEqual(["now-0.8", "now-0.7", "now-0.6"]);
    expect(short.filter((l) => l.includes("more open")).map((l) => l.trim())).toEqual(["· … 6 more open streams"]);
    // no lanes, and the parent only as one of the count
    expect(short.filter((l) => /[│├╮╯]/.test(l))).toEqual([]);
    expect(counts(short)).toEqual([`  ✔  … 237 more done legs, 1 open stream on them (mission road ${K} --all)`, `  ○  … 92 more next legs, 9 open streams on them (mission road ${K} --all)`]);
    expect(shown.length + 237 + 92).toBe(350);
    expect(short.slice(-4)).toEqual([...counts(short), "  ◎  end      Done when, in docs/missions/solo.md", "  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word"]);
    // --all: every leg, every stream, the lanes, the same head and bar
    expect(names(all).length).toBe(350);
    expect(new Set(names(all)).size).toBe(350);
    expect(all.filter((l) => /· (now|next|done)-\d+\./.test(l)).length).toBe(20);
    expect([all.slice(0, 2), counts(all), all.includes("  ├─╮")]).toEqual([short.slice(0, 2), [], true]);
  });
  test("the last 3 done by time, newest last, whatever their place; one more or one stream is said as one", async () => {
    put(leg("a", "done", { min: 5 }), leg("b", "done", { min: 50 }), leg("c", "done", { min: 9 }), leg("d", "done", { min: 7 }), leg("a-long-hidden-name", "next", { min: 60 }), open("e.x", "a-long-hidden-name", { min: 3 }), leg("f", "now", { min: 2 }),
      ...[1, 2, 3, 4].map((i) => open(`f.${i}`, "f", { min: 2 - i / 10 })), open("b.1", "b", { min: 1 }), open("b.2", "b", { min: 1 }));
    const short = await road();
    expect(names(short)).toEqual(["▶ f", "✔? c", "✔? d", "✔? a"]);
    expect(short.filter((l) => l.includes("more open"))).toEqual(["            · … 1 more open stream"]);
    expect(counts(short)).toEqual([`  ✔  … 1 more done leg, 2 open streams on it (mission road ${K} --all)`, `  ○  … 1 more next leg, 1 open stream on it (mission road ${K} --all)`]);
  });
  test("a road with nothing to hide has no counts: each of its legs and streams shows", async () => {
    put(leg("a", "done"), leg("b", "done"), leg("c", "done"), leg("d", "now"), leg("q", "ask"), ...[1, 2, 3].map((i) => open(`d.${i}`, "d")), ...[1, 2, 3, 4, 5].map((i) => open(`q.${i}`, "q")));
    const short = await road(), all = await road("--all");
    expect(short.filter((l) => l.includes("…"))).toEqual([]);
    expect([...short].sort()).toEqual([...all].sort());
  });
  test("a leg of a branch stands flat; its parent shows only as ask, now or one of the last 3, with its tally", async () => {
    const kids = [leg("k1", "done", { under: "p" }), leg("k2", "now", { under: "p" }), leg("k3", "next", { under: "p" })];
    put(leg("p", "next"), ...kids);
    const flat = await road();
    expect([names(flat), counts(flat)]).toEqual([["▶ k2", "✔? k1"], [`  ○  … 2 more next legs (mission road ${K} --all)`]]);
    put(leg("p", "now"), ...kids);
    const short = await road();
    expect(names(short)).toEqual(["▶ p", "▶ k2", "✔? k1"]);
    expect(short.find((l) => l.includes(" p "))).toContain("the text of p · 1 of 3");
  });
  test("a long run keeps its round in the bar and the count, and its end line", async () => {
    put({ kind: "step", stream: "-", text: "run: long" }, leg("r1", "done"), leg("r1-a", "done", { under: "r1" }), leg("r2", "next"), leg("r2-a", "done", { under: "r2" }), leg("r2-b", "now", { under: "r2" }), leg("r2-c", "next", { under: "r2" }));
    for (const l of [await road(), await road("--all")]) {
      expect(l[1]).toBe("█░░  r2: 1 of 3 legs done · 0 proven by a run · now: r2-b");
      expect(l.at(-2)).toBe("  ◎  rounds Long run: round after round, in docs/missions/solo.md");
    }
  });
  test("--all is taken anywhere after the key; the 5 names at most are in both forms", async () => {
    put(...Array.from({ length: 6 }, (_, i) => leg(`n${i}`, "now")), leg("later", "next"));
    const all = await road("--all");
    expect(all[1]).toBe("░░░░░░░  0 of 7 legs done · 0 proven by a run · now: n0, n1, n2, n3, n4 and 1 more");
    expect(names(all)).toContain("○ later");
    expect(await road("--more", "--all")).toEqual(all);
  });
  test("a bar is 40 signs at most: full only when all are done, one sign as soon as one is", async () => {
    const at = (done: number, all: number): [number, number] => { const b = barOf(done, all); return [[...b].filter((x) => x === "█").length, [...b].length]; };
    expect([at(0, 355), at(1, 355), at(177, 355), at(354, 355), at(355, 355)]).toEqual([[0, 40], [1, 40], [19, 40], [39, 40], [40, 40]]);
    // up to 40 legs: a sign for each
    for (const all of [0, 1, 7, 39, 40]) for (let d = 0; d <= all; d++) expect(at(d, all)).toEqual([d, all]);
    expect([at(1, 41), at(40, 41), at(41, 41)]).toEqual([[1, 40], [39, 40], [40, 40]]);
    // never less with more done
    for (let d = 1; d <= 355; d++) expect(at(d, 355)[0]).toBeGreaterThanOrEqual(at(d - 1, 355)[0]);
  });
});
