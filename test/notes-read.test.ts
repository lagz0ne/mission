// notes-read: where a lead saw notes (a leg card, the notes of leg <x> now, the compact hook) and whether its next calls
// named their marks again.
import { describe, expect, test } from "bun:test";

import { marksOf, notesRead, shownIn } from "../scripts/notes-read.ts";

const T = (m: number) => new Date(Date.UTC(2026, 11, 4, 10, m)).toISOString();
const card = (leg: string, notes: string[]) => [`leg gamma/x ${leg} · now since 12-04 09:00 UTC · 2 of 3 on the road`, "Goal: a goal", `Notes (${notes.length}, newest first):`,
  ...(notes.length ? notes.map((n) => `  12-04 09:${10} ${n}`) : ["  none"]), "Streams (0):", "  none", 'Add a fact: mission note gamma/x a "<text>"'].join("\n");
const call = (m: number, id: string, cmd: string) => ({ type: "assistant", timestamp: T(m), message: { id, content: [{ type: "tool_use", id: "u" + id, name: "Bash", input: { command: cmd } }] } });
const result = (m: number, text: string, extra = {}) => ({ type: "user", timestamp: T(m), ...extra, message: { content: [{ type: "tool_result", tool_use_id: "x", content: text }] } });

describe("notes read", () => {
  test("marks of a note, and what a text shows", () => {
    expect(marksOf("found: T957 live f1ccf8ae; proof tests/runs/turns.test.ts R53; 1440 px, not a sha: deadbeef? no: 12345678")).toEqual(["f1ccf8ae", "tests/runs/turns.test.ts", "T957", "R53"]);
    expect(marksOf("evidence: /home/someone/work/tmp/a/shot.png and ~/work/tmp/b.md")).toEqual(["work/tmp/a/shot.png", "work/tmp/b.md"]);
    // from the cross-review: ./ paths, and the names of standards are no marks
    expect(marksOf("found: ./src/cache.ts in UTF8, ES2022, MD5, S3 and V8; GL9 not")).toEqual(["src/cache.ts", "GL9"]);
    const two = card("a", ["dead end: the cache key T12 is not the cause", "found: src/a.ts holds it\n      a second line"]) + "\n" + card("b", []);
    expect(shownIn(two, "card")).toEqual([{ key: "gamma/x", leg: "a", via: "card", notes: ["dead end: the cache key T12 is not the cause", "found: src/a.ts holds it\na second line"] }, { key: "gamma/x", leg: "b", via: "card", notes: [] }]);
    expect(shownIn("road gamma/x: a now\nnotes on a (3, newest first; all: mission leg show gamma/x a):\n  12-04 09:10 human: do X (09:05)\n  12-04 09:00 found: abc1234 ships it\nnext", "card"))
      .toEqual([{ key: "gamma/x", leg: "a", via: "now", notes: ["human: do X (09:05)", "found: abc1234 ships it"] }]);
    // a code-mode result returned as an object: its new lines escaped, its string cut in parts
    expect(shownIn("road: 'road gamma/x: a now\\n' +\n    'notes on a (1, newest first):\\n  12-04 09:10 found: R9 &lt;ok&gt;\\n'", "card")[0]?.notes).toEqual(["found: R9 <ok>"]);
  });
  test("used, fresh, by the way it was shown", () => {
    const lines = [
      call(0, "c0", "grep -r T957 src"),
      result(1, card("a", ["found: T957 live f1ccf8ae", "dead end: src/old.ts is not it"])),
      call(2, "c1", "git show f1ccf8ae"), call(2, "c1", "and T957 again"), call(3, "c2", "ls"),
      { type: "user", timestamp: T(4), attachment: { type: "hook_success", hookName: "SessionStart:compact", content: "Your context was just compacted.\n" + card("b", ["found: GL9 in docs/specs/lineup.md"]) } },
      call(5, "c3", "echo nothing"),
      result(6, "road gamma/x: c now\nnotes on c (1, newest first):\n  12-04 09:10 human: keep W976b\n"),
      call(7, "c4", "rg W976b"),
      { ...result(8, card("d", ["found: Q1"])), isVirtual: true },
      { type: "user", timestamp: T(8), attachment: { type: "poll_events", envelopes: [card("a", ["found: T957 live f1ccf8ae", "dead end: src/old.ts is not it"])] } },
    ];
    const r = notesRead(lines, 3);
    expect(r.reads.map((x) => [x.leg, x.via, x.marks, x.used, x.before])).toEqual([
      ["a", "card", ["f1ccf8ae", "src/old.ts", "T957"], ["f1ccf8ae", "T957"], ["T957"]],
      ["b", "hook", ["docs/specs/lineup.md", "GL9"], [], []],
      ["c", "now", ["W976b"], ["W976b"], []],
      // seen again 7 minutes later (not the same showing); the 3 calls before it name none of its marks
      ["a", "card", ["f1ccf8ae", "src/old.ts", "T957"], [], []],
    ]);
    expect(r.sum).toEqual({ shown: 4, withMarks: 4, used: 2, fresh: 2 });
    // a mark is named only as a whole word: T9 is not in T957, src/a.ts is not in src/a.tsx
    const whole = notesRead([result(0, card("e", ["found: T9 and src/a.ts"])), call(1, "w1", "grep T957 src/a.tsx")], 3);
    expect(whole.reads[0]?.used).toEqual([]);
    expect(r.byVia.hook).toEqual({ shown: 1, withMarks: 1, used: 0, fresh: 0 });
  });
});
