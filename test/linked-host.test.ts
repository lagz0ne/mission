// A machine that is a linked host ("linkedHost": true in its config): Mission's daemon with no controller, no copy of a
// Paseo config, and no login of the shell. And scripts/linked-host.sh, which puts it on such a machine: what it refuses.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PIN } from "../cmds/daemon.ts";

const roots: string[] = [], stops: (() => void)[] = [];
// a machine with no word starts a real controller: ended before its folder goes
afterEach(() => { for (const s of stops.splice(0)) s(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const MAIN = join(import.meta.dir, "..", "cmds", "mission.ts");

/** One machine: a config file, a Paseo beside it with an account, and a made-up Node that says what it was given and
 *  answers as the runner does. */
function machine(word: object = { linkedHost: true }) {
  const d = mkdtempSync(join(tmpdir(), "linked-host-")), live = join(d, "live"), home = join(d, "dh"), server = join(d, "server"), root = join(server, "node_modules", "@getpaseo", "server"), seen = join(d, "seen"), node = join(d, "node");
  roots.push(d);
  for (const x of [live, root, join(d, "led")]) mkdirSync(x, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: PIN }));
  writeFileSync(join(live, "config.json"), JSON.stringify({ version: 1, agents: { providers: { claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "made-up-live" } } } } }));
  writeFileSync(join(live, "hosts.json"), "[]");
  writeFileSync(node, `#!/bin/sh
[ "$1" = --version ] && { echo v24.1.0; exit 0; }
echo "\$4 token=\$CLAUDE_CODE_OAUTH_TOKEN key=\$ANTHROPIC_API_KEY" >> "${seen}"
[ "$4" = status ] && echo '{"ok":true,"running":true,"pid":7,"listen":"/s"}' || echo '{"ok":true,"spawned":true,"action":"stopped","pid":7,"listen":"/s"}'
`, { mode: 0o755 });
  const file = join(d, "config.json");
  const say = (w: object): void => { writeFileSync(file, JSON.stringify({ projects: {}, ledgerDir: join(d, "led"), paseoHome: live, daemon: "own", daemonHome: home, daemonServer: server, daemonNode: node, daemonUnit: "", ...w })); };
  say(word);
  const run = (...a: string[]) => { const r = spawnSync(process.execPath, [MAIN, ...a], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: file, MISSION_TELEMETRY: "off", CLAUDE_CODE_OAUTH_TOKEN: "made-up-shell", ANTHROPIC_API_KEY: "made-up-key" } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  stops.push(() => { say({}); run("daemon", "stop"); });
  return { d, live, home, file, say, run, config: () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")), told: () => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : []) };
}

test("start, status and stop act on the daemon only; no controller runs, and status says where it is", () => {
  const m = machine();
  expect(m.run("daemon", "start")).toEqual({ code: 0, out: "daemon: started · pid 7 · /s\n", err: "" });
  expect(m.run("daemon", "status")).toEqual({ code: 0, out: "daemon: running · pid 7 · /s\ncontroller: on the home machine (this machine is a linked host)\n", err: "" });
  expect(m.run("daemon", "stop")).toEqual({ code: 0, out: "daemon: stopped · pid 7\n", err: "" });
  expect(existsSync(join(m.d, "led", ".lead-mcp.json"))).toBe(false);
  expect(existsSync(join(m.d, "led", ".lead-mcp.log"))).toBe(false);
});

test("mission lead-mcp by hand refuses with the reason", () => {
  const m = machine();
  expect(m.run("lead-mcp")).toEqual({ code: 3, out: "", err: `mission lead-mcp: not started: ${m.file} says "linkedHost": true, so the controller is on the home machine\n` });
});

test("a controller left from before the word is named", () => {
  const m = machine();
  const old = Bun.spawn(["sh", "-c", "sleep 30; : lead-mcp"], { stdout: "ignore" });
  writeFileSync(join(m.d, "led", ".lead-mcp.json"), JSON.stringify({ pid: old.pid, port: 1, hosts: {} }));
  try { for (const op of ["start", "status", "stop"]) expect([op, m.run("daemon", op).err]).toEqual([op, `mission daemon: a controller still runs here (pid ${old.pid}), and this machine is a linked host: end that process\n`]); }
  finally { old.kill(); }
});

test("a new home: nothing of the Paseo beside it, and the relay on; the shell's Claude login stays out, another one goes on", () => {
  const m = machine();
  m.run("daemon", "start");
  expect(m.config()).toEqual({ version: 1, daemon: { listen: `unix://${join(m.home, "paseo.sock")}`, relay: { enabled: true } },
    features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } }, agents: { skills: { selection: { mode: "custom", skills: [] } } } });
  expect(existsSync(join(m.home, "hosts.json"))).toBe(false);
  expect(m.told()).toEqual(["start token= key=made-up-key"]);
  m.say({ linkedHost: true, daemonDropEnv: ["ANTHROPIC_API_KEY"] });
  m.run("daemon", "start");
  expect(m.told().at(-1)).toBe("start token= key=");
  m.say({ linkedHost: true, daemonDropEnv: "ANTHROPIC_API_KEY" });
  expect(m.run("daemon", "start").err).toContain("daemonDropEnv must be a list");
});

test("a home whose config was carried before keeps it: relay, plugins and an account set from home, over every start", () => {
  const m = machine({});
  // as the version before the word left it: carried from the Paseo beside it, or from a seed
  writeFileSync(join(m.live, "config.json"), JSON.stringify({ version: 1, daemon: { relay: { enabled: true } }, pluginsEnabled: true, agents: { providers: { claude: { enabled: true } } } }));
  mkdirSync(join(m.live, "plugin-settings")); writeFileSync(join(m.live, "plugin-settings", "x.json"), "{}");
  expect(m.run("daemon", "start").code).toBe(0);
  expect(m.run("daemon", "stop").code).toBe(0);
  expect(existsSync(join(m.home, ".carried-config"))).toBe(true);
  m.say({ linkedHost: true });
  const now = m.config();
  now.agents.providers.mine = { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "made-up-from-home" } };
  writeFileSync(join(m.home, "config.json"), JSON.stringify(now));
  for (const gone of [false, false, true]) {
    if (gone) rmSync(m.live, { recursive: true });
    expect(m.run("daemon", "start")).toEqual({ code: 0, out: "daemon: started · pid 7 · /s\n", err: "" });
    expect(m.config()).toEqual(now);
    expect(existsSync(join(m.home, "plugin-settings", "x.json"))).toBe(true);
  }
  expect(now.daemon.relay).toEqual({ enabled: true });
});

test("a config with another socket is refused, and left as it is", () => {
  const m = machine();
  m.run("daemon", "start");
  writeFileSync(join(m.home, "config.json"), JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:1" } }));
  expect(m.run("daemon", "start").err).toContain("must have daemon.listen");
  expect(m.config().daemon.listen).toBe("127.0.0.1:1");
});

test("the word is true or false; false, or none, is a machine as before", () => {
  const m = machine({ linkedHost: "yes" });
  for (const a of [["daemon", "start"], ["lead-mcp"], ["status"]]) expect(m.run(...a).err).toContain('"linkedHost" is true, false or left out, not "yes"');
  for (const word of [{}, { linkedHost: false }]) {
    const w = machine(word);
    w.run("daemon", "start");
    expect(w.config().agents.providers.claude.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("made-up-live");
    expect(w.told()[0]).toContain("token=made-up-shell");
    expect(w.run("daemon", "status").out).toMatch(/^daemon: running · pid 7 · \/s\ncontroller: running · pid \d+/);
  }
});

/** A machine for the script: a made-up kit whose command is a small script, a Mission home with a login, and settings. */
function host(more: Record<string, string> = {}) {
  const d = mkdtempSync(join(tmpdir(), "linked-host-sh-")), kit = join(d, "kit"), home = join(d, "home"), sum = (t: string) => createHash("sha256").update(t).digest("hex");
  roots.push(d);
  for (const x of [kit, home, join(d, "bin")]) mkdirSync(x);
  const files = { PIN: PIN + "\n", COMMIT: "0123456789\n", mission: '#!/bin/sh\n[ "$1" = road ] && echo "it runs here"\nexit 0\n' };
  for (const [n, t] of Object.entries(files)) writeFileSync(join(kit, n), t, { mode: 0o755 });
  writeFileSync(join(kit, "SHA256SUMS"), Object.entries(files).map(([n, t]) => sum(t) + "  " + n + "\n").join(""));
  writeFileSync(join(home, ".mission-daemon"), "");
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, daemon: { relay: { enabled: true } }, agents: { providers: { work: { env: { CLAUDE_CODE_OAUTH_TOKEN: "made-up-kept" } } } } }));
  const settings: Record<string, string> = { KIT: kit, BIN: join(d, "bin/mission"), CONFIG: join(d, "config.json"), DAEMON_HOME: home, SERVER: join(d, "server"), PLUGIN: join(d, "plugin"), LEDGERS: join(d, "led"), BACKUP: join(d, "backup"), NODE: Bun.which("node") ?? "", UNIT: "", ...more };
  writeFileSync(join(d, "settings"), Object.entries(settings).map(([k, v]) => k + "=" + v + "\n").join(""));
  const all = (at = d): string[] => readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(at, e.name)) : [join(at, e.name) + " " + sum(readFileSync(join(at, e.name), "utf8"))])).sort();
  return { d, kit, home, all, run: (step: string) => { const r = spawnSync("sh", [join(import.meta.dir, "..", "scripts", "linked-host.sh"), step, join(d, "settings")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, CLAUDE_CODE_OAUTH_TOKEN: "made-up-shell" } }); return { code: r.status, out: r.stdout + r.stderr }; } };
}

test("the script's look names the accounts that hold a login, shows no value and changes nothing", () => {
  const h = host(), was = h.all(), r = h.run("look");
  expect(r.out).toContain("relay on; plugins none; accounts work (holds CLAUDE_CODE_OAUTH_TOKEN)");
  expect(r.out).toContain("this shell has a CLAUDE_CODE_OAUTH_TOKEN: it does not go to the daemon");
  expect(r.out).toContain("look passed: nothing changed");
  expect(r.out).not.toContain("made-up");
  expect(r.code).toBe(0);
  expect(h.all()).toEqual(was);
}, 30_000);

test("install refuses, with nothing changed: a script in the command's place, a home that is not Mission's, a kit that is not whole, a command that this CPU cannot run", () => {
  const shim = host(); writeFileSync(join(shim.d, "bin/mission"), "#!/bin/sh\necho calls home\n");
  const other = host(); rmSync(join(other.home, ".mission-daemon"));
  const torn = host(); writeFileSync(join(torn.kit, "mission"), "#!/bin/sh\necho it runs here\n");
  // a CPU without what the binary needs ends it with a signal
  const cpu = host(), ill = "#!/bin/sh\nkill -ILL $$\n", sums = join(cpu.kit, "SHA256SUMS"); writeFileSync(join(cpu.kit, "mission"), ill);
  writeFileSync(sums, readFileSync(sums, "utf8").replace(/\S+(?=  mission\n)/, createHash("sha256").update(ill).digest("hex")));
  for (const [h, why] of [[cpu, "the new command does not run here (exit 132)"], [shim, "is a script (the command that calls home?): it stays"], [other, "is there and is not Mission's"], [torn, "is not whole"]] as const) {
    const was = h.all(), r = h.run("install");
    expect(r.out).toContain(why); expect(r.out).toContain("stop: not ready: nothing changed");
    expect([r.code, h.all()]).toEqual([1, was]);
  }
}, 60_000);

test("a settings line that is not known, a path that is not full and one with shell signs are refused; undo and keep need an install", () => {
  for (const [more, why] of [[{ HOME: "/x" }, "a line that is not known: HOME"], [{ BIN: "bin/mission" }, "BIN is not a full path"], [{ BIN: "/x/$(id)" }, "BIN has a character this script does not take"]] as const) {
    const r = host(more as unknown as Record<string, string>).run("look"); expect([r.code, r.out]).toEqual([1, expect.stringContaining(why)]);
  }
  const h = host(); expect(h.run("undo")).toEqual({ code: 1, out: "stop: no install in " + join(h.d, "backup") + "\n" });
  expect(h.run("keep").out).toContain("no install waits for it (it is at: nothing)");
}, 30_000);
