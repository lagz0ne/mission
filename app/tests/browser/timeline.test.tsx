import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import type { Line } from "@/paseo/feed";
import { Compaction, Notice, Switch, Todo, Tool } from "@/paseo/timeline";

// Every kind of the agent's work, as the chat draws it: each tool call opens to what it did, by its
// kind, and the daemon's notes say what happened in words.

/** A line of the chat with this item, as the daemon gave it. */
const line = (item: object): Line =>
  JSON.parse(JSON.stringify({ agent: "a1", id: "1", at: 1, item, phase: "complete", time: "t1" }));

const call = (name: string, detail: object, status = "completed", error: unknown = null) =>
  line({ type: "tool_call", callId: name, name, detail, status, error });

const calls = [
  call(
    "Bash",
    { type: "shell", command: "bun test", output: "3 pass", exitCode: 1 },
    "failed",
    "the tests failed",
  ),
  call("Read", { type: "read", filePath: "/repo/a.ts", content: "const a = 1;" }),
  call("Edit", { type: "edit", filePath: "/repo/a.ts", oldString: "a = 1", newString: "a = 2" }),
  call("Write", { type: "write", filePath: "/repo/b.ts", content: "export {};" }),
  call("Grep", {
    type: "search",
    query: "TODO",
    numFiles: 2,
    numMatches: 5,
    filePaths: ["/repo/a.ts", "/repo/b.ts"],
    webResults: [{ title: "Docs", url: "https://example.com/docs" }],
  }),
  call("WebFetch", {
    type: "fetch",
    url: "https://example.com",
    code: 200,
    result: "Example Domain",
  }),
  call("Setup", {
    type: "worktree_setup",
    worktreePath: "/wt/x",
    branchName: "x",
    log: "installed",
    commands: [
      { index: 0, command: "bun install", cwd: "/wt/x", log: "", status: "completed", exitCode: 0 },
    ],
  }),
  call("Task", {
    type: "sub_agent",
    subAgentType: "Explore",
    description: "find the config",
    actions: [{ index: 0, toolName: "Grep", summary: "config" }],
    log: "found it",
  }),
  call("Note", { type: "plain_text", label: "note", text: "a plain note" }),
  call("Plan", { type: "plan", text: "1. Build" }),
  call("mcp", { type: "unknown", input: { q: 1 }, output: { a: 2 } }),
];

/** Draws `lines` with `Look`, and gives back each one's text. A call reads its sub-agent's card from the scope. */
async function drawn(lines: Line[], Look: ComponentType<{ line: Line }>) {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        {lines.map((one, at) => (
          <Look key={at} line={one} />
        ))}
      </ScopeProvider>,
    ),
  );

  const texts = [...host.children].map((one) => one.textContent ?? "");
  await act(async () => root.unmount());
  host.remove();
  await scope.close();
  return texts;
}

test("each tool call names itself in one line and holds what it did, by its kind", async () => {
  const texts = await drawn(calls, Tool);

  expect(texts).toEqual([
    expect.stringMatching(/^Bashbun test3 passexit 1the tests failed$/),
    expect.stringContaining("const a = 1;"),
    expect.stringContaining("-a = 1+a = 2"),
    expect.stringContaining("export {};"),
    expect.stringContaining("2 files · 5 matches"),
    expect.stringContaining("200Example Domain"),
    expect.stringContaining("· bun install"),
    expect.stringContaining("Explore · find the config"),
    expect.stringContaining("a plain note"),
    expect.stringContaining("Build"),
    expect.stringContaining('"output": {'),
  ]);
});

test("the todo list, a notice, a compaction and a switch say what happened", async () => {
  expect(
    await drawn(
      [
        line({
          type: "todo",
          items: [
            { text: "Plan", completed: true },
            { text: "Build", completed: false, status: "in_progress", activeForm: "Building" },
          ],
        }),
      ],
      Todo,
    ),
  ).toEqual(["PlanBuilding"]);
  expect(
    await drawn(
      [line({ type: "notification", level: "warning", message: "Low on context" })],
      Notice,
    ),
  ).toEqual(["Low on context"]);
  expect(
    await drawn(
      [
        line({ type: "compaction", status: "completed", trigger: "auto", preTokens: 120000 }),
        line({ type: "compaction", status: "loading" }),
      ],
      Compaction,
    ),
  ).toEqual(["Context compacted from 120k tokens", "Compacting the context…"]);
  expect(
    await drawn(
      [
        line({
          type: "provider_switch",
          fromProvider: "claude",
          toProvider: "codex",
          toModel: "gpt-5",
          context: { includedItems: 42, truncated: false, charCount: 1, budgetChars: 2 },
        }),
      ],
      Switch,
    ),
  ).toEqual(["Now on codex · gpt-5, from claude; 42 items carried"]);
});

test("what a tool printed has a copy button, and copies as it was printed", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <Tool line={call("Bash", { type: "shell", command: "ls", output: "a.ts\nb.ts\n" })} />
      </ScopeProvider>,
    ),
  );

  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const copy = host.querySelector<HTMLButtonElement>("button[aria-label='Copy output']");
  await act(async () => copy?.click());
  await expect.poll(() => write.mock.calls).toEqual([["a.ts\nb.ts"]]);
  write.mockRestore();
  await act(async () => root.unmount());
  host.remove();
  await scope.close();
});
