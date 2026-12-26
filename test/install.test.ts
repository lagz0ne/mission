// mission-setup: the launchers and the hooks in the settings of Claude Code. Every run here is on made-up files in a
// folder of its own; no settings and no bin folder of this machine is read or written.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, openSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountRows, accountSettings, checkoutFor, hookListFile, hookRows, launcherText, mergeHooks, missionPluginIn, oldClaude, readHookList, setup, undoHooks, wantedHooks } from "../bin/setup-lib.ts";
import { buildWorld, fixtures, ROOT } from "./world.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-setup-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const REPO = join(import.meta.dir, ".."), NOW = new Date("2026-12-01T04:00:00Z");
let n = 0;
const fresh = (): { bin: string; settings: string; home: string } => { const home = join(dir, "h" + ++n); mkdirSync(join(home, "claude"), { recursive: true }); return { home, bin: join(home, "bin"), settings: join(home, "claude", "settings.json") }; };
// settings as a machine with the bash tools has them: hooks of other tools beside the three bash lead hooks
const OLD = {
  model: "a-model", permissions: { allow: ["Bash(ls:*)"] },
  hooks: {
    PreToolUse: [{ matcher: "Read|Bash", hooks: [{ type: "command", command: "/usr/bin/node /opt/tools/gate.mjs", timeout: 10 }] }, { matcher: "Bash", hooks: [{ type: "command", command: "/opt/tools/mission-guard.sh" }] }],
    Stop: [{ hooks: [{ type: "command", command: "/usr/bin/node-24 /opt/tools/lead-budget.mjs", timeout: 20 }, { type: "command", command: "/opt/tools/other.sh" }] }, { hooks: [{ type: "command", command: "/opt/tools/effort.sh", timeout: 10 }] }],
    SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: "/opt/tools/lead-ledger.sh" }] }],
    Notification: [{ hooks: [{ type: "command", command: "/opt/tools/notify.sh" }] }],
  },
  env: { A: "1" },
};
const [GATE, GUARD_SH, BUDGET, OTHER, EFFORT, LEDGER_SH, NOTIFY] = ["/usr/bin/node /opt/tools/gate.mjs", "/opt/tools/mission-guard.sh", "/usr/bin/node-24 /opt/tools/lead-budget.mjs", "/opt/tools/other.sh", "/opt/tools/effort.sh", "/opt/tools/lead-ledger.sh", "/opt/tools/notify.sh"];
const commands = (s: any): string[] => Object.values(s.hooks ?? {}).flatMap((groups: any) => groups.flatMap((g: any) => g.hooks.map((h: any) => h.command)));
const one = (command: string, event = "Stop") => ({ hooks: { [event]: [{ hooks: [{ type: "command", command }] }] } });

describe("the hooks in the settings of Claude Code", () => {
  test("the guard, the compact hook, the Stop hook and the prompt hook go in; each other key and hook stays; the bash hooks stay and are reported", () => {
    const { settings, notes } = mergeHooks(OLD, wantedHooks("/b/mission-hook"));
    expect({ ...settings, hooks: undefined }).toEqual({ ...OLD, hooks: undefined });
    expect(Object.keys(settings)).toEqual(Object.keys(OLD));
    expect(Object.keys(settings.hooks)).toEqual([...Object.keys(OLD.hooks), "UserPromptSubmit"]);
    expect(commands(settings)).toEqual([GATE, GUARD_SH, "'/b/mission-hook' guard", BUDGET, OTHER, EFFORT, "'/b/mission-hook' stop", LEDGER_SH, "'/b/mission-hook' session-start", NOTIFY, "'/b/mission-hook' prompt"]);
    // a lead's held mail goes with its next turn (quiet-mail)
    expect(settings.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: "command", command: "'/b/mission-hook' prompt", timeout: 10 }] }]);
    expect(settings.hooks.PreToolUse.at(-1)).toEqual({ matcher: "Bash|mcp__paseo__send_terminal_keys|mcp__paseo__create_agent|mcp__paseo__get_agent_activity", hooks: [{ type: "command", command: "'/b/mission-hook' guard", timeout: 10, onFailure: "continue" }] });
    expect(settings.hooks.SessionStart.at(-1)).toEqual({ matcher: "compact", hooks: [{ type: "command", command: "'/b/mission-hook' session-start", timeout: 90 }] });
    // the Stop hook goes in after the Stop hooks of other tools, in a group of its own (the goal loop: mission/mediator-2 12-21)
    expect(settings.hooks.Stop).toEqual([...OLD.hooks.Stop, { hooks: [{ type: "command", command: "'/b/mission-hook' stop", timeout: 30 }] }]);
    expect(notes.length).toBe(3);
    expect(notes.every((t) => t.includes("--replace-bash"))).toBe(true);
    expect(JSON.stringify(OLD)).not.toContain("mission-hook");  // what came in is not changed
  });
  test("a second run changes nothing, also when a hook of another tool was put after ours; a run from another folder moves the hooks, it does not double them", () => {
    const once = mergeHooks(OLD, wantedHooks("/b/mission-hook")).settings;
    expect(mergeHooks(once, wantedHooks("/b/mission-hook")).settings).toEqual(once);
    const later = structuredClone(once);
    later.hooks.PreToolUse.push({ matcher: "Bash", hooks: [{ type: "command", command: "/opt/tools/late.sh" }] });
    expect(mergeHooks(later, wantedHooks("/b/mission-hook")).settings).toEqual(later);
    const moved = mergeHooks(once, wantedHooks("/c d/mission-hook")).settings;
    expect(commands(moved).filter((c) => c.includes("mission-hook"))).toEqual(["'/c d/mission-hook' guard", "'/c d/mission-hook' stop", "'/c d/mission-hook' session-start", "'/c d/mission-hook' prompt"]);
  });
  test("a hook of ours in an old form is put right, not doubled: with words after it, with another timeout, or the Stop hook of an older setup", () => {
    const old = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "'/b/mission-hook' guard 2>/dev/null", timeout: 10 }] }], SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: "'/b/mission-hook' session-start", timeout: 60 }] }],
      Stop: [{ hooks: [{ type: "command", command: "'/b/mission-hook' stop", timeout: 20 }, { type: "command", command: OTHER }] }] } };
    // a guard that does not say what to do when it is late (crew-door)
    const quiet = mergeHooks({}, wantedHooks("/b/mission-hook")).settings, whole = structuredClone(quiet);
    delete quiet.hooks.PreToolUse[0].hooks[0].onFailure;
    expect(mergeHooks(quiet, wantedHooks("/b/mission-hook")).settings).toEqual(whole);
    const got = mergeHooks(old, wantedHooks("/b/mission-hook")).settings;
    expect(commands(got)).toEqual(["'/b/mission-hook' guard", "'/b/mission-hook' session-start", OTHER, "'/b/mission-hook' stop", "'/b/mission-hook' prompt"]);
    expect(got.hooks.SessionStart[0].hooks[0].timeout).toBe(90);
    expect(got.hooks.Stop.at(-1)).toEqual({ hooks: [{ type: "command", command: "'/b/mission-hook' stop", timeout: 30 }] });
    // a setup that is told to leave the Stop hook out takes the old one out, and leaves the hook beside it
    expect(commands(mergeHooks(old, wantedHooks("/b/mission-hook", false)).settings)).toEqual(["'/b/mission-hook' guard", "'/b/mission-hook' session-start", OTHER, "'/b/mission-hook' prompt"]);
  });
  test("--replace-bash takes the three bash hooks out and nothing else; a group left empty goes too", () => {
    const { settings, notes } = mergeHooks(OLD, wantedHooks("/b/mission-hook"), { replaceBash: true });
    expect(commands(settings)).toEqual([GATE, "'/b/mission-hook' guard", OTHER, EFFORT, "'/b/mission-hook' stop", "'/b/mission-hook' session-start", NOTIFY, "'/b/mission-hook' prompt"]);
    expect(settings.hooks.PreToolUse.length).toBe(2);
    expect(settings.hooks.Stop[0]).toEqual({ hooks: [{ type: "command", command: OTHER }] });
    expect(notes.map((t) => t.split(": ")[0])).toEqual(["took out the bash hook", "took out the bash hook", "took out the bash hook"]);
  });
  test("a bash hook is known in the forms people write it; a hook that only names one is left, and said", () => {
    for (const cmd of ["~/.local/bin/lead-budget.mjs", "node ~/.local/bin/lead-budget.mjs 2>/dev/null", "/usr/bin/node-24 '/a b/lead-budget.mjs'", "~/.local/bin/mission-guard.sh || true", 'bash "$HOME/.local/bin/lead-ledger.sh"']) {
      const r = mergeHooks(one(cmd), wantedHooks("/b/mission-hook"), { replaceBash: true });
      expect({ cmd, left: commands(r.settings).includes(cmd), notes: r.notes }).toEqual({ cmd, left: false, notes: ["took out the bash hook"] });
    }
    for (const cmd of ["cat /x/lead-ledger.sh", "echo mission-guard.sh", "bash -c 'x; ~/bin/lead-budget.mjs'"]) {
      const r = mergeHooks(one(cmd), wantedHooks("/b/mission-hook"), { replaceBash: true });
      expect({ cmd, left: commands(r.settings).includes(cmd), said: r.notes.some((t) => t.startsWith("left as it is, look at it by hand") && !t.includes(cmd)) }).toEqual({ cmd, left: true, said: true });
    }
    // a hook that only says our name is not ours
    for (const cmd of ["echo mission-hook stop", "/opt/x/mission-hook-2 stop", "mission-hook", "/opt/x/mission-hook other"]) expect(commands(mergeHooks(one(cmd), wantedHooks("/b/mission-hook"), { remove: true }).settings)).toEqual([cmd]);
  });
  test("--remove takes out only what the setup put in", () => {
    const withOurs = mergeHooks(OLD, wantedHooks("/b/mission-hook")).settings;
    const back = mergeHooks(withOurs, wantedHooks("/b/mission-hook"), { remove: true });
    expect(back.settings).toEqual(OLD);
    expect(back.notes).toEqual([]);
    expect(mergeHooks({ hooks: mergeHooks({}, wantedHooks("/b/mission-hook")).settings.hooks }, wantedHooks("/x/mission-hook"), { remove: true }).settings).toEqual({});
  });
  test("settings with no hooks, and settings that are not what hooks look like", () => {
    expect(commands(mergeHooks({ model: "m" }, wantedHooks("/b/mission-hook")).settings)).toEqual(["'/b/mission-hook' guard", "'/b/mission-hook' session-start", "'/b/mission-hook' stop", "'/b/mission-hook' prompt"]);
    for (const bad of [null, [], "x", { hooks: [] }, { hooks: "x" }, { hooks: { Stop: {} } }, { hooks: { Stop: [null] } }, { hooks: { PreToolUse: [{ matcher: "Bash" }] } }]) expect(() => mergeHooks(bad, wantedHooks("/b/mission-hook"))).toThrow();
  });
});

describe("mission-setup on files", () => {
  test("first run: launchers, a copy of the settings, the hooks; second run: nothing to do", () => {
    const f = fresh(), text = JSON.stringify(OLD, null, 4) + "\n";
    // chmod, not a mode at write: the umask cuts that one (077 leaves 0600)
    writeFileSync(f.settings, text);
    chmodSync(f.settings, 0o640);
    const r = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: NOW });
    expect(r.code).toBe(0);
    expect(readFileSync(f.settings + ".bak-20261201-040000", "utf8")).toBe(text);
    const after = readFileSync(f.settings, "utf8");
    expect(JSON.parse(after)).toEqual(mergeHooks(OLD, wantedHooks(join(f.bin, "mission-hook"))).settings);
    expect(after.startsWith('{\n    "model"')).toBe(true);  // its own indent
    expect(after.endsWith("}\n")).toBe(true);
    expect(statSync(f.settings).mode & 0o777).toBe(0o640);
    for (const name of ["mission", "mission-hook"]) expect(statSync(join(f.bin, name)).mode & 0o777).toBe(0o755);
    expect(r.lines.some((l) => l.includes("--replace-bash"))).toBe(true);
    const again = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: new Date("2026-12-02T04:00:00Z") });
    expect(again.lines.filter((l) => !l.includes("bash hook"))).toEqual([`the launcher ${join(f.bin, "mission")} is up to date`, `the launcher ${join(f.bin, "mission-hook")} is up to date`, `the hooks in ${f.settings} are up to date`]);
    expect(readFileSync(f.settings, "utf8")).toBe(after);
    expect(readdirSync(join(f.home, "claude")).sort()).toEqual(["settings.json", "settings.json.bak-20261201-040000"]);
  });
  test("a strict umask (077) cuts no mode: the settings keep theirs, the launchers run for all", () => {
    const f = fresh(), was = process.umask(0o077);
    try {
      writeFileSync(f.settings, JSON.stringify(OLD));
      chmodSync(f.settings, 0o640);
      expect(setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: NOW }).code).toBe(0);
      expect(statSync(f.settings).mode & 0o777).toBe(0o640);
      for (const name of ["mission", "mission-hook"]) expect(statSync(join(f.bin, name)).mode & 0o777).toBe(0o755);
    } finally { process.umask(was); }
  });
  test("two changes in one second: the second copy gets a name of its own, the first copy stays", () => {
    const f = fresh(), text = JSON.stringify(OLD);
    writeFileSync(f.settings, text);
    setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: NOW });
    const mid = readFileSync(f.settings, "utf8");
    setup({ checkout: REPO, binDir: f.bin, settings: f.settings, replaceBash: true, now: NOW });
    expect(readFileSync(f.settings + ".bak-20261201-040000", "utf8")).toBe(text);
    expect(readFileSync(f.settings + ".bak-20261201-040000-2", "utf8")).toBe(mid);
  });
  test("no settings file yet: it is made, for the user only, with no copy; settings that are not JSON: nothing is touched", () => {
    const f = fresh();
    expect(setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: NOW }).code).toBe(0);
    expect(commands(JSON.parse(readFileSync(f.settings, "utf8"))).length).toBe(4);
    expect(statSync(f.settings).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(f.home, "claude"))).toEqual(["settings.json"]);
    const g = fresh();
    writeFileSync(g.settings, '{ "model": ');
    const r = setup({ checkout: REPO, binDir: g.bin, settings: g.settings, launchers: false, now: NOW });
    expect({ code: r.code, said: r.lines[0].startsWith("NOT changed: ") }).toEqual({ code: 1, said: true });
    expect(readFileSync(g.settings, "utf8")).toBe('{ "model": ');
    expect(readdirSync(join(g.home, "claude"))).toEqual(["settings.json"]);
  });
  // root reads each file, so the case cannot be made as root
  test.skipIf(process.getuid?.() === 0)("settings that cannot be read are never written over", () => {
    const f = fresh();
    writeFileSync(f.settings, JSON.stringify(OLD));
    chmodSync(f.settings, 0o000);
    const r = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, launchers: false, now: NOW });
    chmodSync(f.settings, 0o600);
    expect({ code: r.code, said: r.lines[0].includes("cannot be read") }).toEqual({ code: 1, said: true });
    expect(readFileSync(f.settings, "utf8")).toBe(JSON.stringify(OLD));
    expect(readdirSync(join(f.home, "claude"))).toEqual(["settings.json"]);
  });
  test("settings that are a link stay a link, and the file behind it gets the hooks; a link to nothing is refused", () => {
    const f = fresh(), real = join(f.home, "dotfiles", "claude-settings.json");
    mkdirSync(join(f.home, "dotfiles"));
    writeFileSync(real, JSON.stringify(OLD, null, 2) + "\n");
    symlinkSync(real, f.settings);
    expect(setup({ checkout: REPO, binDir: f.bin, settings: f.settings, launchers: false, now: NOW }).code).toBe(0);
    expect(lstatSync(f.settings).isSymbolicLink()).toBe(true);
    expect(commands(JSON.parse(readFileSync(real, "utf8"))).filter((c) => c.includes("mission-hook")).length).toBe(4);
    expect(JSON.parse(readFileSync(f.settings + ".bak-20261201-040000", "utf8"))).toEqual(OLD);
    expect(readdirSync(join(f.home, "dotfiles"))).toEqual(["claude-settings.json"]);
    const g = fresh();
    symlinkSync(join(g.home, "nowhere.json"), g.settings);
    const r = setup({ checkout: REPO, binDir: g.bin, settings: g.settings, launchers: false, now: NOW });
    expect({ code: r.code, said: r.lines[0].includes("a link to a file that is not there") }).toEqual({ code: 1, said: true });
    expect(lstatSync(g.settings).isSymbolicLink()).toBe(true);
    expect(existsSync(join(g.home, "nowhere.json"))).toBe(false);
  });
  test("a mission in the bin folder that is not a launcher stays, until --replace-bash moves it aside", () => {
    const f = fresh();
    mkdirSync(f.bin, { recursive: true });
    writeFileSync(join(f.bin, "mission"), "#!/bin/bash\necho the bash CLI\n");
    chmodSync(join(f.bin, "mission"), 0o755);
    const r = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, hooks: false, now: NOW });
    expect(r.code).toBe(1);
    expect(r.lines[0]).toContain("NOT written");
    expect(readFileSync(join(f.bin, "mission"), "utf8")).toBe("#!/bin/bash\necho the bash CLI\n");
    expect(existsSync(join(f.bin, "mission-hook"))).toBe(true);
    const r2 = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, hooks: false, replaceBash: true, now: NOW });
    expect(r2.code).toBe(0);
    expect(readFileSync(join(f.bin, "mission.before-setup-20261201-040000"), "utf8")).toBe("#!/bin/bash\necho the bash CLI\n");
    expect(statSync(join(f.bin, "mission.before-setup-20261201-040000")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(f.bin, "mission"), "utf8")).toBe(launcherText("mission", REPO));
  });
  test("--dry-run says what it would do and writes nothing; --remove takes out the launchers and the hooks, and leaves a file that is not its own", () => {
    const f = fresh(), text = JSON.stringify(OLD, null, 2);
    writeFileSync(f.settings, text);
    const dry = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, dryRun: true, now: NOW });
    expect(dry.lines.filter((l) => l.startsWith("would: ")).length).toBe(4);
    expect(existsSync(f.bin)).toBe(false);
    expect(readdirSync(join(f.home, "claude"))).toEqual(["settings.json"]);
    setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: NOW });
    expect(readFileSync(f.settings, "utf8").endsWith("}")).toBe(true);  // no line end before, none after
    writeFileSync(join(f.bin, "other"), "x");
    const gone = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, remove: true, now: new Date("2026-12-03T04:00:00Z") });
    expect(gone.code).toBe(0);
    expect(readdirSync(f.bin)).toEqual(["other"]);
    expect(JSON.parse(readFileSync(f.settings, "utf8"))).toEqual(OLD);
  });
});

describe("the launchers", () => {
  // no daemon of this machine is named here
  const env = (): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off", MISSION_NOW: "1796097600" });
  test("a plugin that Paseo keeps is found again after an update gave its folder a new name", () => {
    buildWorld();
    const f = fresh(), plugins = join(f.home, "paseo", "plugins", "mission"), key = "alpha/" + fixtures().missions.alpha[0];
    mkdirSync(join(plugins, "id-one"), { recursive: true });
    symlinkSync(REPO, join(plugins, "id-one", "checkout"));
    expect(setup({ checkout: join(plugins, "id-one", "checkout"), binDir: f.bin, settings: f.settings, now: NOW }).code).toBe(0);
    expect(readFileSync(join(f.bin, "mission"), "utf8")).toContain(`for d in '${plugins}'/*/checkout/bin; do`);
    const want = spawnSync(join(REPO, "bin", "mission"), ["rules", key], { encoding: "utf8", env: env() });
    const run = () => spawnSync(join(f.bin, "mission"), ["rules", key], { encoding: "utf8", env: env() });
    expect(want.stdout.length).toBeGreaterThan(200);
    expect({ stdout: run().stdout, code: run().status }).toEqual({ stdout: want.stdout, code: 0 });
    renameSync(join(plugins, "id-one"), join(plugins, "id-two"));
    expect({ stdout: run().stdout, code: run().status }).toEqual({ stdout: want.stdout, code: 0 });
    // the hook through its launcher, as the settings name it
    const guard = JSON.parse(readFileSync(f.settings, "utf8")).hooks.PreToolUse[0].hooks[0].command;
    const deny = spawnSync("sh", ["-c", guard], { input: JSON.stringify({ tool_input: { command: "paseo run --label role=lead x" } }), encoding: "utf8", env: env() });
    expect(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    // the plugin is gone: the command says so, the hook says nothing and lets the session go on
    rmSync(join(plugins, "id-two"), { recursive: true });
    const none = run();
    expect({ code: none.status, said: none.stderr.includes("no plugin at " + plugins) }).toEqual({ code: 127, said: true });
    const quiet = spawnSync("sh", ["-c", guard], { input: "{}", encoding: "utf8", env: env() });
    expect({ stdout: quiet.stdout, stderr: quiet.stderr, code: quiet.status }).toEqual({ stdout: "", stderr: "", code: 0 });
  }, 60_000);
  test("an update left two folders: the launcher takes the newest; a folder with no bin yet is passed by", () => {
    const f = fresh(), plugins = join(f.home, "paseo", "plugins", "mission");
    const make = (id: string, says: string | null, at: number) => {
      mkdirSync(join(plugins, id, "checkout", "bin"), { recursive: true });
      if (says !== null) writeFileSync(join(plugins, id, "checkout", "bin", "mission.ts"), `console.log("${says}");\n`);
      utimesSync(join(plugins, id, "checkout", "bin"), at, at);
    };
    make("b-old", "old", 1000); make("a-new", "new", 2000); make("c-half", null, 3000);
    setup({ checkout: join(plugins, "b-old", "checkout"), binDir: f.bin, settings: f.settings, hooks: false, now: NOW });
    const r = spawnSync(join(f.bin, "mission"), [], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
    expect({ stdout: r.stdout, code: r.status }).toEqual({ stdout: "new\n", code: 0 });
  });
  test("a checkout that Paseo does not keep is named as it is, also with a sign of the shell in its path", () => {
    expect(launcherText("mission", "/src/mission")).toContain("for d in '/src/mission/bin'; do");
    expect(launcherText("mission", "/src/it's here/mission")).toContain("for d in '/src/it'\\''s here/mission/bin'; do");
    expect(launcherText("mission-hook", "/p/plugins/mission-test/abc/checkout")).toContain("for d in '/p/plugins/mission-test'/*/checkout/bin; do");
    const odd = join(dir, "it's $HOME", "clone");
    mkdirSync(join(odd, "bin"), { recursive: true });
    writeFileSync(join(odd, "bin", "mission.ts"), 'console.log("ran " + process.argv.slice(2).join(","));\n');
    const f = fresh();
    setup({ checkout: odd, binDir: f.bin, settings: f.settings, hooks: false, now: NOW });
    const r = spawnSync(join(f.bin, "mission"), ["a b", "c"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
    expect({ stdout: r.stdout, code: r.status }).toEqual({ stdout: "ran a b,c\n", code: 0 });
  });
  test("a caller with no bun on its PATH: the launcher knows where bun is; a hook with nothing to run it says nothing", () => {
    const f = fresh(), co = join(f.home, "clone");
    mkdirSync(join(co, "bin"), { recursive: true });
    for (const name of ["mission", "mission-hook"]) writeFileSync(join(co, "bin", name + ".ts"), 'console.log("ran with " + (typeof Bun !== "undefined" ? "bun" : "node"));\n');
    // a PATH with sh and its tools, and no bun and no node
    const bare = join(f.home, "bare");
    mkdirSync(bare);
    setup({ checkout: co, binDir: f.bin, settings: f.settings, hooks: false, bun: process.execPath, now: NOW });
    const withBun = spawnSync("/bin/sh", [join(f.bin, "mission")], { encoding: "utf8", env: { PATH: bare } });
    expect({ stdout: withBun.stdout, code: withBun.status }).toEqual({ stdout: "ran with bun\n", code: 0 });
    setup({ checkout: co, binDir: f.bin, settings: f.settings, hooks: false, bun: join(f.home, "no-bun-here"), now: NOW });
    const hook = spawnSync("/bin/sh", [join(f.bin, "mission-hook"), "guard"], { input: "{}", encoding: "utf8", env: { PATH: bare } });
    expect({ stdout: hook.stdout, stderr: hook.stderr, code: hook.status }).toEqual({ stdout: "", stderr: "", code: 0 });
  });
  test("the command mission-setup itself: on made-up files, and it refuses what it does not know", () => {
    const f = fresh(), bin = join(REPO, "bin", "mission-setup"), e = {
      PATH: process.env.PATH ?? "", HOME: f.home, MISSION_CONFIG: join(f.home, "config.json"), MISSION_LEDGER_DIR: join(f.home, "ledger"),
      PASEO_HOME: join(f.home, "paseo"), CLAUDE_CONFIG_DIR: join(f.home, ".claude"),
    };
    const r = spawnSync(bin, ["--bin-dir", f.bin, "--settings", f.settings], { encoding: "utf8", env: e });
    expect({ code: r.status, err: r.stderr }).toEqual({ code: 0, err: "" });
    expect(r.stdout).toContain("no config file yet");
    expect(commands(JSON.parse(readFileSync(f.settings, "utf8"))).length).toBe(4);  // the guard, the compact hook, the Stop hook and the prompt hook
    const launcher = readFileSync(join(f.bin, "mission"), "utf8");
    expect(launcher).toContain(`for d in '${join(REPO, "bin")}'; do`);
    expect(launcher).toMatch(/if \[ -x '[^']*bun[^']*' \]; then exec/);
    const bad = spawnSync(bin, ["--settings"], { encoding: "utf8", env: e }), odd = spawnSync(bin, ["--force"], { encoding: "utf8", env: e });
    // a flag is not taken for the name of a file
    const eaten = spawnSync(bin, ["--settings", "--remove"], { encoding: "utf8", env: e, cwd: f.home });
    expect([bad.status, odd.status, eaten.status]).toEqual([2, 2, 2]);
    expect(odd.stderr).toContain("unknown: --force");
    expect(existsSync(join(f.home, "--remove"))).toBe(false);
    expect(existsSync(join(f.bin, "mission"))).toBe(true);
    // with no folder given, the defaults are in the home it was given: nothing of this machine
    const d = spawnSync(bin, ["--dry-run"], { encoding: "utf8", env: e });
    expect(d.stdout).toContain(`would: wrote the launcher ${join(f.home, ".local", "bin", "mission")}`);
    expect(d.stdout).toContain(join(f.home, ".claude", "settings.json"));
    expect(existsSync(join(f.home, ".local"))).toBe(false);
  }, 60_000);
});

// The hold of the goal loop (mission/mediator-2 12-21) is the Stop hook's alone: Paseo cannot hold a turn back, so the
// plugin has no hold. The setup leaves the Stop hook out only when it is told to.
describe("stop hook always: it goes in on each machine, also where Paseo loads the mission plugin", () => {
  const STOP = (bin: string) => ({ hooks: [{ type: "command", command: `'${bin}' stop`, timeout: 30 }] });
  test("the hooks the setup wants have the Stop hook when nothing is said; only stop: false leaves it out", () => {
    expect(wantedHooks("/b/mission-hook").map((s) => s.event)).toEqual(["PreToolUse", "SessionStart", "Stop", "UserPromptSubmit"]);
    expect(wantedHooks("/b/mission-hook", true)).toEqual(wantedHooks("/b/mission-hook"));
    expect(wantedHooks("/b/mission-hook", false).map((s) => s.event)).toEqual(["PreToolUse", "SessionStart", "UserPromptSubmit"]);
    expect(wantedHooks("/b/mission-hook", true, true).at(-2)).toEqual({ event: "Stop", command: "'/b/mission-hook' stop --hold-only", timeout: 30 });
    expect(wantedHooks("/b/mission-hook", false, true).map((s) => s.event)).toEqual(["PreToolUse", "SessionStart", "UserPromptSubmit"]);
    expect(mergeHooks(OLD, wantedHooks("/b/mission-hook")).settings.hooks.Stop).toEqual([...OLD.hooks.Stop, STOP("/b/mission-hook")]);
  });
  test("setup on files: with no word on stop the Stop hook is in; with stop: false it goes out, and each other hook stays", () => {
    const f = fresh(), bin = join(f.bin, "mission-hook");
    writeFileSync(f.settings, JSON.stringify(OLD));
    expect(setup({ checkout: REPO, binDir: f.bin, settings: f.settings, launchers: false, now: NOW }).code).toBe(0);
    expect(JSON.parse(readFileSync(f.settings, "utf8")).hooks.Stop).toEqual([...OLD.hooks.Stop, STOP(bin)]);
    expect(setup({ checkout: REPO, binDir: f.bin, settings: f.settings, launchers: false, stop: false, now: NOW }).code).toBe(0);
    const out = JSON.parse(readFileSync(f.settings, "utf8"));
    expect(out.hooks.Stop).toEqual(OLD.hooks.Stop);
    expect(commands(out).filter((c) => c.includes("mission-hook"))).toEqual([`'${bin}' guard`, `'${bin}' session-start`, `'${bin}' prompt`]);
  });
  test("the command, on a machine whose Paseo loads the mission plugin: the Stop hook is in as stop --hold-only (the plugin sends the road nudge); --no-stop-hook leaves it out", () => {
    const f = fresh(), paseo = join(f.home, "paseo"), bin = join(REPO, "bin", "mission-setup"), hook = join(f.bin, "mission-hook");
    mkdirSync(join(paseo, "plugins", "mission", "b2", "checkout", "bin"), { recursive: true });
    writeFileSync(join(paseo, "plugins", "mission", "b2", "checkout", "bin", "mission-hook.ts"), "");
    expect(missionPluginIn(paseo, REPO)).toBe(true);
    const env = { PATH: process.env.PATH ?? "", HOME: f.home, PASEO_HOME: paseo, MISSION_CONFIG: join(f.home, "none.json") };
    const run = (...more: string[]) => spawnSync(bin, ["--bin-dir", f.bin, "--settings", f.settings, "--no-skill", "--no-launchers", ...more], { encoding: "utf8", env });
    const ours = (): string[] => commands(JSON.parse(readFileSync(f.settings, "utf8")));
    const first = run();
    expect({ code: first.status, err: first.stderr }).toEqual({ code: 0, err: "" });
    expect(ours()).toEqual([`'${hook}' guard`, `'${hook}' session-start`, `'${hook}' stop --hold-only`, `'${hook}' prompt`]);
    expect(first.stdout).toContain(`the Stop hook (goal loop) is in; the mission plugin of Paseo in ${paseo} sends the road nudge\n`);
    // a Stop hook of the whole form, as a setup before the plugin wrote it, is put right, not doubled; and the plugin gone, it comes back
    writeFileSync(f.settings, JSON.stringify(mergeHooks({}, wantedHooks(hook)).settings));
    expect(ours().at(-2)).toBe(`'${hook}' stop`);
    expect(run().status).toBe(0);
    expect(ours()).toEqual([`'${hook}' guard`, `'${hook}' session-start`, `'${hook}' stop --hold-only`, `'${hook}' prompt`]);
    expect(commands(mergeHooks(JSON.parse(readFileSync(f.settings, "utf8")), wantedHooks(hook)).settings)).toEqual([`'${hook}' guard`, `'${hook}' session-start`, `'${hook}' stop`, `'${hook}' prompt`]);
    // the old word for it is still a word of the command, and changes nothing
    expect(run("--stop-hook").status).toBe(0);
    expect(ours().length).toBe(4);
    const out = run("--no-stop-hook");
    expect(out.status).toBe(0);
    expect(ours()).toEqual([`'${hook}' guard`, `'${hook}' session-start`, `'${hook}' prompt`]);
    expect(out.stdout).toContain("no Stop hook (--no-stop-hook): no goal loop on this machine");
    expect(run().status).toBe(0);
    expect(ours().length).toBe(4);
    // a machine with no plugin: the same hook, and nothing said of a plugin
    const g = fresh(), bare = spawnSync(bin, ["--bin-dir", g.bin, "--settings", g.settings, "--no-skill", "--no-launchers"], { encoding: "utf8", env: { ...env, HOME: g.home, PASEO_HOME: join(g.home, "paseo") } });
    expect(bare.status).toBe(0);
    expect(bare.stdout).toContain("the Stop hook (goal loop, road nudge) is in\n");
    expect(commands(JSON.parse(readFileSync(g.settings, "utf8"))).length).toBe(4);
  }, 60_000);
});

// The settings of a Claude account are in its own folder, so a lead on that account had none of these hooks (crew-door).
describe("the hooks in each Claude account of this machine", () => {
  const read = (f: string): any => JSON.parse(readFileSync(f, "utf8")), ours = (f: string): string[] => commands(read(f)).filter((c) => c.includes("mission-hook")).map((c) => c.split("' ")[1]!);
  const ALL = ["guard", "session-start", "stop", "prompt"];
  /** ~/.claude with settings, account a with settings of its own, b with none, c with no folder; the list beside the ledgers */
  const machine = () => {
    const f = fresh(), acc = (n: string): string => join(f.home, "acc-" + n, "settings.json"), list = hookListFile(join(f.home, "ledgers"));
    for (const n of ["a", "b"]) mkdirSync(join(f.home, "acc-" + n));
    writeFileSync(f.settings, JSON.stringify(OLD)); writeFileSync(acc("a"), JSON.stringify({ model: "m", hooks: { Stop: [{ hooks: [{ type: "command", command: OTHER }] }] } }, null, 4));
    const run = (more: Partial<Parameters<typeof setup>[0]> = {}) => setup({ checkout: REPO, binDir: f.bin, settings: f.settings, launchers: false, accounts: [acc("a"), acc("b"), acc("c")], list, again: "the command", now: NOW, ...more });
    return { ...f, acc, list, run };
  };
  const fakeEnv = (home: string) => ({
    HOME: home, CLAUDE_CONFIG_DIR: join(home, "claude"), PASEO_HOME: join(home, "paseo"),
    MISSION_CONFIG: join(home, "mission.json"), MISSION_LEDGER_DIR: join(home, "ledgers"), PATH: process.env.PATH, MISSION_TELEMETRY: "off",
  });
  // Cut the child at a disk boundary, or edit the file while it prepares the replacement.
  const interrupt = (m: ReturnType<typeof machine>, fault: string, undo = false) => {
    const code = `import {mock} from "bun:test";
      import * as fs from "node:fs";
      const real = {...fs}, [file, list, fault, op] = process.argv.slice(1);
      mock.module("node:fs", () => ({...real,
        writeFileSync(to, ...args) {
          real.writeFileSync(to, ...args);
          if (fault === "copy" && to.startsWith(file + ".bak-")) process.exit(42);
        },
        renameSync(from, to) {
          if (to === file && fault === "prepared") process.exit(42);
          real.renameSync(from, to);
          if (to === list && fault === "record") process.exit(42);
          if (to === file && fault === "rename") process.exit(42);
        },
        chmodSync(tmp, bits) {
          real.chmodSync(tmp, bits);
          if (!tmp.startsWith(file + ".tmp-")) return;
          if (fault === "edit") real.writeFileSync(file, '{"edit":1}');
          if (fault === "link") { real.renameSync(file, file + ".moved"); real.symlinkSync(file + ".moved", file); }
        },
      }));
      const {setup,undoHooks} = await import("./bin/setup-lib.ts");
      const r = op === "undo" ? undoHooks(list) : setup({checkout:".",binDir:"bin",launchers:false,settings:file,list});
      console.log(r.lines.join("\\n")); process.exit(r.code);`;
    return spawnSync(process.execPath, ["--no-env-file", "-e", code, m.settings, m.list, fault, undo ? "undo" : "setup"], { cwd: REPO, env: fakeEnv(m.home), encoding: "utf8" });
  };
  for (const at of ["copy", "record", "prepared", "rename", "undo"]) {
    for (const next of ["setup", "undo"]) test("crew: after a cut at " + at + ", retry " + next, () => {
      const m = machine(), original = readFileSync(m.settings, "utf8");
      const run = () => m.run({ accounts: [], binDir: "bin" });
      // An undo cut after restoring the file still has the list of the setup it reversed.
      if (at === "undo") expect(run().code).toBe(0);
      expect(interrupt(m, at === "undo" ? "rename" : at, at === "undo").status).toBe(42);
      expect(ours(m.settings)).toHaveLength(at === "rename" ? 4 : 0);
      const rows = () => hookRows({ settings: [m.settings], list: m.list });
      const diagnosis = rows().join();
      if (next === "setup") {
        const result = run();
        expect(result.code).toBe(0);
        expect(ours(m.settings)).toHaveLength(4);
        expect(result.lines.join()).not.toContain("by hand");
        expect(rows()).toEqual([]);
      }
      expect(undoHooks(m.list).code).toBe(0);
      expect(readFileSync(m.settings, "utf8")).toBe(original);
      expect(rows().join()).toContain("no hooks");
      expect(diagnosis).not.toContain("by hand");
    });
  }
  test("crew: retry uses the earlier removals even when another account changes first", () => {
    const m = machine(), file = m.acc("a");
    m.run({ stop: false });
    const cut = read(file); delete cut.hooks.PreToolUse;
    writeFileSync(file, JSON.stringify(cut));
    m.run({ stop: false });
    const before = readFileSync(file, "utf8");
    m.run({ hooksAgain: true });
    writeFileSync(file, before);
    // A change to another file replaces the undo list before we visit this account again.
    m.run({ accounts: [], stop: false });
    m.run();
    expect(ours(file)).toContain("stop");
    expect(ours(file)).not.toContain("guard");
  });
  test("crew: setup and undo both refuse while the list lock is held", () => {
    const m = machine();
    m.run();
    const lock = openSync(m.list + ".lock", "a");
    try {
      expect(spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", lock] }).status).toBe(0);
      const before = readFileSync(m.list, "utf8");
      expect([m.run({ stop: false }).code, undoHooks(m.list).code]).toEqual([1, 1]);
      expect(readFileSync(m.list, "utf8")).toBe(before);
      expect(ours(m.settings)).toHaveLength(4);
    } finally { closeSync(lock); }
  });
  for (const undo of [false, true]) for (const change of ["edit", "link"]) {
    test("crew: " + (undo ? "undo" : "setup") + " refuses a late " + change + " before rename", () => {
      const m = machine();
      if (undo) m.run({ accounts: [] });
      const before = readFileSync(m.settings, "utf8"), r = interrupt(m, change, undo);
      expect(r.status).toBe(1);
      expect(r.stdout).toContain(m.settings);
      expect(lstatSync(m.settings).isSymbolicLink()).toBe(change === "link");
      expect(readFileSync(m.settings, "utf8")).toBe(change === "edit" ? '{"edit":1}' : before);
    });
  }
  test("crew: a damaged copy cannot be restored and both names are shown", () => {
    const m = machine();
    m.run();
    const copy = readHookList(m.list)!.undo!.files[0]!.copy!, before = readFileSync(m.settings, "utf8");
    writeFileSync(copy, "{");
    const r = undoHooks(m.list);
    expect(r.code).toBe(1);
    expect(r.lines.join()).toContain(copy);
    expect(r.lines.join()).toContain(m.settings);
    expect(readFileSync(m.settings, "utf8")).toBe(before);
  });
  test("crew: undo refuses a link in place of a created file even with identical bytes", () => {
    const m = machine(), f = m.acc("b");
    m.run();
    renameSync(f, f + ".moved"); symlinkSync(f + ".moved", f);
    const r = undoHooks(m.list);
    expect(r.code).toBe(1); expect(r.lines.join()).toContain(f);
    expect(lstatSync(f).isSymbolicLink()).toBe(true); expect(ours(f)).toHaveLength(4);
  });
  test("crew: undo preserves the link itself and rejects a new destination with the same contents", () => {
    const m = machine(), f = m.settings, target = f + ".original";
    renameSync(f, target); symlinkSync(target, f);
    const inode = lstatSync(f).ino;
    m.run();
    expect(undoHooks(m.list).code).toBe(0);
    expect(lstatSync(f).isSymbolicLink()).toBe(true); expect(lstatSync(f).ino).toBe(inode);
    expect(read(target)).toEqual(OLD);
    m.run();
    writeFileSync(f + ".other", readFileSync(target)); rmSync(f); symlinkSync(f + ".other", f);
    expect(undoHooks(m.list).code).toBe(1);
    expect(ours(f)).toHaveLength(4);
  });
  test("crew: no original settings text reaches the list or undo entries", () => {
    const m = machine();
    writeFileSync(m.settings, JSON.stringify({ language: "ORIGINAL_MARKER" }));
    for (const stop of [true, false]) {
      expect(m.run({ stop }).code).toBe(0);
      expect(readFileSync(m.list, "utf8")).not.toContain("ORIGINAL_MARKER");
    }
  });
  test("crew: only provider env entries count, never MCP env or nested settings", () => {
    const m = machine(), env = { CLAUDE_CONFIG_DIR: join(m.home, "unrelated") };
    writeFileSync(join(m.home, "config.json"), JSON.stringify({ mcpServers: { other: { env } }, agents: { providers: { a: { nested: { env } } } } }));
    expect(accountSettings([m.home], join(m.home, "claude"), m.home)).toEqual([]);
  });
  test("crew: diagnostics never echo a hook or a parser excerpt", () => {
    const m = machine();
    writeFileSync(m.settings, JSON.stringify(one("mission-guard.sh HOOK_MARKER")));
    writeFileSync(m.acc("a"), '{"field": "JSON_MARKER", broken}');
    for (const replaceBash of [false, true]) {
      const r = m.run({ replaceBash });
      expect(r.lines.join()).not.toMatch(/HOOK_MARKER|JSON_MARKER|mission-guard\.sh|SyntaxError|position \d/);
      expect(r.lines.join()).toContain(m.acc("a"));
    }
  });
  test("crew: a broken settings refusal contains only the path and fixed words", () => {
    const m = machine(), broken = '{"model": BROKEN_MARKER}';
    writeFileSync(m.settings, broken);
    const result = m.run({ accounts: [] });
    expect(result.code).toBe(1);
    expect(result.lines).toEqual(["NOT changed: " + m.settings + " is not JSON"]);
    expect(readFileSync(m.settings, "utf8")).toBe(broken);
  });
  test("crew: disabling Stop once preserves a prior manual removal", () => {
    const m = machine(), f = m.settings;
    m.run();
    const cut = read(f); delete cut.hooks.Stop;
    writeFileSync(f, JSON.stringify(cut));
    m.run({ stop: false }); m.run();
    expect(ours(f)).not.toContain("stop");
  });
  test("crew: a different folder link and a disabled Stop cannot erase a hand removal", () => {
    const m = machine(), f = m.acc("b");
    m.run();
    const cut = read(f); delete cut.hooks.Stop; delete cut.hooks.PreToolUse;
    writeFileSync(f, JSON.stringify(cut));
    symlinkSync(join(m.home, "acc-b"), join(m.home, "alias"));
    const accounts = [join(m.home, "alias", "settings.json")];
    m.run({ accounts, stop: false }); m.run({ accounts });
    expect(ours(f)).toEqual(["session-start", "prompt"]);
    expect(hookRows({ settings: accounts, list: m.list }).join()).toContain("Stop");
    m.run({ accounts, hooksAgain: true });
    expect(ours(f)).toHaveLength(4);
  });
  test("crew: remove keeps the empty settings file a person left after removing the hooks", () => {
    const m = machine(), file = m.acc("b");
    m.run();
    writeFileSync(file, "{}\n");
    expect(m.run({ remove: true }).code).toBe(0);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("{}\n");
  });
  test("crew: setup refuses a read-only additional account", () => {
    const m = machine(), f = m.acc("a");
    chmodSync(f, 0o444);
    const r = m.run();
    expect(r.code).toBe(1); expect(r.lines.join()).toContain(f);
    expect(ours(f)).toEqual([]);
  });
  test("crew: doctor names an account without hooks before exiting for a missing daemon", () => {
    const m = machine(), env = fakeEnv(m.home);
    mkdirSync(env.PASEO_HOME);
    writeFileSync(env.MISSION_CONFIG, JSON.stringify({ projects: { sample: m.home } }));
    writeFileSync(join(env.PASEO_HOME, "config.json"), JSON.stringify({ agents: { providers: { a: { env: { CLAUDE_CONFIG_DIR: join(m.home, "acc-a") } } } } }));
    const r = spawnSync(process.execPath, [join(REPO, "cmds", "mission.ts"), "doctor"], { encoding: "utf8", env });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("MISSING  daemon");
    expect(r.stdout).toContain(join(m.home, "acc-a"));
    expect(existsSync(m.list)).toBe(false);
  });
  test("all get them, what is there stays, each changed file has a copy; no folder: named and not made; a second run changes nothing", () => {
    const m = machine(), a = readFileSync(m.acc("a"), "utf8"), r = m.run();
    expect(r.code).toBe(0);
    for (const f of [m.settings, m.acc("a"), m.acc("b")]) expect({ f, has: ours(f).sort() }).toEqual({ f, has: [...ALL].sort() });
    expect(read(m.acc("a"))).toMatchObject({ model: "m" });
    expect(commands(read(m.acc("a")))[0]).toBe(OTHER);
    expect(readFileSync(m.acc("a") + ".bak-20261201-040000", "utf8")).toBe(a);
    expect(statSync(m.acc("b")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(m.home, "acc-c"))).toBe(false);
    expect(r.lines).toContain(`no folder ${join(m.home, "acc-c")}: left alone. Once Claude Code has made it, run mission-setup again`);
    const list = readFileSync(m.list, "utf8"), again = m.run();
    expect(again.lines.filter((l) => l.includes("up to date"))).toHaveLength(3);
    expect(readFileSync(m.list, "utf8")).toBe(list);
    expect(readdirSync(join(m.home, "acc-a"))).toHaveLength(2);
  });
  test("a hook that a person took out stays out, and each run says it; --hooks-again puts it back; one left out by --no-stop-hook comes back by itself", () => {
    const m = machine();
    m.run();
    const cut = read(m.acc("b"));
    delete cut.hooks.Stop;
    writeFileSync(m.acc("b"), JSON.stringify(cut));
    for (let i = 0; i < 2; i++) {
      expect(m.run().lines).toContain(`left out of ${m.acc("b")}, as they were taken out by hand: Stop (put them back with --hooks-again)`);
      expect(ours(m.acc("b"))).toEqual(["guard", "session-start", "prompt"]);
    }
    expect(hookRows({ settings: [m.settings, m.acc("a"), m.acc("b")], list: m.list })).toEqual([`hooks    ${join(m.home, "acc-b")}: Stop taken out by hand. To put back: the command --hooks-again`]);
    m.run({ hooksAgain: true });
    expect(ours(m.acc("b")).sort()).toEqual([...ALL].sort());
    m.run({ stop: false });
    expect(ours(m.acc("b"))).not.toContain("stop");
    expect(hookRows({ settings: [m.acc("b")], list: m.list })).toEqual([]);
    expect(m.run().lines.join()).not.toContain("by hand");
    expect(ours(m.acc("b"))).toContain("stop");
  });
  test("a file that does not read is left alone and named, and the others go on; so with a list that does not read, for all", () => {
    const m = machine();
    writeFileSync(m.acc("a"), "{ not json");
    const r = m.run();
    expect(r.code).toBe(1);
    expect(r.lines.some((l) => l.startsWith(`NOT changed: ${m.acc("a")} is not JSON`))).toBe(true);
    expect(readFileSync(m.acc("a"), "utf8")).toBe("{ not json");
    expect(ours(m.acc("b"))).toHaveLength(4);
    expect(Object.keys(readHookList(m.list)!.files)).toEqual([m.settings, m.acc("b")]);
    const have = readFileSync(m.acc("b"), "utf8");
    for (const bad of ["{", "[]", '{"by":"x","files":{}}', '{"by":"mission-setup","files":{"a":{}}}', '{"by":"mission-setup","files":{},"undo":{}}']) {
      writeFileSync(m.list, bad);
      const s = m.run({ remove: true });
      expect({ bad, code: s.code, said: s.lines[0]!.startsWith("NOT changed: the hooks.") }).toEqual({ bad, code: 1, said: true });
      expect(readFileSync(m.list, "utf8")).toBe(bad);
    }
    expect(readFileSync(m.acc("b"), "utf8")).toBe(have);
  });
  test("--remove takes them out of each, also of an account that no config names now, takes away a file it had made, and ends the list", () => {
    const m = machine();
    m.run();
    expect(m.run({ remove: true, accounts: [m.acc("a")] }).code).toBe(0);
    expect(read(m.settings)).toEqual(OLD);
    expect(commands(read(m.acc("a")))).toEqual([OTHER]);
    expect(existsSync(m.acc("b"))).toBe(false);
    expect(existsSync(m.list)).toBe(false);
    // one it had made, with a word of the person's in it since: only the hooks go
    m.run();
    writeFileSync(m.acc("b"), JSON.stringify({ ...read(m.acc("b")), model: "x" }));
    m.run({ remove: true });
    expect(read(m.acc("b"))).toEqual({ model: "x" });
  });
  test("--undo puts each file back byte for byte; one changed since stays and is named with its copy; a run that changed nothing takes no way back", () => {
    const m = machine(), before = [m.settings, m.acc("a")].map((f) => readFileSync(f, "utf8"));
    m.run(); m.run();
    const whole = readFileSync(m.list, "utf8");
    expect(undoHooks(m.list, true).lines.every((l) => l.startsWith("would: "))).toBe(true);
    expect(readFileSync(m.list, "utf8")).toBe(whole);
    writeFileSync(m.acc("a"), readFileSync(m.acc("a"), "utf8") + "\n");
    const r = undoHooks(m.list);
    expect(r.code).toBe(1);
    expect(readFileSync(m.settings, "utf8")).toBe(before[0]!);
    expect(existsSync(m.acc("b"))).toBe(false);
    expect(r.lines).toContain(`NOT put back: ${m.acc("a")} or its link or copy changed or cannot be read or written. Copy: ${m.acc("a")}.bak-20261201-040000`);
    expect(ours(m.acc("a"))).toHaveLength(4);
    expect(Object.keys(readHookList(m.list)!.files)).toEqual([m.acc("a")]);
    writeFileSync(m.acc("a"), readFileSync(m.acc("a"), "utf8").slice(0, -1));
    expect(undoHooks(m.list).code).toBe(0);
    expect(readFileSync(m.acc("a"), "utf8")).toBe(before[1]!);
    expect(existsSync(m.list)).toBe(false);
    expect(undoHooks(m.list)).toMatchObject({ code: 0, lines: [expect.stringContaining("nothing to put back")] });
    // the way back is one run: from the second change to the first
    m.run();
    const first = readFileSync(m.settings, "utf8"), files = readHookList(m.list)!.files;
    m.run({ stop: false });
    expect(undoHooks(m.list).code).toBe(0);
    expect(readFileSync(m.settings, "utf8")).toBe(first);
    expect(readHookList(m.list)).toEqual({ by: "mission-setup", again: "the command", files } as never);
  });
  test("the accounts are those of the Paseo configs: each folder once, ~/.claude not again; a config that does not read is an error", () => {
    const f = fresh(), p1 = join(f.home, "p1"), p2 = join(f.home, "p2"), claude = join(f.home, "claude"), dir2 = (d: string) => ({ env: { CLAUDE_CONFIG_DIR: d, SECRET: "x" } });
    for (const p of [p1, p2]) mkdirSync(p);
    symlinkSync(claude, join(f.home, "link"));
    writeFileSync(join(p1, "config.json"), JSON.stringify({ agents: { providers: { a: dir2(join(f.home, "a")), b: dir2("~/b"), c: dir2("$HOME/c/"), same: dir2(claude), link: dir2(join(f.home, "link")), rel: dir2("x/y"), none: { env: {} } } } }));
    writeFileSync(join(p2, "config.json"), JSON.stringify({ agents: { providers: { a: dir2(join(f.home, "a")), d: dir2(join(f.home, "d")) } } }));
    expect(accountSettings([p1, p2, p1, join(f.home, "nowhere")], claude, f.home)).toEqual(["a", "b", "c", "d"].map((d) => join(f.home, d, "settings.json")));
    writeFileSync(join(p2, "config.json"), "{");
    expect(() => accountSettings([p1, p2], claude, f.home)).toThrow("config.json is not JSON");
  });
  test("mission doctor's lines: an account with none of the hooks, with the command; nothing for one that has them", () => {
    const m = machine(), all = [m.settings, m.acc("a"), m.acc("b"), m.acc("c")];
    expect(hookRows({ settings: all, list: m.list })).toEqual([m.home + "/claude", m.home + "/acc-a", m.home + "/acc-b"].map((d) => `hooks    ${d}: a lead or a doer of this account has no hooks of Mission. Run: bin/mission-setup --no-launchers, in the checkout of Mission`));
    m.run({ accounts: [m.acc("a")] });
    expect(hookRows({ settings: all, list: m.list })).toEqual([`hooks    ${m.home}/acc-b: a lead or a doer of this account has no hooks of Mission. Run: the command`]);
    // as the command asks it: the accounts from the Paseo config
    const paseo = join(m.home, "paseo"), rows = () => accountRows({ paseoHomes: [paseo], claudeHome: join(m.home, "claude"), home: m.home, ledgerDir: join(m.home, "ledgers") });
    mkdirSync(paseo);
    writeFileSync(join(paseo, "config.json"), JSON.stringify({ agents: { providers: { b: { env: { CLAUDE_CONFIG_DIR: "~/acc-b" } } } } }));
    expect(rows()).toEqual([`hooks    ${m.home}/acc-b: a lead or a doer of this account has no hooks of Mission. Run: the command`]);
    writeFileSync(join(paseo, "config.json"), "{");
    expect(rows()).toEqual([`hooks    the Claude accounts here are not known: ${paseo}/config.json is not JSON`]);
    writeFileSync(m.acc("b"), "{");
    expect(hookRows({ settings: all, list: m.list })[0]).toContain("does not read");
    writeFileSync(m.list, "{");
    expect(hookRows({ settings: all, list: m.list })).toEqual([`hooks    ${m.list} does not read: move it aside, then run mission-setup again`]);
  });
  test("a Claude Code from before the word onFailure is named", () => {
    for (const v of ["2.1.295 (Claude Code)", "2.1.358", "2.2.0", "3.0.1", "", "no such command"]) expect({ v, said: oldClaude(v) }).toEqual({ v, said: "" });
    for (const v of ["2.1.294 (Claude Code)", "2.0.400", "1.9.999"]) expect(oldClaude(v)).toContain("Update it");
  });
  test("the command: all accounts with no --settings, only that file with it; the list names the command to run again; --undo", () => {
    const f = fresh(), bin = join(REPO, "bin", "mission-setup"), acc = join(f.home, "acc"), paseo = join(f.home, ".paseo"), claude = join(f.home, ".claude", "settings.json");
    mkdirSync(acc); mkdirSync(paseo); mkdirSync(join(f.home, "tools"));
    writeFileSync(join(paseo, "config.json"), JSON.stringify({ agents: { providers: { b: { env: { CLAUDE_CONFIG_DIR: acc } } } } }));
    writeFileSync(join(f.home, "tools", "claude"), "#!/bin/sh\necho '2.1.290 (Claude Code)'\n"); chmodSync(join(f.home, "tools", "claude"), 0o755);
    const run = (...a: string[]) => spawnSync(bin, a, { encoding: "utf8", env: { PATH: join(f.home, "tools") + ":" + (process.env.PATH ?? ""), HOME: f.home, MISSION_CONFIG: join(f.home, "config.json") } });
    expect(run("--settings", f.settings, "--no-launchers", "--no-skill").status).toBe(0);
    expect(readdirSync(acc)).toEqual([]);
    const list = hookListFile(join(f.home, ".local", "share", "mission"));
    expect(Object.keys(readHookList(list)!.files)).toEqual([f.settings]);
    expect(run("--undo").status).toBe(0);
    expect(existsSync(f.settings)).toBe(false);
    const r = run("--no-skill", "--bin-dir", join(f.home, "my bin"));
    expect({ code: r.status, err: r.stderr }).toEqual({ code: 0, err: "" });
    expect(ours(join(acc, "settings.json"))).toEqual(ALL);
    expect(ours(claude)).toEqual(ALL);
    expect(r.stdout).toContain("Claude Code here is 2.1.290");
    expect(readHookList(list)!.again).toBe(`${join(REPO, "bin", "mission-setup")} --no-launchers --bin-dir '${join(f.home, "my bin")}' --no-skill`);
    expect(run("--undo", "--remove").status).toBe(2);
    expect(run("--undo").status).toBe(0);
    expect(existsSync(claude) || existsSync(join(acc, "settings.json")) || existsSync(list)).toBe(false);
    writeFileSync(join(paseo, "config.json"), "{");
    const bad = run("--no-skill", "--no-launchers");
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("NOT changed: the hooks of the other Claude accounts");
    expect(ours(claude)).toEqual(ALL);
  }, 60_000);
});

describe("the Stop hook where no Paseo loads the plugin, and a release link in the launchers (mission/migrate-to-smith 12-16)", () => {
  test("with stop, the Stop hook goes in once; a hand-put one is put right, not doubled; with stop: false it goes out", () => {
    const got = mergeHooks(OLD, wantedHooks("/b/mission-hook", true)).settings;
    expect(got.hooks.Stop).toEqual([...OLD.hooks.Stop, { hooks: [{ type: "command", command: "'/b/mission-hook' stop", timeout: 30 }] }]);
    const byHand = { hooks: { Stop: [{ hooks: [{ type: "command", command: "/b/mission-hook stop", timeout: 30 }] }] } };
    expect(mergeHooks(byHand, wantedHooks("/b/mission-hook", true)).settings.hooks.Stop).toEqual([{ hooks: [{ type: "command", command: "'/b/mission-hook' stop", timeout: 30 }] }]);
    expect(mergeHooks(got, wantedHooks("/b/mission-hook", true)).settings).toEqual(got);
    expect(mergeHooks(got, wantedHooks("/b/mission-hook", false)).settings.hooks.Stop).toEqual(OLD.hooks.Stop);
  });
  test("the plugin is there when a plugin folder of Paseo holds the mission bin, or the checkout is one", () => {
    const home = join(dir, "paseo-" + ++n);
    expect(missionPluginIn(home, REPO)).toBe(false);
    mkdirSync(join(home, "plugins", "genui", "a1", "checkout", "bin"), { recursive: true });
    expect(missionPluginIn(home, REPO)).toBe(false);
    mkdirSync(join(home, "plugins", "mission", "b2", "checkout", "bin"), { recursive: true });
    writeFileSync(join(home, "plugins", "mission", "b2", "checkout", "bin", "mission-hook.ts"), "");
    expect(missionPluginIn(home, REPO)).toBe(true);
    expect(missionPluginIn(join(dir, "none"), "/x/plugins/mission/c3/checkout")).toBe(true);
  });
  test("the launchers name the release link as it was called, not the folder it points to today", () => {
    const f = fresh(), link = join(f.home, "release"), other = join(f.home, "other");
    symlinkSync(REPO, link);
    mkdirSync(other);
    expect(checkoutFor(REPO, link)).toBe(link);
    expect(checkoutFor(REPO, other)).toBe(REPO);
    expect(checkoutFor(REPO, undefined)).toBe(REPO);
    // through the sh wrapper, called by a link to it in a bin folder
    mkdirSync(join(f.home, "tools"));
    symlinkSync(join(link, "bin", "mission-setup"), join(f.home, "tools", "mission-setup"));
    const env = { PATH: process.env.PATH ?? "", HOME: f.home, PASEO_HOME: join(f.home, "paseo"), MISSION_CONFIG: join(f.home, "none.json") };
    const r = spawnSync(join(f.home, "tools", "mission-setup"), ["--bin-dir", f.bin, "--settings", f.settings, "--no-skill"], { encoding: "utf8", env });
    expect(r.status).toBe(0);
    expect(readFileSync(join(f.bin, "mission-hook"), "utf8")).toContain(`for d in '${join(link, "bin")}'`);
    expect(r.stdout).toContain("the Stop hook (goal loop, road nudge) is in\n");
    expect(r.stdout).toContain(`the launchers run the bin in ${link}`);
    // bun run straight on the .ts by the link: bun follows the link, so --checkout names it (mission/migrate-to-smith 12-16)
    const bun = process.execPath, ts = join(link, "bin", "mission-setup.ts"), g = fresh();
    expect(spawnSync(bun, [ts, "--bin-dir", g.bin, "--settings", g.settings, "--no-skill", "--checkout", link], { encoding: "utf8", env }).status).toBe(0);
    expect(readFileSync(join(g.bin, "mission-hook"), "utf8")).toContain(`for d in '${join(link, "bin")}'`);
    const wrong = spawnSync(bun, [ts, "--bin-dir", g.bin, "--settings", g.settings, "--no-skill", "--checkout", other], { encoding: "utf8", env });
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("is not this checkout");
    expect(commands(JSON.parse(readFileSync(f.settings, "utf8")))).toEqual([`'${join(f.bin, "mission-hook")}' guard`, `'${join(f.bin, "mission-hook")}' session-start`, `'${join(f.bin, "mission-hook")}' stop`, `'${join(f.bin, "mission-hook")}' prompt`]);
  }, 30_000);
});
