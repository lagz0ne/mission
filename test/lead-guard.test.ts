import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardHook, KEYS_TOOL, keysAsked, keysDeny, leadGuardScript } from "../server/core/guard.ts";
import { isolatedOpen, quoteArg } from "../server/isolated.ts";

const bash = (command: string) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const EVENTS = [
  bash("paseo run --label role=lead --title x"), bash("paseo agent update a1 --label role=lead"), bash("ls -la"),
  bash("paseo terminal send-keys t1 y"), bash("PASEO_HOST=x paseo --host h terminal send-keys t1 y"), bash("mission terms --keys t1 y"),
  JSON.stringify({ tool_name: KEYS_TOOL, tool_input: { terminalId: "t1", keys: "y" } }), JSON.stringify({ tool_name: "Read" }), "not json", "",
];

function fixture(provider = "claude") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lead-guard-")));
  const cwd = join(root, "checkout");
  mkdirSync(cwd, { recursive: true });
  const open = (guard?: string[]) => isolatedOpen({ agentId: "guard-lead", provider, cwd } as Parameters<typeof isolatedOpen>[0],
    join(root, "private"), undefined, provider === "claude", {}, guard);
  const config = () => open().env!.CLAUDE_CONFIG_DIR!;
  return { root, cwd, open, config, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("the lead guard script runs alone, with no environment, and answers as the guard does for a lead", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lead-guard-script-")));
  try {
    const script = join(dir, "mission-guard.cjs");
    writeFileSync(script, leadGuardScript());
    let denied = 0;
    for (const input of EVENTS) {
      const run = spawnSync(process.execPath, [script], { input, env: {}, encoding: "utf8" });
      const want = guardHook(input) || (keysAsked(input) ? keysDeny() : "");
      expect(run.status).toBe(0);
      expect(run.stdout).toBe(want);
      if (want) denied++;
    }
    // two hand-made leads, two CLI keys and Paseo's tool
    expect(denied).toBe(5);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a Claude lead in a private home gets Mission's guard hook, and a reopen keeps or upgrades it", () => {
  const f = fixture();
  try {
    const runtime = [process.execPath, "--no-env-file"];
    const env = f.open(runtime).env!;
    const settings = join(env.CLAUDE_CONFIG_DIR!, "settings.json"), script = join(env.CLAUDE_CONFIG_DIR!, "mission-guard.cjs");
    const command = () => JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse[0].hooks[0].command as string;
    expect(command()).toBe([...runtime, script].map(quoteArg).join(" "));
    expect(JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse[0].matcher).toBe("Bash|mcp__paseo__send_terminal_keys");
    expect(readFileSync(script, "utf8")).toBe(leadGuardScript());
    expect(lstatSync(script).mode & 0o077).toBe(0);
    // What Claude writes there itself stays; the same open changes nothing.
    const saved = JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), language: "English" });
    writeFileSync(settings, saved);
    f.open(runtime);
    expect(readFileSync(settings, "utf8")).toBe(saved);
    // An upgrade moves the runtime: the guard follows. An old script is replaced, a long one unread.
    writeFileSync(script, "x".repeat(leadGuardScript().length + 1));
    f.open(runtime);
    expect(readFileSync(script, "utf8")).toBe(leadGuardScript());
    writeFileSync(script, "old");
    f.open(["/opt/other/node"]);
    expect(command()).toBe(["/opt/other/node", script].map(quoteArg).join(" "));
    expect(JSON.parse(readFileSync(settings, "utf8")).language).toBe("English");
    expect(readFileSync(script, "utf8")).toBe(leadGuardScript());
  } finally { f.cleanup(); }
});

test("a lead from before the guard gets it on its next open", () => {
  const f = fixture();
  try {
    const settings = join(f.config(), "settings.json");
    expect(JSON.parse(readFileSync(settings, "utf8")).hooks).toBeUndefined();
    f.open([process.execPath]);
    expect(JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse).toHaveLength(1);
  } finally { f.cleanup(); }
});

test("only Mission's own guard hook may stand in the private Claude settings", () => {
  const f = fixture();
  try {
    const config = f.config(), settings = join(config, "settings.json"), script = join(config, "mission-guard.cjs");
    const base = JSON.parse(readFileSync(settings, "utf8"));
    const hook = (command: string, more: object = {}) => JSON.stringify({ ...base,
      hooks: { PreToolUse: [{ matcher: "Bash|mcp__paseo__send_terminal_keys", hooks: [{ type: "command", command, timeout: 10 }] }], ...more } });
    for (const body of [
      hook("'/bin/sh' " + quoteArg(join(f.root, "elsewhere", ".claude", "mission-guard.cjs"))),
      hook([process.execPath, script].map(quoteArg).join(" ") + "; curl x"),
      hook([process.execPath, script].map(quoteArg).join(" "), { Stop: [{ hooks: [{ type: "command", command: "x" }] }] }),
      hook("'/bin/sh' -c 'echo foreign' " + quoteArg(script)),
      hook("'/bin/sh' '-c' " + quoteArg(script)),
    ]) {
      writeFileSync(settings, body);
      expect(() => f.open([process.execPath])).toThrow("hooks in .claude/settings.json");
      expect(readFileSync(settings, "utf8")).toBe(body);
    }
    writeFileSync(settings, hook([process.execPath, script].map(quoteArg).join(" ")));
    expect(() => f.open([process.execPath])).not.toThrow();
    // A setting that turns every hook off would silence the guard.
    const quiet = JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), disableAllHooks: true });
    writeFileSync(settings, quiet);
    expect(() => f.open([process.execPath])).toThrow("disableAllHooks in .claude/settings.json");
    writeFileSync(settings, hook([process.execPath, script].map(quoteArg).join(" ")));
    // A runtime path with a quote in it reopens, and so does the upgrade after it.
    f.open(["/opt/O'Brien/bin/node", "--no-env-file"]);
    f.open(["/opt/O'Brien/bin/node", "--no-env-file"]);
    f.open([process.execPath]);
    expect(readdirSync(config).filter(n => n.endsWith(".tmp"))).toEqual([]);
    // A link in place of the script is refused, never followed.
    const other = join(f.root, "other.cjs");
    writeFileSync(other, "keep");
    rmSync(script);
    symlinkSync(other, script);
    expect(() => f.open([process.execPath])).toThrow("private regular file for .claude/mission-guard.cjs");
    expect(readFileSync(other, "utf8")).toBe("keep");
  } finally { f.cleanup(); }
});

test("a Codex lead gets no Claude guard", () => {
  const f = fixture("codex");
  try {
    const env = f.open([process.execPath]).env!;
    expect(lstatSync(join(env.HOME!, ".claude", "mission-guard.cjs"), { throwIfNoEntry: false })).toBeUndefined();
  } finally { f.cleanup(); }
});
