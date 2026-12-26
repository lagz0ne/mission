// mission-setup: the launchers and the hooks in the settings of Claude Code. Every run here is on made-up files in a
// folder of its own; no settings and no bin folder of this machine is read or written.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutFor, launcherText, mergeHooks, missionPluginIn, setup, wantedHooks } from "../bin/setup-lib.ts";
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
  test("the guard, the compact hook, the Stop hook and the prompt hook go in; each other key and hook stays; the bash hooks stay and are named", () => {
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
      expect({ cmd, left: commands(r.settings).includes(cmd), notes: r.notes }).toEqual({ cmd, left: false, notes: [`took out the bash hook: ${cmd}`] });
    }
    for (const cmd of ["cat /x/lead-ledger.sh", "echo mission-guard.sh", "bash -c 'x; ~/bin/lead-budget.mjs'"]) {
      const r = mergeHooks(one(cmd), wantedHooks("/b/mission-hook"), { replaceBash: true });
      expect({ cmd, left: commands(r.settings).includes(cmd), said: r.notes.some((t) => t.startsWith("left as it is, look at it by hand") && t.endsWith(cmd)) }).toEqual({ cmd, left: true, said: true });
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
    const f = fresh(), bin = join(REPO, "bin", "mission-setup"), e = { PATH: process.env.PATH ?? "", HOME: f.home, MISSION_CONFIG: join(f.home, "config.json") };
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
