import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { mcpTool, type Run } from "../cmds/mcp.ts";
import { serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { startPlugin } from "../server/plugin.ts";
import type { Call } from "../server/mission-link.ts";
import { runApp } from "./tinker/run-app.ts";
import { agents, buildWorld, fixtures, NOW, ROOT, STATE } from "./world.ts";
import { fakePort } from "./fake-paseo.ts";
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIVITY_TOOL, activityAsked, activityDeny, DOOR_TOOL, doorAsked, doorDeny, guardHook, KEYS_TOOL, keysAsked, keysDeny, leadGuardScript } from "../server/core/guard.ts";
import { compactScript, compactText } from "../server/core/hooks.ts";
import { guardHookSettings, isolatedOpen, leadHookSettings, quoteArg } from "../server/isolated.ts";

const bash = (command: string) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const EVENTS = [
  bash("paseo run --label role=lead --title x"), bash("paseo agent update a1 --label role=lead"), bash("ls -la"),
  bash("paseo terminal send-keys t1 y"), bash("PASEO_HOST=x paseo --host h terminal send-keys t1 y"), bash("mission terms --keys t1 y"),
  JSON.stringify({ tool_name: KEYS_TOOL, tool_input: { terminalId: "t1", keys: "y" } }), JSON.stringify({ tool_name: "Read" }), "not json", "",
  bash("paseo run 'look at x'"), bash("paseo run --label for=human 'a chat'"), JSON.stringify({ tool_name: DOOR_TOOL, tool_input: { initialPrompt: "x" } }), JSON.stringify({ tool_name: DOOR_TOOL, tool_input: { labels: { for: "human" } } }),
  JSON.stringify({ tool_name: ACTIVITY_TOOL, tool_input: { agentId: "a1", limit: 5 } }), JSON.stringify({ tool_name: "mcp__paseo__get_agent_status", tool_input: { agentId: "a1" } }),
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
      const want = guardHook(input) || (keysAsked(input) ? keysDeny() : activityAsked(input) ? activityDeny() : doorAsked(input) ? doorDeny() : "");
      expect(run.status).toBe(0);
      expect(run.stdout).toBe(want);
      if (want) denied++;
    }
    // two hand-made leads, two CLI keys and Paseo's tool; two agents started past Mission; one read of a whole chat
    expect(denied).toBe(8);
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
    expect(JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse[0].matcher).toBe("Bash|mcp__paseo__send_terminal_keys|mcp__paseo__create_agent|mcp__paseo__get_agent_activity");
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

test("crew: the previous full matcher without onFailure upgrades on reopen", () => {
  const f = fixture();
  try {
    const file = join(f.open([process.execPath]).env!.CLAUDE_CONFIG_DIR!, "settings.json"), before = JSON.parse(readFileSync(file, "utf8"));
    delete before.hooks.PreToolUse[0].hooks[0].onFailure;
    writeFileSync(file, JSON.stringify(before));
    f.open([process.execPath]);
    expect(JSON.parse(readFileSync(file, "utf8")).hooks.PreToolUse[0].hooks[0].onFailure).toBe("continue");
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
    // the matcher from before the crew door is Mission's own too, and the open puts the new one there
    writeFileSync(settings, hook([process.execPath, script].map(quoteArg).join(" ")));
    expect(() => f.open([process.execPath])).not.toThrow();
    expect(JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse[0].matcher).toBe("Bash|mcp__paseo__send_terminal_keys|mcp__paseo__create_agent|mcp__paseo__get_agent_activity");
    const home = join(config, ".."), words = quoteArg(process.execPath);
    writeFileSync(settings, JSON.stringify({ ...base, hooks: leadHookSettings(words, home, "Bash|mcp__paseo__send_terminal_keys") }));
    f.open([process.execPath]);
    expect(JSON.parse(readFileSync(settings, "utf8")).hooks).toEqual(leadHookSettings(words, home));
    writeFileSync(settings, JSON.stringify({ ...base, hooks: leadHookSettings(words, home, "Read") }));
    expect(() => f.open([process.execPath])).toThrow("hooks in .claude/settings.json");
    writeFileSync(settings, hook([process.execPath, script].map(quoteArg).join(" ")));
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

// Only the ordinary lead reads are stubbed here. Reporter coverage runs the installed shell below.
function fakeMission(dir: string) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "mission"), '#!/bin/sh\ncase "$1" in ledger|road|pin|rules) ;; *) exit 2;; esac\ncase "$2" in */broken) [ "$1" = ledger ] && exit 3;; esac\nprintf "%s of %s\\n\\n\\n" "$1" "$2"\n[ "$1" = road ] && [ "$2" = p/noroad ] && exit 1\nexit 0\n', { mode: 0o755 });
  return bin;
}
const fakeRun = (argv: string[]) => {
  if (argv[1].endsWith("/broken") && argv[0] === "ledger") return { code: 3, stdout: "" };
  return { code: argv[0] === "road" && argv[1] === "p/noroad" ? 1 : 0, stdout: `${argv[0]} of ${argv[1]}\n\n\n` };
};

test("the compaction script runs alone and tells a lead in a private home what an ordinary lead is told", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lead-compact-")));
  try {
    const script = join(dir, "mission-compact.cjs"), bin = fakeMission(dir);
    writeFileSync(script, compactScript());
    const run = (key?: string) => spawnSync(process.execPath, [script], { input: "{}", encoding: "utf8",
      env: { PATH: bin + ":/usr/bin:/bin", ...(key === undefined ? {} : { MISSION_KEY: key }) } });
    for (const key of ["p/s", "p/noroad"]) {
      const [p, s] = key.split("/"), out = run(key);
      expect(out.status).toBe(0);
      expect(out.stdout).toBe(await compactText(p, s, fakeRun));
      expect(out.stdout).toStartWith("Your context was just compacted.");
      expect(out.stdout).toContain(`ledger of ${key}\nBefore you act on a stream, run: mission ledger ${key} --verify`);
    }
    expect(run("p/s").stdout).toContain("compacted. The ledger is the source of truth for open work and the road, not the summary.\nroad of p/s\n\nledger of p/s\n");
    expect(run("p/s").stdout).toEndWith("Your mission rules (the summary can drop them):\nrules of p/s\n");
    // no mission, a key that is no mission, a ledger that fails, no mission command: nothing
    for (const key of [undefined, "", "p", "p/s/t", "p/ s", "p/broken"]) expect(run(key).stdout).toBe("");
    expect(spawnSync(process.execPath, [script], { encoding: "utf8", env: { PATH: "/nowhere", MISSION_KEY: "p/s" } }).stdout).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a Claude lead in a private home gets the compaction hook beside the guard, and a lead with the guard alone gets it on its next open", () => {
  const f = fixture();
  try {
    const runtime = [process.execPath, "--no-env-file"];
    const env = f.open(runtime).env!, config = env.CLAUDE_CONFIG_DIR!, settings = join(config, "settings.json");
    const home = env.HOME!, words = runtime.map(quoteArg).join(" ");
    const hooks = () => JSON.parse(readFileSync(settings, "utf8")).hooks;
    expect(hooks()).toEqual(leadHookSettings(words, home));
    // a guard that is late does not stop the work (crew-door)
    expect(hooks().PreToolUse[0].hooks[0]).toEqual({ type: "command", command: words + " " + quoteArg(join(config, "mission-guard.cjs")), timeout: 10, onFailure: "continue" });
    expect(hooks().SessionStart).toEqual([{ matcher: "compact", hooks: [{ type: "command", timeout: 90,
      command: words + " " + quoteArg(join(config, "mission-compact.cjs")) }] }]);
    expect(readFileSync(join(config, "mission-compact.cjs"), "utf8")).toBe(compactScript());
    expect(lstatSync(join(config, "mission-compact.cjs")).mode & 0o077).toBe(0);
    // the guard alone, as the last version wrote it
    const guardOnly = { ...JSON.parse(readFileSync(settings, "utf8")), hooks: guardHookSettings(words + " " + quoteArg(join(config, "mission-guard.cjs"))) };
    writeFileSync(settings, JSON.stringify(guardOnly));
    rmSync(join(config, "mission-compact.cjs"));
    f.open(runtime);
    expect(hooks()).toEqual(leadHookSettings(words, home));
    expect(readFileSync(join(config, "mission-compact.cjs"), "utf8")).toBe(compactScript());
    // Anything else in the compaction hook is refused.
    const good = leadHookSettings(words, home);
    for (const bad of [
      { ...good, SessionStart: [{ ...good.SessionStart[0], matcher: "startup|compact" }] },
      { ...good, SessionStart: [{ matcher: "compact", hooks: [{ ...good.SessionStart[0].hooks[0], command: words + " " + quoteArg(join(f.root, "x.cjs")) }] }] },
      { ...good, SessionStart: [{ matcher: "compact", hooks: [{ ...good.SessionStart[0].hooks[0], command: "'/bin/sh' " + quoteArg(join(config, "mission-compact.cjs")) }] }] },
      { ...good, SessionStart: [...good.SessionStart, ...good.SessionStart] },
      { ...good, Stop: good.SessionStart },
    ]) {
      const body = JSON.stringify({ ...guardOnly, hooks: bad });
      writeFileSync(settings, body);
      expect(() => f.open(runtime)).toThrow("hooks in .claude/settings.json");
      expect(readFileSync(settings, "utf8")).toBe(body);
    }
    // A link in place of the script is refused, never followed.
    writeFileSync(settings, JSON.stringify({ ...guardOnly, hooks: good }));
    const other = join(f.root, "other.cjs");
    writeFileSync(other, "keep");
    rmSync(join(config, "mission-compact.cjs"));
    symlinkSync(other, join(config, "mission-compact.cjs"));
    expect(() => f.open(runtime)).toThrow("private regular file for .claude/mission-compact.cjs");
    expect(readFileSync(other, "utf8")).toBe("keep");
  } finally { f.cleanup(); }
});

test("a Codex lead gets no compaction script", () => {
  const f = fixture("codex");
  try {
    const env = f.open([process.execPath]).env!;
    expect(lstatSync(join(env.HOME!, ".claude", "mission-compact.cjs"), { throwIfNoEntry: false })).toBeUndefined();
  } finally { f.cleanup(); }
});

test("a Claude lead is refused while a .mcp.json is above its checkout; a Codex lead and the checkout's own are fine", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.cwd, ".mcp.json"), "{}");
    expect(() => f.open()).not.toThrow();
    writeFileSync(join(f.root, ".mcp.json"), "{}");
    expect(() => f.open()).toThrow("Claude loads a .mcp.json above the checkout");
    rmSync(join(f.root, ".mcp.json"));
    // a .mcp.json that comes after the open: each launch refuses it too
    const wrap = f.open().wrap!;
    const run = () => spawnSync(wrap[0], [...wrap.slice(1), "/bin/echo", "launched"], { encoding: "utf8" });
    expect(run().stdout).toBe("launched\n");
    writeFileSync(join(f.root, ".mcp.json"), "{}");
    expect(run().status).toBe(78);
    expect(run().stderr).toContain("Claude loads a .mcp.json above the checkout");
    expect(run().stdout).toBe("");
    const codex = isolatedOpen({ agentId: "guard-lead", provider: "codex", cwd: f.cwd } as Parameters<typeof isolatedOpen>[0], join(f.root, "private"), undefined, false);
    expect(codex.wrap).not.toContain("mission-mcp-guard");
  } finally { f.cleanup(); }
});

for (const linked of [false, true]) {
  test(`the private ${linked ? "linked" : "local"} shell reads its reporter's board at open and after compact, never in a check`, async () => {
    buildWorld();
    const { rep, l0 } = agents(fixtures());
    const root = mkdtempSync(join(realpathSync(tmpdir()), "private-"));
    const paseo = async () => fakePort(STATE, NOW);
    const hooks: Record<string, Function> = {}, handlers: Record<string, Function> = {};
    const stop = startPlugin({
      addHook(name, fn) { hooks[name] = fn; return () => {}; },
      handle: ((spec: { name: string }, fn: Function) => { handlers[spec.name] = fn; }) as any,
    }, { HOME: join(ROOT, "home"), MISSION_CONFIG: join(ROOT, "config.json"),
      MISSION_SOCKET: join(root, "sock"), MISSION_ISOLATED_ROOT: root },
    async () => ({ port: await paseo(), double: false, alive: () => true, close: async () => {} }));
    const run: Run = async (args, _, env) => {
      const r = await runApp({ argv: args, agent: env!.PASEO_AGENT_ID }, NOW, { far: { mission: env!.MISSION_FAR_MISSION! } });
      return { code: r.code, out: r.stdout, err: r.stderr };
    };
    const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
    const tokens = tokenStore(join(root, "test.json"));
    const home = await serveLeadMcp({ tokens, scope });
    const abort = new AbortController();
    try {
      for (const lead of [l0, rep]) {
        const agent = lead.id, binding = { agentId: agent, mission: "alpha/" + lead.labels.mission, plugin: "mission", serverId: "b" };
        if (linked) {
          tokens.mint(binding);
          await handlers["mission.link"]({ agent }, { signal: abort.signal, push: async (call: Call) => {
            const result = await home.linked(binding, call);
            await handlers["mission.reply"]({ agent, id: call.id, result });
          } });
          for (const input of [{ project: "beta" }, { project: "alpha", mark: true }, {}, ...(lead === l0 ? [{ project: "alpha" }] : [])]) {
            expect((await home.linked(binding, { id: crypto.randomUUID(), tool: "mission_board", input })).isError).toBe(true);
          }
        }
        const request = { agentId: agent, provider: "claude", cwd: lead.cwd, workspaceId: lead.workspaceId,
          labels: { ...lead.labels, ...(linked ? { missionLink: "home" } : {}) }, purpose: "interactive", reason: "create" };
        const clean = await hooks["agent.open.before"]({ request }, { paseo: {} });
        const shell = async (...argv: string[]) => {
          const p = Bun.spawn([...clean.wrap, ...argv], { cwd: lead.cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
          const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
          return { code, out, err };
        };
        const board = await shell("mission", "board", "alpha");
        if (lead === l0) { expect(board.code).toBe(1); expect(board.err).toContain("board runs at home only"); continue; }
        for (const args of [[], ["beta"], ["alpha", "--mark"], ["--all"]]) {
          expect((await shell("mission", "board", ...args)).code).not.toBe(0);
        }
        expect((await shell("mission", "news", "alpha", "--mark")).code).not.toBe(0);
        const check = await shell("/usr/bin/env", "MISSION_IN_CHECK=1", "mission", "board", "alpha");
        expect(check.code).toBe(1);
        expect(check.out).toBe("");
        expect(check.err).toContain("board outside this isolated shell");
        const compact = await shell(process.execPath, "--no-env-file", join(clean.env.CLAUDE_CONFIG_DIR, "mission-compact.cjs"));
        for (const r of [board, compact]) {
          expect(r.code).toBe(0);
          expect(r.out).toContain("alpha · board ·");
          expect(r.out).toContain("alpha/" + l0.labels.mission);
          expect(r.out).not.toContain("beta/");
        }
      }
    } finally {
      abort.abort(); stop(); await home.close(); await scope.close(); rmSync(root, { recursive: true, force: true });
    }
  });
}
