// The measure script on a small made-up transcript: two compactions, a file read again after one, legs done.
import { describe, expect, test } from "bun:test";

import { doneTimesOf, measure, readsOf } from "../scripts/measure-context.ts";

const T = (m: number) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString();
const ask = (m: number, id: string, ctx: number, parts: object[]) => ({ type: "assistant", timestamp: T(m), message: { id, content: parts,
  usage: { input_tokens: 10, cache_read_input_tokens: ctx - 10, cache_creation_input_tokens: 0, output_tokens: 5 } } });
const use = (name: string, input: object) => ({ type: "tool_use", id: "x", name, input });
const out = (m: number, s: string) => ({ type: "user", timestamp: T(m), message: { content: [{ type: "tool_result", tool_use_id: "x", content: s }] } });
const lines = [
  { type: "user", timestamp: T(0), message: { content: "do the leg".padEnd(40, ".") } },
  ask(1, "a1", 1000, [{ type: "thinking", thinking: "t".repeat(80) }, use("Read", { file_path: "src/a.ts" })]),
  ask(1, "a1", 1000, [use("Bash", { command: "cat src/b.ts" })]),
  out(2, "o".repeat(400)),
  { type: "user", timestamp: T(2), message: { content: [{ type: "tool_result", tool_use_id: "x", content: [{ type: "text", text: "a picture" }, { type: "image", source: { type: "base64", data: "A".repeat(90000) } }] }] } },
  { ...ask(2, "s1", 0, []), message: { id: "s1", model: "<synthetic>", content: [{ type: "text", text: "" }], usage: { input_tokens: 0, output_tokens: 0 } } },
  { ...ask(2, "v1", 0, [use("Write", { file_path: "big.graph", content: "g".repeat(4000) })]), isVirtual: true },
  { ...out(2, "virtual result ".repeat(100)), isVirtual: true },
  ask(3, "a2", 3000, [use("REPL", { code: "await file('src/c.ts').text()" }), { type: "text", text: "w".repeat(40) }]),
  { type: "system", subtype: "compact_boundary", timestamp: T(10), compactMetadata: { trigger: "auto", preTokens: 3100 } },
  { type: "user", timestamp: T(10), isCompactSummary: true, message: { content: "s".repeat(800) } },
  { ...ask(11, "a3", 500, []), cwd: "/w/repo", message: { id: "a3", content: [null, use("Read", { file_path: "/w/repo/src/a.ts" }), use("Read", { file_path: "src/a.ts" }), use("Read", { file_path: "src/new.ts" })], usage: { input_tokens: 10, cache_read_input_tokens: 490, output_tokens: 5 } } },
  { type: "user", timestamp: T(12), message: { content: [{ type: "text", text: "a screenshot" }, { type: "image", source: { data: "B".repeat(5000) } }] } },
  { type: "user", timestamp: T(12), isSidechain: true, message: { content: "a subagent line, not counted" } },
  { type: "system", subtype: "compact_boundary", timestamp: T(20), compactMetadata: { trigger: "manual", preTokens: 900 } },
  ask(21, "a4", 700, [use("Bash", { command: "head -n 5 src/new.ts | wc -l" })]),
];
const ledger = [{ t: T(5), kind: "leg", leg: "a", state: "done" }, { t: T(6), kind: "leg", leg: "b", state: "now" }, { t: T(15), kind: "leg", leg: "b", state: "done" }, { t: T(40), kind: "leg", leg: "c", state: "done" }]
  .map((l) => JSON.stringify(l)).join("\n") + "\nnot json\n";

describe("measure-context", () => {
  test("reads of a tool call", () => {
    expect(readsOf("Read", { file_path: "x.ts" })).toEqual(["x.ts"]);
    expect(readsOf("REPL", { code: "await Read({ file_path: \"y.md\" }); file(`z.json`).json()" })).toEqual(["y.md", "z.json"]);
    expect(readsOf("Bash", { command: "tail -n 20 log.txt; cat a b" })).toEqual(["log.txt", "a"]);
    // from the cross-review: words that are no file
    expect(readsOf("Bash", { command: "git log | head -20; echo done" })).toEqual([]);
    expect(readsOf("Bash", { command: "ls | tail -5\nrg foo src" })).toEqual([]);
    expect(readsOf("REPL", { code: "// read the head of the file\nawait $`cat -n ${p}`; await $`cat -n src/d.ts`" })).toEqual(["src/d.ts"]);
  });
  test("a transcript with two compactions", () => {
    const r = measure(lines, doneTimesOf(ledger));
    expect({ calls: r.calls, ctxAvg: r.ctxAvg, ctxMax: r.ctxMax, outTokens: r.outTokens, compactions: r.compactions, legsDone: r.legsDone })
      .toEqual({ calls: 4, ctxAvg: 1300, ctxMax: 3000, outTokens: 20, compactions: 2, legsDone: 2 });
    expect(r.segs.map((s) => [s.calls, s.preTokens, s.legsDone, s.reads, s.reread])).toEqual([[2, null, 1, 3, 0], [1, 3100, 1, 3, 1], [1, 900, 0, 1, 1]]);
    expect(r.kinds).toEqual({ toolIn: r.kinds.toolIn, toolOut: 1703, thinking: 20, text: 10, human: 1613, summary: 200 });
    expect(Object.keys(r.byTool).sort()).toEqual(["Bash", "REPL", "Read"]);
    expect(r.images).toBe(2);
    expect(r.outs).toEqual({ n: 2, p50: 100, p90: 1603, max: 1603, over2k: 0, over5k: 0, pctOver2k: 0, pctOver5k: 0 });
  });
});
