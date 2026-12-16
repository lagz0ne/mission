// msg-kinds: lead-to-lead sends by kind, and the conflicts who showed, from transcript lines.
import { describe, expect, test } from "bun:test";

import { kindOf, kindsIn, sendsIn, sum } from "../scripts/msg-kinds.ts";

const T = (m: number) => new Date(Date.UTC(2026, 11, 4, 10, m)).toISOString();
const bash = (m: number, id: string, cmd: string) => ({ type: "host-row", timestamp: T(m), block: { type: "tool_use", id, name: "Bash", input: { command: cmd } } });
const mcp = (m: number, id: string, input: object) => ({ type: "assistant", timestamp: T(m), message: { content: [{ type: "tool_use", id, name: "mcp__mission__send", input }] } });
const out = (m: number, id: string, text: string) => ({ type: "user", timestamp: T(m), message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const row = (m: number, id: string, text: string) => ({ type: "host-row", timestamp: T(m), block: { type: "tool_result", tool_use_id: id, content: text } });

describe("msg kinds", () => {
  test("a send in a shell command, quoted or not", () => {
    expect(sendsIn(`mission send gamma/two "I touch src/a.ts" && mission send 'gamma/three' 'it'\\''s on main at 1a2b3c4'`)).toEqual([
      { to: "gamma/two", text: "I touch src/a.ts" }, { to: "gamma/three", text: "it's on main at 1a2b3c4" }]);
    expect(sendsIn("mission road gamma/two")).toEqual([]);
    // from the review: flags before the text; --ask is a reporter's own question
    expect(sendsIn('mission send gamma/two --ask "Card s1?" ; mission send gamma/two --behavior steer "go"')).toEqual([{ to: "gamma/two", text: "go" }]);
    expect(sendsIn('mission send gamma/two \\\n  "on the next line"')).toEqual([{ to: "gamma/two", text: "on the next line" }]);
  });
  test("kinds, first match wins", () => {
    expect(kindOf("May I edit src/a.ts? you claim it")).toBe("permission");
    expect(kindOf("Which port does the daemon use?")).toBe("question");
    expect(kindOf("From the reporter: the human says ship it")).toBe("human");
    expect(kindOf("Shipped at 1a2b3c4.")).toBe("ship");
    expect(kindOf("I freed my claim on docs/x.md")).toBe("file");
    expect(kindOf("prod is down after the restart")).toBe("ops");
    expect(kindOf("thanks")).toBe("other");
  });
  test("a window, each call once, no reporter, and the conflicts shown", () => {
    const lines = [
      bash(0, "a", 'mission send gamma/two "too early"'),
      bash(5, "b", 'mission send gamma/two "I touch src/a.ts"'),
      bash(6, "b", 'mission send gamma/two "I touch src/a.ts"'),
      mcp(7, "c", { mission: "gamma/three", text: "Shipped at 1a2b3c4." }),
      mcp(8, "d", { mission: "mission/reporter", text: "a report" }),
      bash(8, "f", 'mission send <project>/<slug> "<text>" && mission send $p/$s "..."'),
      bash(9, "w1", "mission who src"),
      row(9, "w1", "src: src/x.ts conflicts with gamma/two at your lines 12-30 88 (git merge-tree, commits only).\nsrc/y.ts   conflicts with origin/main at your lines 4-9 (git merge-tree, commits only). Rebase."),
      out(9, "w1", "src: src/x.ts conflicts with gamma/two at your lines 12-30 88 (git merge-tree, commits only).\nsrc/y.ts   conflicts with origin/main at your lines 4-9 (git merge-tree, commits only). Rebase."),
      bash(10, "w2", "mission claim gamma/one src/x.ts"),
      out(10, "w2", "src: src/x.ts conflicts with gamma/two at your lines 12-30 (git merge-tree, commits only)."),
      bash(11, "k", "cat test/x.test.ts"),
      out(11, "k", 'out(9, "src: src/x.ts conflicts with gamma/two at your lines 1 (git merge-tree"'),
      { type: "host-row", timestamp: T(12), block: { type: "tool_use", name: "Bash", input: { command: "true" } } },
      { type: "host-row", timestamp: T(12), block: { type: "tool_use", name: "Bash", input: { command: 'mission send gamma/four "no id"' } } },
      bash(30, "e", 'mission send gamma/two "too late"'),
    ];
    const { sent, shown } = kindsIn(lines, Date.parse(T(1)), Date.parse(T(20)));
    expect(sent.map((s) => [s.to, s.kind])).toEqual([["gamma/two", "file"], ["gamma/three", "ship"], ["gamma/four", "other"]]);
    expect(shown.map((s) => [s.file, s.with])).toEqual([["src/x.ts", "gamma/two"], ["src/y.ts", "origin/main"], ["src/x.ts", "gamma/two"]]);
    expect(sum(sent, shown)).toMatchObject({ messages: 3, fileOrCommit: 2, pctFileOrCommit: 67, conflictsShown: 3, conflictsDistinct: 2 });
  });
});
