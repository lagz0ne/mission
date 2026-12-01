// mission-setup: the launchers and the hooks in the settings of Claude Code. Every run here is on made-up files in a
// folder of its own; no settings and no bin folder of this machine is read or written.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherText, mergeHooks, setup, wantedHooks } from "../bin/setup-lib.ts";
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
    Stop: [{ hooks: [{ type: "command", command: "/usr/bin/node /opt/tools/lead-budget.mjs", timeout: 20 }, { type: "command", command: "/opt/tools/other.sh" }] }, { hooks: [{ type: "command", command: "/opt/tools/effort.sh", timeout: 10 }] }],
    SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: "/opt/tools/lead-ledger.sh" }] }],
    Notification: [{ hooks: [{ type: "command", command: "/opt/tools/notify.sh" }] }],
  },
  env: { A: "1" },
};
const commands = (s: any): string[] => Object.values(s.hooks ?? {}).flatMap((groups: any) => groups.flatMap((g: any) => g.hooks.map((h: any) => h.command)));

describe("the hooks in the settings of Claude Code", () => {
  test("the three lead hooks go in; each other key and hook stays; the bash hooks stay and are named", () => {
    const { settings, notes } = mergeHooks(OLD, wantedHooks("/b/mission-hook"));
    expect({ ...settings, hooks: undefined }).toEqual({ ...OLD, hooks: undefined });
    expect(Object.keys(settings)).toEqual(Object.keys(OLD));
    expect(commands(settings)).toEqual([...commands(OLD).slice(0, 2), "'/b/mission-hook' guard", ...commands(OLD).slice(2, 5), "'/b/mission-hook' stop", commands(OLD)[5], "'/b/mission-hook' session-start", commands(OLD)[6]]);
    expect(settings.hooks.PreToolUse.at(-1)).toEqual({ matcher: "Bash", hooks: [{ type: "command", command: "'/b/mission-hook' guard", timeout: 10 }] });
    expect(settings.hooks.SessionStart.at(-1)).toEqual({ matcher: "compact", hooks: [{ type: "command", command: "'/b/mission-hook' session-start", timeout: 60 }] });
    expect(settings.hooks.Stop.at(-1)).toEqual({ hooks: [{ type: "command", command: "'/b/mission-hook' stop", timeout: 20 }] });
    expect(notes.length).toBe(3);
    expect(notes.every((t) => t.includes("--replace-bash"))).toBe(true);
    expect(JSON.stringify(OLD)).not.toContain("mission-hook");  // what came in is not changed
  });
  test("a second run changes nothing; a run from another folder moves the hooks, it does not double them", () => {
    const once = mergeHooks(OLD, wantedHooks("/b/mission-hook")).settings, twice = mergeHooks(once, wantedHooks("/b/mission-hook")).settings;
    expect(twice).toEqual(once);
    const moved = mergeHooks(once, wantedHooks("/c d/mission-hook")).settings;
    expect(commands(moved).filter((c) => c.includes("mission-hook"))).toEqual(["'/c d/mission-hook' guard", "'/c d/mission-hook' stop", "'/c d/mission-hook' session-start"]);
  });
  test("--replace-bash takes the three bash hooks out and nothing else; a group left empty goes too", () => {
    const { settings, notes } = mergeHooks(OLD, wantedHooks("/b/mission-hook"), { replaceBash: true });
    expect(commands(settings)).toEqual(["/usr/bin/node /opt/tools/gate.mjs", "'/b/mission-hook' guard", "/opt/tools/other.sh", "/opt/tools/effort.sh", "'/b/mission-hook' stop", "'/b/mission-hook' session-start", "/opt/tools/notify.sh"]);
    expect(settings.hooks.PreToolUse.length).toBe(2);
    expect(settings.hooks.Stop[0]).toEqual({ hooks: [{ type: "command", command: "/opt/tools/other.sh" }] });
    expect(notes.map((t) => t.split(": ")[0])).toEqual(["took out the bash hook", "took out the bash hook", "took out the bash hook"]);
  });
  test("--remove takes out only what the setup put in", () => {
    const withOurs = mergeHooks(OLD, wantedHooks("/b/mission-hook")).settings;
    expect(mergeHooks(withOurs, wantedHooks("/b/mission-hook"), { remove: true }).settings).toEqual(OLD);
    expect(mergeHooks({ hooks: mergeHooks({}, wantedHooks("/b/mission-hook")).settings.hooks }, wantedHooks("/x/mission-hook"), { remove: true }).settings).toEqual({});
  });
  test("settings with no hooks, and settings that are not what hooks look like", () => {
    expect(commands(mergeHooks({ model: "m" }, wantedHooks("/b/mission-hook")).settings)).toEqual(["'/b/mission-hook' guard", "'/b/mission-hook' session-start", "'/b/mission-hook' stop"]);
    for (const bad of [null, [], "x", { hooks: [] }, { hooks: "x" }, { hooks: { Stop: {} } }, { hooks: { Stop: [null] } }, { hooks: { PreToolUse: [{ matcher: "Bash" }] } }]) expect(() => mergeHooks(bad, wantedHooks("/b/mission-hook"))).toThrow();
  });
});

describe("mission-setup on files", () => {
  test("first run: launchers, a copy of the settings, the hooks; second run: nothing to do", () => {
    const f = fresh(), text = JSON.stringify(OLD, null, 4) + "\n";
    writeFileSync(f.settings, text, { mode: 0o640 });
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
  test("no settings file yet: it is made, with no copy; settings that are not JSON: nothing is touched", () => {
    const f = fresh();
    expect(setup({ checkout: REPO, binDir: f.bin, settings: f.settings, now: NOW }).code).toBe(0);
    expect(commands(JSON.parse(readFileSync(f.settings, "utf8"))).length).toBe(3);
    expect(readdirSync(join(f.home, "claude"))).toEqual(["settings.json"]);
    const g = fresh();
    writeFileSync(g.settings, '{ "model": ');
    const r = setup({ checkout: REPO, binDir: g.bin, settings: g.settings, launchers: false, now: NOW });
    expect({ code: r.code, said: r.lines[0].startsWith("NOT changed: ") }).toEqual({ code: 1, said: true });
    expect(readFileSync(g.settings, "utf8")).toBe('{ "model": ');
    expect(readdirSync(join(g.home, "claude"))).toEqual(["settings.json"]);
  });
  test("a mission in the bin folder that is not a launcher stays, until --replace-bash moves it aside", () => {
    const f = fresh();
    mkdirSync(f.bin, { recursive: true });
    writeFileSync(join(f.bin, "mission"), "#!/bin/bash\necho the bash CLI\n", { mode: 0o755 });
    const r = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, hooks: false, now: NOW });
    expect(r.code).toBe(1);
    expect(r.lines[0]).toContain("NOT written");
    expect(readFileSync(join(f.bin, "mission"), "utf8")).toBe("#!/bin/bash\necho the bash CLI\n");
    expect(existsSync(join(f.bin, "mission-hook"))).toBe(true);
    const r2 = setup({ checkout: REPO, binDir: f.bin, settings: f.settings, hooks: false, replaceBash: true, now: NOW });
    expect(r2.code).toBe(0);
    expect(readFileSync(join(f.bin, "mission.before-setup-20261201-040000"), "utf8")).toBe("#!/bin/bash\necho the bash CLI\n");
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
  const env = (home: string): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off", MISSION_NOW: "1796097600", FAKE_HOME: home });
  test("a plugin that Paseo keeps is found again after an update gave its folder a new name", () => {
    buildWorld();
    const f = fresh(), plugins = join(f.home, "paseo", "plugins", "mission"), key = "alpha/" + fixtures().missions.alpha[0];
    mkdirSync(join(plugins, "id-one"), { recursive: true });
    symlinkSync(REPO, join(plugins, "id-one", "checkout"));
    expect(setup({ checkout: join(plugins, "id-one", "checkout"), binDir: f.bin, settings: f.settings, now: NOW }).code).toBe(0);
    expect(readFileSync(join(f.bin, "mission"), "utf8")).toContain(`for d in '${plugins}'/*/checkout/bin; do`);
    const want = spawnSync(join(REPO, "bin", "mission"), ["rules", key], { encoding: "utf8", env: env(f.home) });
    const run = () => spawnSync(join(f.bin, "mission"), ["rules", key], { encoding: "utf8", env: env(f.home) });
    expect(want.stdout.length).toBeGreaterThan(200);
    expect({ stdout: run().stdout, code: run().status }).toEqual({ stdout: want.stdout, code: 0 });
    renameSync(join(plugins, "id-one"), join(plugins, "id-two"));
    expect({ stdout: run().stdout, code: run().status }).toEqual({ stdout: want.stdout, code: 0 });
    // the hook through its launcher, as the settings name it
    const guard = JSON.parse(readFileSync(f.settings, "utf8")).hooks.PreToolUse[0].hooks[0].command;
    const deny = spawnSync("sh", ["-c", guard], { input: JSON.stringify({ tool_input: { command: "paseo run --label role=lead x" } }), encoding: "utf8", env: env(f.home) });
    expect(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    // the plugin is gone: the command says so, the hook says nothing and lets the session go on
    rmSync(join(plugins, "id-two"), { recursive: true });
    const none = run();
    expect({ code: none.status, said: none.stderr.includes("no plugin at " + plugins) }).toEqual({ code: 127, said: true });
    const quiet = spawnSync("sh", ["-c", guard], { input: "{}", encoding: "utf8", env: env(f.home) });
    expect({ stdout: quiet.stdout, stderr: quiet.stderr, code: quiet.status }).toEqual({ stdout: "", stderr: "", code: 0 });
  }, 60_000);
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
  test("the command mission-setup itself: on made-up files, and it refuses what it does not know", () => {
    const f = fresh(), bin = join(REPO, "bin", "mission-setup"), e = { PATH: process.env.PATH ?? "", HOME: f.home, MISSION_CONFIG: join(f.home, "config.json") };
    const r = spawnSync(bin, ["--bin-dir", f.bin, "--settings", f.settings], { encoding: "utf8", env: e });
    expect({ code: r.status, err: r.stderr }).toEqual({ code: 0, err: "" });
    expect(r.stdout).toContain("no config file yet");
    expect(commands(JSON.parse(readFileSync(f.settings, "utf8"))).length).toBe(3);
    expect(readFileSync(join(f.bin, "mission"), "utf8")).toBe(launcherText("mission", REPO));
    const bad = spawnSync(bin, ["--settings"], { encoding: "utf8", env: e }), odd = spawnSync(bin, ["--force"], { encoding: "utf8", env: e });
    expect([bad.status, odd.status]).toEqual([2, 2]);
    expect(odd.stderr).toContain("unknown: --force");
    // with no folder given, the defaults are in the home it was given: nothing of this machine
    const d = spawnSync(bin, ["--dry-run"], { encoding: "utf8", env: e });
    expect(d.stdout).toContain(`would: wrote the launcher ${join(f.home, ".local", "bin", "mission")}`);
    expect(d.stdout).toContain(join(f.home, ".claude", "settings.json"));
    expect(existsSync(join(f.home, ".local"))).toBe(false);
  }, 60_000);
});
