import { expect, test } from "bun:test";
import { inspectClaude } from "../scripts/ops-claude.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanScratchHome, nativeSwitchGuard } from "../scripts/ops-native-switch.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

const markers = { home: ["private-home"], b: ["private-b"], project: ["project-context"] };
const claude = ["claude-home", "claude-parent"];
const codex = ["codex-home", "codex-parent"];
function controls() {
  const guard = nativeSwitchGuard();
  guard.inspect("b", "codex", true, "codex-home", codex);
  guard.inspect("b", "claude", true, "claude-home", claude);
  return guard;
}

test("reject Codex markers anywhere in a Claude request", () => {
  for (const marker of codex) {
    const leaked = JSON.stringify({ metadata: marker });
    expect(() => controls().inspect("b", "claude", false, leaked, claude)).toThrow("private codex");
  }
});

test("reject Claude markers anywhere in a Codex request", () => {
  for (const marker of claude) {
    const leaked = JSON.stringify({ metadata: marker });
    expect(() => controls().inspect("b", "codex", false, leaked, codex)).toThrow("private claude");
  }
});

test("the native switch fails without both controls and every lead request check on that host", () => {
  const guard = controls();
  expect(() => guard.inspect("home", "claude", false, "clean", claude)).toThrow("control");
  expect(() => guard.inspect("home", "codex", true, "clean", codex)).toThrow("control");
  for (let i = 0; i < 4; i++) guard.inspect("b", "claude", false, "clean", claude);
  expect(() => guard.verify("b")).toThrow("incomplete");
  for (let i = 0; i < 2; i++) guard.inspect("b", "codex", false, "clean", codex);
  guard.verify("b");
  expect(() => guard.verify("home")).toThrow("incomplete");
});

const history = Array.from({ length: 8 }, () => crypto.randomUUID());
const turn = { host: "b", stage: "return", prompt: crypto.randomUUID(), answer: "next",
  checkpoints: { history, count: 8, freshRule: "return-rule" } } as const;
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const body = {
  model: "test", stream: true, system: linkedLeadSkill,
  messages: [user(markers.project[0] + " return-rule"), user([...history, turn.prompt].join("\n"))],
};

test("return to Claude requires all eight earlier messages before the queued prompt", () => {
  inspectClaude(body, turn, markers);
  for (const prior of [history.slice(1), history.slice().reverse(), [...history.slice(0, 7), history[0]]]) {
    const messages = [user(markers.project[0]), user([...prior, turn.prompt].join("\n"))];
    expect(() => inspectClaude({ ...body, messages }, turn, markers)).toThrow("missing or reordered");
  }
  expect(() => inspectClaude(body, { ...turn, checkpoints: undefined }, markers)).toThrow("checkpoints");
  const misplaced = [user(markers.project[0]), user([turn.prompt, ...history].join("\n"))];
  expect(() => inspectClaude({ ...body, messages: misplaced }, turn, markers)).toThrow("missing or reordered");
});

test("neither system context nor private markers can substitute for a clean handoff", () => {
  const system = [linkedLeadSkill, ...history].join("\n");
  const messages = [user(markers.project[0]), user(turn.prompt)];
  expect(() => inspectClaude({ ...body, system, messages }, turn, markers)).toThrow("missing or reordered");
  for (const marker of [...markers.home, ...markers.b]) {
    const leaked = { ...body, metadata: marker };
    expect(() => inspectClaude(leaked, turn, markers)).toThrow("unexpected");
  }
});

test("Claude return cannot use an old rule or a marker in metadata as a freshly read project rule", () => {
  const stale = { ...body, messages: [user(markers.project[0]), body.messages[1]], metadata: turn.checkpoints.freshRule };
  expect(() => inspectClaude(stale, turn, markers)).toThrow("missing fresh project rule");
  expect(() => inspectClaude(body, { ...turn, checkpoints: { ...turn.checkpoints, freshRule: "" } }, markers)).toThrow("missing fresh project rule");
});

test("Claude reload after return needs the entire handoff and the previous reply in the assistant role", () => {
  const prior = [...history, turn.prompt, turn.answer];
  const reload = { ...turn, stage: "reload" as const, checkpoints: { history: prior, count: 10, freshRule: "reload-rule" },
    previous: turn.answer, prompt: crypto.randomUUID() };
  const stale = [...body.messages, { role: "assistant", content: turn.answer }, user(reload.prompt)];
  expect(() => inspectClaude({ ...body, messages: stale }, reload, markers)).toThrow("missing fresh project rule");
  const messages = [user("reload-rule"), ...stale];
  inspectClaude({ ...body, messages }, reload, markers);
  expect(() => inspectClaude({ ...body, messages }, { ...reload, checkpoints: { ...reload.checkpoints, history } }, markers)).toThrow("checkpoints");
  const lost = [messages[0], user(turn.prompt), ...messages.slice(-2)];
  expect(() => inspectClaude({ ...body, messages: lost }, reload, markers)).toThrow("missing or reordered");
  const wrongRole = [user("reload-rule"), ...body.messages, user(turn.answer), user(reload.prompt)];
  expect(() => inspectClaude({ ...body, messages: wrongRole }, reload, markers)).toThrow("prior assistant");
});

test("a Claude Auto lead stays or switches only to Codex Auto review with workspace writes", () => {
  const guard = nativeSwitchGuard();
  expect(() => guard.rotation([], false)).not.toThrow();
  expect(() => guard.rotation([], true)).toThrow();
  expect(() => guard.rotation([{ to: "codex", mode: "auto-review" }], false)).toThrow();
  for (const mode of ["auto", null, "full-access"]) {
    expect(() => guard.rotation([{ to: "codex", mode }], true)).toThrow();
    expect(() => guard.switched(mode, "workspace-write")).toThrow();
  }
  guard.rotation([{ to: "codex", mode: "auto-review" }], true);
  expect(() => guard.switched("auto-review", "read-only")).toThrow();
  guard.switched("auto-review", "workspace-write");
});

test("scratch HOME accepts only Mission's own records for leads of this run", () => {
  const home = mkdtempSync(join(tmpdir(), "scratch-"));
  const clean = () => cleanScratchHome(home, new Set(["probe"]), "ops/probe");
  try {
    expect(clean()).toBe(true);
    const dir = join(home, ".cache", "lead-budget");
    for (const name of ["turn-ended", "road-printed"]) mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, "turn-ended", "probe.json"), "1000 999\n");
    const file = join(dir, "road-printed", "probe.json");
    const row = { key: "ops/probe", at: 123, mark: "a".repeat(64), t: 999 };
    writeFileSync(file, JSON.stringify({ prints: [row] }) + "\n");
    expect(clean()).toBe(true);
    expect(cleanScratchHome(home, new Set(["another"]), "ops/probe")).toBe(false);
    expect(cleanScratchHome(home, new Set(["probe"]), "other/probe")).toBe(false);
    writeFileSync(file, "unexpected");
    expect(clean()).toBe(false);
    rmSync(file);
    writeFileSync(join(home, ".cache", "anything"), "unexpected");
    expect(clean()).toBe(false);
  } finally { rmSync(home, { recursive: true }); }
});
