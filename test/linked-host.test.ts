// A machine that is a linked host ("linkedHost": true in its config): Mission's daemon with no controller, no copy of a
// Paseo config, and no login of the shell. And scripts/linked-host.sh, which puts it on such a machine: what it refuses.
import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PIN } from "../cmds/daemon.ts";
import { LEAD_PORT } from "../server/host-list.ts";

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

const SCRIPT = join(import.meta.dir, "..", "scripts", "linked-host.sh");
type Disk = [folder: string, disk: number, freeMb: number];
/** The real node with made-up facts of the machine: the disk and the free MB of each folder (the longest that fits
 *  counts), and another port for the leads' one (0: any that is free). No test leans on the disk or the ports here. */
function realNode(d: string, disks: Disk[] = [["/", 1, 9_000]], port = 0): string {
  const at = join(d, "node"), sorted = [...disks].sort((a, b) => b[0].length - a[0].length); mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "around.cjs"), `const fs = require("node:fs"), net = require("node:net"), stat = fs.statSync, listen = net.Server.prototype.listen;
const of = (p) => ${JSON.stringify(sorted)}.find(([f]) => (fs.realpathSync(p) + "/").startsWith(f));
fs.statSync = (p, ...a) => { const s = stat(p, ...a); if (s) s.dev = of(p)[1]; return s; };
fs.statfsSync = (p) => ({ bsize: 4096, blocks: 1e9, bfree: 1e9, bavail: of(p)[2] * 256 });
net.Server.prototype.listen = function (p, ...a) { return listen.call(this, p === ${LEAD_PORT} ? ${port} : p, ...a); };
`);
  writeFileSync(join(at, "node"), `#!/bin/sh\nexec ${Bun.which("node")} --require ${join(at, "around.cjs")} "$@"\n`, { mode: 0o755 });
  return join(at, "node");
}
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
  const settings: Record<string, string> = { KIT: kit, BIN: join(d, "bin/mission"), CONFIG: join(d, "config.json"), DAEMON_HOME: home, SERVER: join(d, "server"), PLUGIN: join(d, "plugin"), LEDGERS: join(d, "led"), BACKUP: join(d, "backup"), NODE: realNode(d), UNIT: "", ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, v.replaceAll("@", d)])) };
  writeFileSync(join(d, "settings"), Object.entries(settings).map(([k, v]) => k + "=" + v + "\n").join(""));
  const all = (at = d): string[] => readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(at, e.name)) : [join(at, e.name) + " " + sum(readFileSync(join(at, e.name), "utf8"))])).sort();
  return { d, kit, home, all, run: (step: string, ...a: string[]) => { const r = spawnSync("sh", [SCRIPT, step, join(d, "settings"), ...a], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, CLAUDE_CODE_OAUTH_TOKEN: "made-up-shell" } }); return { code: r.status, out: r.stdout + r.stderr }; } };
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

/** That machine with other disks, or the leads' port moved to a given one; its npm writes down what it was asked, puts a marker in the
 *  cache it was given, and fails. */
function around(h: ReturnType<typeof host>, disks: Disk[], port = 0) {
  const at = join(h.d, "node"), said = join(at, "npm-said"); realNode(h.d, disks, port);
  writeFileSync(join(at, "npm"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${said}\nmkdir -p "$3" && echo made-up > "$3/marker" || exit 9\necho wrote >> ${said}\nexit 1\n`, { mode: 0o755 });
  return { npmSaid: () => readFileSync(said, "utf8").trim().split("\n"), run: (step: string, env: Record<string, string> = {}) => {
    const r = spawnSync("sh", [SCRIPT, step, join(h.d, "settings")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: h.d, ...env } }), out = r.stdout + r.stderr;
    return { code: r.status, out, room: out.split("\n").filter((l) => l.includes(" room on the disk of ")) }; } };
}
/** The room that look says a disk needs, in MB. */
const needs = (room: string[], folder: string): number => Number(new RegExp(`room on the disk of ${folder}: an install needs (\\d+) MB`).exec(room.join("\n"))?.[1] ?? NaN);
/** What a full kit weighs here: a command of 40 MB and a plugin of 30. */
function heavy(h: ReturnType<typeof host>): void {
  const bin = join(h.kit, "mission"), sums = join(h.kit, "SHA256SUMS"), was = readFileSync(bin), now = Buffer.concat([was, randomBytes(40 * 1024 * 1024)]), sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  writeFileSync(bin, now); writeFileSync(sums, readFileSync(sums, "utf8").replace(sum(was), sum(now)));
  mkdirSync(join(h.kit, "plugin")); writeFileSync(join(h.kit, "plugin", "x"), randomBytes(30 * 1024 * 1024));
}

test("each disk by itself: look counts what an install puts on it, and one that is too small refuses the install", () => {
  // the backup, the plugin, the command, the server and /tmp: five disks
  const h = host({ BACKUP: "@/b/backup", PLUGIN: "@/p/plugin", SERVER: "@/s/new/server" }); heavy(h); rmSync(h.home, { recursive: true });
  for (const x of ["b", "p", "s"]) mkdirSync(join(h.d, x));
  const on: Record<string, number> = { [join(h.d, "b")]: 977, [join(h.d, "p")]: 31, [join(h.d, "bin")]: 41, [join(h.d, "s")]: 1221, "/tmp": 98 };
  // what is free there: 5 MB more than it takes, and 5 MB less on one of them
  const run = (step: string, small = "") => around(h, [["/", 0, 9_000], ...Object.entries(on).map(([f, mb], i): [string, number, number] => [f + "/", i + 1, mb + (f === small ? -5 : 5)])]).run(step);
  const good = run("look"); expect([good.code, good.room.length, good.room.every((l) => l.startsWith("ok   room on the disk of "))]).toEqual([0, 5, true]);
  for (const [f, mb] of Object.entries(on)) { expect(needs(good.room, f)).toBeGreaterThanOrEqual(mb - 2); expect(needs(good.room, f)).toBeLessThanOrEqual(mb + 2); }
  const was = h.all().filter((x) => !x.includes("/node/"));
  for (const [f, mb] of Object.entries(on)) {
    const r = run("install", f); expect([f, r.code, r.room.filter((l) => !l.startsWith("ok "))]).toEqual([f, 1, [expect.stringMatching(new RegExp(`^NO   too little room on the disk of ${f}: an install needs \\d+ MB there, and ${mb - 5} MB is free$`))]]);
    expect(r.out).toContain("stop: not ready: nothing changed");
  }
  expect(h.all().filter((x) => !x.includes("/node/"))).toEqual(was);
}, 60_000);

test("one disk for all of it: the parts add up, an update counts its copies, and a server that is there takes no more room", () => {
  const fresh = host(); heavy(fresh); rmSync(fresh.home, { recursive: true });
  // the server with npm's cache of it, 1 GB to live, a trial, the new command and plugin
  const n = needs(around(fresh, [["/", 1, 9_000]]).run("look").room, "\\S+"); expect(n).toBeGreaterThan(2_360); expect(n).toBeLessThan(2_375);
  expect([around(fresh, [["/", 1, n + 1]]).run("look").code, around(fresh, [["/", 1, n - 1]]).run("look").code]).toEqual([0, 1]);
  const up = host(); writeFileSync(join(up.home, "big"), randomBytes(200 * 1024 * 1024)); const u = around(up, [["/", 1, 9_000]]), all = needs(u.run("look").room, "\\S+"); expect(all).toBeGreaterThan(2_890); expect(all).toBeLessThan(2_905);
  const at = join(up.d, "server/node_modules/@getpaseo/server"); mkdirSync(join(at, "dist/server/server/plugins"), { recursive: true }); writeFileSync(join(at, "package.json"), JSON.stringify({ type: "module", version: PIN })); writeFileSync(join(at, "dist/server/server/plugins/compiler-build.js"), "export async function compileDirectoryPlugin() {}\n");
  const has = u.run("look"); expect([has.code, all - needs(has.room, "\\S+")]).toEqual([0, expect.closeTo(1_221, -1)]);
}, 60_000);

test("npm's cache goes where look counted it, beside the new server, whatever this machine says of npm's cache", () => {
  const h = host({ SERVER: "@/s/server" }), far = join(h.d, "far away"), s = join(h.d, "s"); mkdirSync(far); mkdirSync(s); symlinkSync(far, join(h.d, ".npm"));
  // the disk of the cache that npm would take has no room: nothing is put there
  const envs: Record<string, string>[] = [{}, { npm_config_cache: join(far, "a b") }, { NPM_CONFIG_CACHE: join(far, "c") }];
  for (const env of envs) {
    const m = around(h, [["/", 1, 9_000], [far + "/", 2, 1], [s + "/", 3, 1_230]]), r = m.run("install", env), said = m.npmSaid();
    expect([r.code, r.out]).toEqual([1, expect.stringContaining(`stop: npm cannot install @getpaseo/server@${PIN}: nothing changed`)]);
    expect([r.room.length, needs(r.room, s)]).toEqual([2, 1_220]);
    expect(said[said.indexOf("--cache") + 1]).toStartWith(join(s, "server.part.")); expect(said.at(-1)).toBe("wrote");
    // npm failed: what it wrote is gone with it
    expect([readdirSync(far), readdirSync(s)]).toEqual([[], []]);
  }
  // folders above the server that were not there are gone again too
  const deep = host({ SERVER: "@/new/er/server" }), was = readdirSync(deep.d), r = around(deep, [["/", 1, 9_000]]).run("install");
  expect([r.code, r.out, readdirSync(deep.d)]).toEqual([1, expect.stringContaining(`stop: npm cannot install @getpaseo/server@${PIN}: nothing changed\n`), was]);
}, 60_000);

test("what stands beside the new server's place already is named, not written in and not taken away: a link, a folder with a file, a file", () => {
  // where the first script put npm's cache: a link to another disk there, a file there, and a file in the folder's own place
  const puts: [string, (s: string, far: string) => void][] = [
    ["a link", (s, far) => { mkdirSync(join(s, "server.part")); symlinkSync(far, join(s, "server.part/npm-cache")); }],
    ["a link in place of the folder", (s, far) => symlinkSync(far, join(s, "server.part"))],
    ["a link that leads nowhere", (s, far) => symlinkSync(join(far, "gone"), join(s, "server.part"))],
    ["a folder with a file", (s) => { mkdirSync(join(s, "server.part/npm-cache"), { recursive: true }); writeFileSync(join(s, "server.part/npm-cache/mine"), "mine"); }],
    ["a file", (s) => writeFileSync(join(s, "server.part"), "mine")],
  ];
  // npm fails, and npm puts a server there
  for (const [what, put] of puts) for (const good of [false, true]) {
    const h = host({ SERVER: "@/s/server" }), far = join(h.d, "far"), s = join(h.d, "s"); mkdirSync(far); writeFileSync(join(far, "theirs"), "theirs"); mkdirSync(s); put(s, far); mkdirSync(join(h.kit, "plugin"));
    const list = (at: string): string[] => readdirSync(at, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? [e.name + "/", ...list(join(at, e.name)).map((x) => e.name + "/" + x)] : [e.name + (e.isFile() ? " " + readFileSync(join(at, e.name), "utf8") : " link")]).sort();
    const was = [list(s), list(far)], m = around(h, [["/", 1, 9_000]]), npm = join(h.d, "node/npm");
    if (good) writeFileSync(npm, readFileSync(npm, "utf8").replace(/exit 1\n$/, `at=$5/node_modules/@getpaseo/server; mkdir -p $at/dist/server/server/plugins && echo 'export async function compileDirectoryPlugin() { throw new Error("made-up") }' > $at/dist/server/server/plugins/compiler-build.js && echo '{"type":"module"}' > $at/package.json\n`));
    const r = m.run("install"); expect([what, good, r.code, r.out]).toEqual([what, good, 1, expect.stringContaining(`info ${join(s, "server.part")} is there, maybe of an install that was ended: it is not used and stays\n`)]);
    expect(r.out).toContain(good ? "stop: the new server does not build the kit's plugin, and would run without it: made-up. Nothing changed but the new folder " + join(s, "server") : `stop: npm cannot install @getpaseo/server@${PIN}: nothing changed\n`);
    expect(m.npmSaid().at(-1)).toBe("wrote");
    expect([what, good, list(s).filter((x) => !x.startsWith("server/")), list(far), existsSync(join(s, "server"))]).toEqual([what, good, ...was, good]);
  }
}, 120_000);

test("look tries the leads' port for a new daemon, and says when another Paseo's broker may hold it", async () => {
  const says = "info port 47100 is in use here", taken = async (host: string, port = 0) => { const s = createServer(); await new Promise<void>((ok, no) => { s.on("error", no); s.listen(port, host, ok); }); const a = s.address(); if (a === null || typeof a === "string") throw new Error("no port"); return { port: a.port, end: () => new Promise((ok) => s.close(ok)) }; };
  const h = host(); rmSync(h.home, { recursive: true });
  // what stops a broker there: one on the same address, on every address, or on every address of both families
  for (const on of ["127.0.0.1", "0.0.0.0", "::"]) {
    const s = await taken(on).catch(() => undefined); if (!s) { expect(on).toBe("::"); continue; }
    try {
      const r = around(h, [["/", 1, 9_000]], s.port).run("look"); expect([on, r.code, r.out]).toEqual([on, 0, expect.stringContaining(says + ' (the broker of another Paseo that home links to?): give this host a "port" of its own in home\'s config before it is linked')]);
      // on an update it is this daemon's own broker
      if (on === "::") expect(around(host(), [["/", 1, 9_000]], s.port).run("look").out).not.toContain(says);
    } finally { await s.end(); }
    expect(around(h, [["/", 1, 9_000]], s.port).run("look").out).not.toContain(says);
  }
  // another address of this machine is no matter to a broker
  // (one that no program of this machine uses on 127.0.0.1 at the moment)
  let s = await taken("127.0.0.2"); for (let i = 0; i < 20; i++) { const free = await taken("127.0.0.1", s.port).catch(() => undefined); if (free) { await free.end(); break; } await s.end(); s = await taken("127.0.0.2"); }
  try { const r = around(h, [["/", 1, 9_000]], s.port).run("look"); expect([r.code, r.out.split("\n").filter((l) => l.includes("port 47100"))]).toEqual([0, []]); } finally { await s.end(); }
  // a port that this user may not take at all: it is not "in use", and not free either
  const a = around(h, [["/", 1, 9_000]]), cjs = join(h.d, "node/around.cjs"); writeFileSync(cjs, readFileSync(cjs, "utf8") + 'net.Server.prototype.listen = function () { process.nextTick(() => this.emit("error", Object.assign(new Error("no"), { code: "EACCES" }))); return this; };\n');
  const no = a.run("look"); expect([no.code, no.out]).toEqual([0, expect.stringContaining("info port 47100 could not be tried here (EACCES): when another program holds it, give this host a \"port\" of its own")]); expect(no.out).not.toContain(says);
}, 60_000);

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

test("a kit whose plugin the Paseo server does not build is refused, with nothing changed", () => {
  const h = host(), at = join(h.d, "server/node_modules/@getpaseo/server"), plugins = join(at, "dist/server/server/plugins"); mkdirSync(plugins, { recursive: true }); mkdirSync(join(h.kit, "plugin"));
  writeFileSync(join(at, "package.json"), JSON.stringify({ type: "module", version: PIN }));
  const builder = (does: string) => { writeFileSync(join(plugins, "compiler-build.js"), `export async function compileDirectoryPlugin(...of) { ${does} }\n`); };
  builder(`if (of.join() !== ${JSON.stringify([join(h.kit, "plugin"), PIN].join())}) throw new Error("asked for " + of);`);
  const good = h.run("look"); expect([good.code, good.out]).toEqual([0, expect.stringContaining("ok   that server builds the kit's plugin")]);
  builder('throw new Error("Build failed with 1 error:\\nerror: Node module cannot be imported into the plugin shared bundle: node:crypto");');
  for (const step of ["look", "install"]) {
    const was = h.all(), r = h.run(step); expect([step, r.code, h.all()]).toEqual([step, 1, was]);
    expect(r.out).toContain("that server does not build the kit's plugin, and would run without it: Build failed with 1 error: error: Node module cannot be imported into the plugin shared bundle: node:crypto"); expect(r.out).toContain("not ready");
  }
  // killed, with no word of its own
  builder('process.kill(process.pid, "SIGKILL"); await new Promise(() => {});');
  expect(h.run("look").out).toContain("that server does not build the kit's plugin, and would run without it: its builder ended with 137 and no word\n");
}, 60_000);

test("a builder that stands still is ended after 120 s with what it started, and the look says so, not that the plugin is wrong", () => {
  const h = host(), at = join(h.d, "server/node_modules/@getpaseo/server"), plugins = join(at, "dist/server/server/plugins"), pids = join(h.d, "pids"); mkdirSync(plugins, { recursive: true }); mkdirSync(join(h.kit, "plugin"));
  writeFileSync(join(at, "package.json"), JSON.stringify({ type: "module", version: PIN }));
  writeFileSync(join(plugins, "compiler-build.js"), `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
export async function compileDirectoryPlugin() { writeFileSync(${JSON.stringify(pids)}, process.pid + " " + spawn("sleep", ["60"]).pid); await new Promise((ok) => setTimeout(ok, 60_000)); }\n`);
  // the real timeout, with 2 s in place of the 120 that the script asks for
  writeFileSync(join(h.d, "bin/timeout"), `#!/bin/sh\n[ "$1 $2 $3" = "-k 5 120" ] || exec ${Bun.which("timeout")} "$@"\nshift 3; exec ${Bun.which("timeout")} -k 5 2 "$@"\n`, { mode: 0o755 });
  const from = Date.now(), r = spawnSync("sh", [SCRIPT, "look", join(h.d, "settings")], { encoding: "utf8", env: { PATH: join(h.d, "bin") + ":" + process.env.PATH, HOME: h.d } });
  expect([r.status, r.stdout]).toEqual([1, expect.stringContaining("NO   that server did not say in 120 s if it builds the kit's plugin (it stands still, or this machine is too loaded: try again)\n")]);
  expect(r.stdout).not.toContain("would run without it"); expect(Date.now() - from).toBeLessThan(30_000);
  for (const pid of readFileSync(pids, "utf8").split(" ")) expect(existsSync("/proc/" + pid) && !/^\d+ \(.*\) Z/.test(readFileSync("/proc/" + pid + "/stat", "utf8"))).toBe(false);
}, 60_000);

test("a builder that stands still and does not end by the signal is killed, and the look says the same", () => {
  const h = host(), at = join(h.d, "server/node_modules/@getpaseo/server"), plugins = join(at, "dist/server/server/plugins"); mkdirSync(plugins, { recursive: true }); mkdirSync(join(h.kit, "plugin"));
  writeFileSync(join(at, "package.json"), JSON.stringify({ type: "module", version: PIN }));
  writeFileSync(join(plugins, "compiler-build.js"), 'export async function compileDirectoryPlugin() { process.on("SIGTERM", () => {}); await new Promise((ok) => setTimeout(ok, 60_000)); }\n');
  // 1 s and 1 s more in place of 120 and 5; each second of the clock counts as 100
  writeFileSync(join(h.d, "bin/timeout"), `#!/bin/sh\n[ "$1 $2 $3" = "-k 5 120" ] || exec ${Bun.which("timeout")} "$@"\nshift 3; exec ${Bun.which("timeout")} -k 1 2 "$@"\n`, { mode: 0o755 });
  writeFileSync(join(h.d, "bin/date"), `#!/bin/sh\n[ "$*" = +%s ] || exec ${Bun.which("date")} "$@"\nexpr $(${Bun.which("date")} +%s) '*' 100\n`, { mode: 0o755 });
  const r = spawnSync("sh", [SCRIPT, "look", join(h.d, "settings")], { encoding: "utf8", env: { PATH: join(h.d, "bin") + ":" + process.env.PATH, HOME: h.d } });
  expect([r.status, r.stdout]).toEqual([1, expect.stringContaining("NO   that server did not say in 120 s if it builds the kit's plugin (it stands still, or this machine is too loaded: try again)\n")]);
}, 60_000);

test("install with no server there: the one that npm puts is asked before the trial daemon; one that does not build the plugin stops it there", () => {
  const h = host(), nodes = join(h.d, "node"), made = "$5/node_modules/@getpaseo/server"; mkdirSync(join(h.kit, "plugin"));
  // a made-up npm: its server has the builder that stands in the file "builder"
  const npm = (does: string) => { writeFileSync(join(h.d, "builder"), `export async function compileDirectoryPlugin() { ${does} }\n`);
    writeFileSync(join(nodes, "npm"), `#!/bin/sh\n[ "$1 $2 $4" = "install --cache --prefix" ] || exit 1\nmkdir -p "$3" ${made}/dist/server/server/plugins && cp ${h.d}/builder ${made}/dist/server/server/plugins/compiler-build.js && echo '{"type":"module","version":"${PIN}"}' > ${made}/package.json\n`, { mode: 0o755 }); };
  npm('throw new Error("Node module cannot be imported");');
  // the kit's command starts no daemon, so no install goes past the trial
  const sums = join(h.kit, "SHA256SUMS"), cmd = '#!/bin/sh\n[ "$1" = daemon ] && exit 1\n[ "$1" = road ] && echo "it runs here"\nexit 0\n'; writeFileSync(join(h.kit, "mission"), cmd);
  writeFileSync(sums, readFileSync(sums, "utf8").replace(/\S+(?=  mission\n)/, createHash("sha256").update(cmd).digest("hex")));
  const old = h.all(), r = h.run("install");
  expect([r.code, r.out]).toEqual([1, expect.stringContaining("stop: the new server does not build the kit's plugin, and would run without it: Node module cannot be imported. Nothing changed but the new folder " + join(h.d, "server") + "\n")]);
  expect(readdirSync(join(h.d, "server"))).toEqual(["node_modules"]);
  expect(r.out).not.toContain("does not run here"); expect(h.all().filter((x) => !x.startsWith(join(h.d, "server") + "/"))).toEqual(old);
  // one that builds it: the install goes on to the trial daemon
  rmSync(join(h.d, "server"), { recursive: true }); npm("");
  const good = h.run("install"); expect([good.code, good.out]).toEqual([1, expect.stringContaining("the new server does not run here: nothing changed")]);
}, 60_000);

test("a settings line that is not known, a path that is not full and one with shell signs are refused; undo and keep need an install", () => {
  for (const [more, why] of [[{ HOME: "/x" }, "a line that is not known: HOME"], [{ BIN: "bin/mission" }, "BIN is not a full path"], [{ BIN: "/x/$(id)" }, "BIN has a character this script does not take"]] as const) {
    const r = host(more as unknown as Record<string, string>).run("look"); expect([r.code, r.out]).toEqual([1, expect.stringContaining(why)]);
  }
  const h = host(); expect(h.run("undo")).toEqual({ code: 1, out: "stop: no install in " + join(h.d, "backup") + "\n" });
  expect(h.run("keep").out).toContain("no install waits for it (it is at: nothing)");
}, 30_000);

/** A container for the script: made-up commands whose daemon is a `sleep`, an old daemon home, and an install that stands
 *  at "ready", as right before the container ends. broken: the new command's daemon does not start. */
const command = (name: string, o: { start?: string; status?: string; lead?: string } = {}) => `#!/bin/sh
# ${name}
h=$(sed -n 's/.*"daemonHome": *"\\([^"]*\\)".*/\\1/p' "$MISSION_CONFIG")
case "$1 $2" in
  "daemon start") ${o.start ?? ""} [ -f $h/config.json ] || echo '{"version":1,"daemon":{"relay":{"enabled":true}}}' > $h/config.json
    env -i PASEO_HOME=$h sleep 60 > /dev/null 2>&1 & p=$!
    # like Paseo, it has its number written only when it runs as itself
    while kill -0 $p 2> /dev/null && ! grep -qz '^PASEO_HOME=' /proc/$p/environ; do sleep 0.01; done; echo '{"pid":'$p'}' > $h/paseo.pid ;;
  "daemon stop") kill $(sed 's/[^0-9]//g' $h/paseo.pid) ;;
  "daemon status") echo "${o.status ?? "controller: on the home machine"}" ;;
  "lead-mcp ") ${o.lead ?? "exit 3"} ;;
  "road try/one") echo "it runs here" ;;
esac
`;
const alive = (home: string) => { try { process.kill(JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).pid, 0); return true; } catch { return false; } };
function container(broken = false, more: Record<string, string> = {}) {
  const w = join(tmpdir(), "x"), h = host({ WORKER: w, ...more }), d = h.d, worker = join(d, "start-worker"), backup = join(d, "backup"), settings = join(d, "settings");
  writeFileSync(settings, readFileSync(settings, "utf8").replace("WORKER=" + w, "WORKER=" + worker));
  writeFileSync(join(h.kit, "mission"), command("new", broken ? { start: "exit 1;" } : {}), { mode: 0o755 });
  writeFileSync(join(d, "bin/mission"), command("old"), { mode: 0o755 });
  writeFileSync(join(d, "config.json"), JSON.stringify({ projects: {}, daemon: "own", daemonHome: h.home }));
  writeFileSync(join(h.home, "server-id"), "srv_made-up");
  writeFileSync(worker, `#!/usr/bin/env bash\necho "the old start script $*"\nenv > ${d}/its-env\n`, { mode: 0o755 });
  const files = [join(d, "bin/mission"), join(d, "config.json"), worker, join(h.home, "config.json"), join(h.home, "server-id")], read = () => files.map((f) => readFileSync(f, "utf8")), was = read();
  mkdirSync(backup);
  copyFileSync(worker, join(backup, "start-worker")); copyFileSync(SCRIPT, join(backup, "linked-host.sh")); copyFileSync(settings, join(backup, "settings"));
  writeFileSync(join(backup, "state"), "ready\n");
  writeFileSync(worker, h.run("worker").out); copyFileSync(worker, join(backup, "start-worker.linked"));
  stops.push(() => { spawnSync("sh", ["-c", 'kill $(sed "s/[^0-9]//g" "$1")', "sh", join(h.home, "paseo.pid")]); });
  const start = (more: Record<string, string> = {}) => { const r = spawnSync("bash", [worker, "its", "words"], { encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "", HOME: d, CLAUDE_CODE_OAUTH_TOKEN: "made-up-shell", ...more } }); return { code: r.status, out: r.stdout + r.stderr }; };
  return { ...h, worker, backup, read, was, start, state: () => readFileSync(join(backup, "state"), "utf8").trim(), set: (s: string) => { writeFileSync(join(backup, "state"), s + "\n"); }, log: () => readFileSync(backup + ".log", "utf8") };
}

test("a container: look refuses one whose first process is not the start script, a slice beside it, and a start script that is not there; nothing changes", () => {
  const h = host({ WORKER: "/nowhere/start-worker", UNIT: "some-slice" }), was = h.all(), r = h.run("install");
  for (const why of ["the first process here is not /nowhere/start-worker", "UNIT and WORKER do not go together", "there is no start script /nowhere/start-worker"]) expect(r.out).toContain(why);
  expect([r.code, h.all()]).toEqual([1, was]);
}, 30_000);

test("a container start makes the change and checks it; with no keep the old files and the old start script are back, in the same start", () => {
  const c = container(); expect(c.run("boot").code).toBe(0); expect(c.state()).toBe("waiting");
  writeFileSync(join(c.backup, "until"), "1\n");
  const r = c.start({ MISSION_LOOKS: "7", PASEO_LISTEN: "of the container", MISSION_CONFIG: join(c.d, "config.json") });
  expect(c.log()).toContain("it runs. See it from home, then: keep");
  expect(r).toEqual({ code: 0, out: "the old start script its words\n" });
  expect([c.state(), c.read()]).toEqual(["back", c.was]);
  // it gets the words that the container gave, which Mission's own commands go without
  const its = readFileSync(join(c.d, "its-env"), "utf8").split("\n").filter((l) => /^(MISSION|PASEO|CLAUDE)_/.test(l)).sort();
  expect(its).toEqual(["CLAUDE_CODE_OAUTH_TOKEN=made-up-shell", "MISSION_CONFIG=" + join(c.d, "config.json"), "MISSION_LOOKS=7", "PASEO_LISTEN=of the container"]);
  // what the new daemon left stays to be read
  expect(JSON.parse(readFileSync(join(c.backup, "failed/config.json"), "utf8")).linkedHost).toBe(true);
}, 60_000);

test("a new daemon that does not start, and a change that containers starts did not come through, go back; a way back that cannot work ends", () => {
  const b = container(true), r = b.start();
  expect(r).toEqual({ code: 0, out: "the old start script its words\n" });
  expect(b.log()).toContain("FAIL the new daemon does not start");
  expect([b.state(), b.read()]).toEqual(["back", b.was]);
  const n = container(); n.set("changing"); writeFileSync(join(n.backup, "tries"), "3\n");
  expect(n.start().out).toBe("the old start script its words\n");
  expect(n.log()).toContain("3 container starts did not come through it");
  expect([n.state(), n.read()]).toEqual(["back", n.was]);
  const s = container(true); rmSync(join(s.backup, "start-worker"));
  expect(s.run("boot").code).toBe(3);
  expect(s.state()).toBe("stuck");
}, 60_000);

test("undo-stopped puts a standing container's files back from its machine, with other paths and no node; it needs to know where the folder is", () => {
  const c = container(); expect(c.run("boot").code).toBe(0); expect(c.state()).toBe("waiting");
  // a process that runs the start script: this container's, or, with the same path in a folder of its own, another one's
  const runs = (w: string) => { const p = Bun.spawn(["sh", "-c", "sleep 60; :", "x", w, "y"], { stdout: "ignore" }); stops.push(() => { p.kill(); }); };
  runs(c.worker); expect(c.run("undo-stopped", c.d + "=" + c.d).out).toContain("the container still runs"); expect(c.state()).toBe("waiting");
  // the paths inside are other ones than here
  const inside = "/made-up/inside", settings = join(c.d, "settings"); runs(inside + "/start-worker"); for (const f of [settings, join(c.backup, "settings")]) writeFileSync(f, readFileSync(settings, "utf8").replaceAll("=" + c.d, "=" + inside));
  const tools = join(c.d, "tools"); mkdirSync(tools);
  for (const t of ["sh", "cp", "mv", "rm", "mkdir", "cat", "chown", "stat", "grep", "id", "date", "sed", "env", "tr", "head", "sync", "realpath", "dirname", "basename"]) symlinkSync(Bun.which(t) ?? "", join(tools, t));
  const undo = (map: string) => { const r = spawnSync(join(tools, "sh"), [SCRIPT, "undo-stopped", settings, map], { encoding: "utf8", env: { PATH: tools } }); return { code: r.status, out: r.stdout + r.stderr }; };
  expect(undo("/other=" + c.d).out).toContain("is not under /other");
  expect(c.state()).toBe("waiting");
  expect(undo(inside + "=" + c.d)).toEqual({ code: 0, out: "back as before, the start script too. Start the container by its unit\n" });
  expect([c.state(), c.read()]).toEqual(["back", c.was]);
  expect(undo(inside + "=" + c.d).out).toContain("taken back already");
}, 60_000);

/** In a shim of a command: ends linked-host.sh, which called it, and not the start script. */
const KILL_STEP = "p=$PPID; l=; while tr '\\0' ' ' < /proc/$p/cmdline | grep -q '^sh .*linked-host.sh'; do l=\"$l $p\"; p=$(sed -n 's/^PPid:[^0-9]*//p' /proc/$p/status); done; kill -9 $l; exit 1";
/** The end of a container ends its daemon too. One that lives on would be taken for the next start's, and nobody could stop it. */
async function containerEnds(home: string) {
  if (alive(home)) process.kill(JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).pid, "SIGKILL");
  expect(await upTo(() => !alive(home))).toBe(true);
}
/** One more install on the same container, at a new start of it, on top of what stands there, up to the wait for keep. */
async function second(c: ReturnType<typeof container>, n: number | string) {
  await containerEnds(c.home);
  const S = (f: string) => join(c.d, f), two = S("backup-" + n), state = () => readFileSync(join(two, "state"), "utf8").trim();
  const run = (step: string) => { const r = spawnSync("sh", [SCRIPT, step, S("settings-2")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: c.d } }); return { status: r.status, stdout: r.stdout }; };
  writeFileSync(S("settings-2"), readFileSync(S("settings"), "utf8").replace(/^BACKUP=.*$/m, "BACKUP=" + two).replace(/^PLUGIN=.*$/m, "PLUGIN=" + S("plugin-" + n)));
  mkdirSync(two); copyFileSync(c.worker, join(two, "start-worker")); copyFileSync(SCRIPT, join(two, "linked-host.sh")); copyFileSync(S("settings-2"), join(two, "settings"));
  writeFileSync(join(two, "state"), "ready\n"); writeFileSync(c.worker, run("worker").stdout); copyFileSync(c.worker, join(two, "start-worker.linked"));
  expect(run("boot").status).toBe(0); expect(state()).toBe("waiting");
  return { two, run, state };
}
const upTo = async (f: () => boolean) => { for (const end = Date.now() + 60_000; Date.now() < end; await Bun.sleep(30)) if (f()) return true; return false; };

test("undo of an install that a newer one stands on is refused and changes nothing; after the newer one's undo it goes", async () => {
  const c = container(); expect(c.run("boot").code).toBe(0); expect(c.run("keep").out).toContain("kept"); const first = c.read();
  const b = await second(c, "b"); expect(b.run("keep").stdout).toContain("kept"); const newer = c.read(); expect(newer).not.toEqual(first);
  const no = c.run("undo"); expect(no.code).toBe(1); expect(no.out).toContain(`a newer install stands on this one (${b.two}): take that one back first`);
  expect([c.state(), b.state(), c.read()]).toEqual(["kept", "kept", newer]);
  expect(b.run("undo").status).toBe(0); const box = spawn("bash", [c.worker], { detached: true, stdio: "ignore", env: { PATH: process.env.PATH ?? "", HOME: c.d } });
  try { expect(await upTo(() => b.state() === "back" && alive(c.home))).toBe(true); } finally { try { process.kill(-(box.pid ?? 0), "SIGKILL"); } catch { /* it ended */ } }
  expect([c.state(), c.read()]).toEqual(["kept", first]);
  expect(c.run("undo").code).toBe(0); expect(c.start()).toEqual({ code: 0, out: "the old start script its words\n" }); expect([c.state(), c.read()]).toEqual(["back", c.was]);
}, 120_000);

test("a folder above the copies became a link since the install: its undo goes, and that of an install under a newer one is still refused", async () => {
  const c = container(), real = c.d + "-moved"; roots.push(real); expect(c.run("boot").code).toBe(0); expect(c.run("keep").out).toContain("kept"); const first = c.read();
  const b = await second(c, "b"); expect(b.run("keep").stdout).toContain("kept"); renameSync(c.d, real); symlinkSync(real, c.d);
  const no = c.run("undo"); expect(no.code).toBe(1); expect(no.out).toContain("a newer install stands on this one"); expect([c.state(), b.state()]).toEqual(["kept", "kept"]);
  expect(b.run("undo").status).toBe(0); expect(b.state()).toBe("undoing");
  const box = spawnSync("sh", [SCRIPT, "return", join(c.d, "settings-2")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: c.d } }); expect(box.status).toBe(10); expect([b.state(), c.read()]).toEqual(["back", first]);
  const u = c.run("undo"); expect([u.code, c.state()]).toEqual([0, "undoing"]);
}, 120_000);

test("a way back that is stuck with the old start script back already: undo wakes the container that waits, and the old one runs", async () => {
  const c = container(), shim = join(c.d, "shim"), S = join(c.backup, "state"); mkdirSync(shim); expect(c.run("boot").code).toBe(0);
  // two tries failed; the third is killed (linked-host.sh alone) between the start script's rename and the word "back"
  c.set("undoing"); writeFileSync(join(c.backup, "tries"), "2\n"); writeFileSync(join(c.d, "armed"), "");
  writeFileSync(join(shim, "mv"), `#!/bin/sh
[ ! -e ${c.d}/armed ] || [ "$2" != ${S} ] || [ -e ${c.backup}/start-worker ] || { rm ${c.d}/armed; ${KILL_STEP}; }
exec ${Bun.which("mv")} "$@"\n`, { mode: 0o755 });
  const box = spawn("bash", [c.worker, "its", "words"], { detached: true, env: { PATH: shim + ":" + (process.env.PATH ?? ""), HOME: c.d } }); let out = ""; box.stdout.on("data", (x) => { out += x; });
  try {
    expect(await upTo(() => c.state() === "stuck")).toBe(true); expect([existsSync(join(c.d, "armed")), existsSync(join(c.backup, "start-worker")), box.exitCode]).toEqual([false, false, null]);
    // given twice, as somebody does who sees nothing for some seconds: the second one waits as long, and does not take the word off
    const undo = () => { const u = spawn("sh", [SCRIPT, "undo", join(c.d, "settings")], { env: { PATH: process.env.PATH ?? "", HOME: c.d } }); let said = ""; u.stdout.on("data", (x) => { said += x; }); return new Promise((done) => u.on("close", (code) => { done([code, said]); })); };
    const one = undo(); await Bun.sleep(1500); const two = undo(); expect(await Promise.all([one, two])).toEqual([[0, "it was taken back already\n"], [0, "it was taken back already\n"]]);
    expect(await upTo(() => box.exitCode !== null)).toBe(true); expect(out).toContain("the old start script its words"); expect([box.exitCode, c.state(), c.read()]).toEqual([0, "back", c.was]);
  } finally { try { process.kill(-(box.pid ?? 0), "SIGKILL"); } catch { /* it ended */ } }
}, 120_000);

test("undo by hand, two at once, while the container takes itself back: each undo ends well, and all is back", async () => {
  const c = container(), shim = join(c.d, "shim"); mkdirSync(shim); expect(c.run("boot").code).toBe(0); writeFileSync(join(c.backup, "until"), "1\n");
  // a slow disk: what one of them writes stands half done while the other one writes
  writeFileSync(join(shim, "sync"), `#!/bin/sh\nsleep 0.2\nexec ${Bun.which("sync")} "$@"\n`, { mode: 0o755 }); const env = { PATH: shim + ":" + (process.env.PATH ?? ""), HOME: c.d };
  const box = spawn("bash", [c.worker], { stdio: "ignore", env }), said: string[] = [];
  const undo = async () => {
    const u = spawn("sh", [SCRIPT, "undo", join(c.d, "settings")], { env }); let out = ""; u.stdout.on("data", (x) => { out += x; }); u.stderr.on("data", (x) => { out += x; });
    const code = await new Promise((done) => u.on("close", done)); said.push(out.trim()); expect([code, out]).toEqual([0, out]);
  };
  for (let i = 0; i < 60 && !said.at(-1)?.includes("taken back already"); i++) await Promise.all([undo(), undo()]);
  expect(said.length).toBeGreaterThan(1); expect(said.at(-1)).toBe("it was taken back already");
  if (box.exitCode === null) await new Promise((done) => box.on("exit", done));
  expect([c.state(), c.read()]).toEqual(["back", c.was]);
}, 60_000);

test.each(["container", "step"])("a second install of the same container: its %s killed at any copy or rename of its way back, undo ends with the first install's files, and that one can still be taken back", async (what) => {
  const c = container(), d = c.d, shim = join(d, "shim"), S = (f: string) => join(d, f); mkdirSync(shim);
  expect(c.run("boot").code).toBe(0); expect(c.run("keep").out).toContain("kept"); const first = c.read(); expect(first).not.toEqual(c.was);
  // ends the whole container (its process group), or linked-host.sh alone, right before the copy or rename with the number in "armed"
  const kill = what === "container" ? "kill -9 0" : KILL_STEP;
  for (const x of ["cp", "mv"]) writeFileSync(join(shim, x), `#!/bin/sh
if [ -e ${d}/armed ]; then n=$(($(cat ${d}/n) + 1)); echo $n > ${d}/n; [ $n != $(cat ${d}/armed) ] || { echo "$*" > ${d}/killed; ${kill}; }; fi
exec ${Bun.which(x)} "$@"\n`, { mode: 0o755 });
  const start = () => { const p = spawn("bash", [c.worker], { detached: true, stdio: "ignore", env: { PATH: shim + ":" + (process.env.PATH ?? ""), HOME: d } }); return { end: () => { try { process.kill(-(p.pid ?? 0), "SIGKILL"); } catch { /* it ended */ } }, ended: () => p.exitCode !== null || p.signalCode !== null }; };
  // the first round is not killed: it says how many there are. The step alone: only at the last ones (the very last is the old
  // start script's own), where the old start script is back
  const killed: string[] = []; let all = 0;
  for (let n = 0; n <= all; n = n === 0 && what === "step" ? all - 2 : n + 1) {
    const { two, run, state } = await second(c, n); expect(c.read()).not.toEqual(first);
    // no keep in time
    writeFileSync(join(two, "until"), "1\n"); rmSync(S("killed"), { force: true }); writeFileSync(S("n"), "0"); writeFileSync(S("armed"), String(n));
    // the next start of the container: the daemon that lives after it is the new one, not one from before
    await containerEnds(c.home); expect([n, alive(c.home)]).toEqual([n, false]);
    const over = () => state() === "stuck" || (state() === "back" && alive(c.home)), cut = start();
    expect([n, await upTo(() => cut.ended() || existsSync(S("killed")) || over())]).toEqual([n, true]); rmSync(S("armed"));
    const at = existsSync(S("killed")) ? readFileSync(S("killed"), "utf8").trim().replaceAll(two, "BACKUP").replaceAll(d, "").replace(/\.\d+\.new/, ".new") : "";
    if (at !== "") {
      killed.push(at); if (what === "container") cut.end();
      expect([at, run("undo").status]).toEqual([at, 0]);
      // a container is started again; one of which only the step was killed goes on by itself
      const again = what === "container" ? start() : cut; await upTo(over); again.end();
      expect([at, run("undo").stdout]).toEqual([at, "it was taken back already\n"]);
    }
    expect([at, state(), c.read()]).toEqual([at, "back", first]);
    cut.end(); if (n === 0) all = Number(readFileSync(S("n"), "utf8")); else expect([n, at]).not.toEqual([n, ""]);
  }
  // the two that count: between the start script's rename and the word that all is back
  const i = killed.indexOf("BACKUP/start-worker /start-worker"); expect(i).not.toBe(-1); expect(killed[i + 1]).toBe("BACKUP/state.new BACKUP/state");
  expect(c.run("undo").code).toBe(0);
  expect(c.start()).toEqual({ code: 0, out: "the old start script its words\n" });
  expect([c.state(), c.read()]).toEqual(["back", c.was]);
}, 300_000);

/** A machine with no container: an old daemon that runs, and an install that stands at "ready" with made-up commands
 *  (install itself takes no script for a command). PATH has a cp that stands still while the file "hold" is there. */
function plain(more: Record<string, string> = {}) {
  const h = host(more), d = h.d, bin = join(d, "bin/mission"), config = join(d, "config.json"), backup = join(d, "backup"), shim = join(d, "shim");
  mkdirSync(shim); mkdirSync(backup);
  writeFileSync(join(shim, "cp"), `#!/bin/sh\necho "$*" >> ${d}/copies\nwhile [ -e ${d}/hold ]; do sleep 0.1; done\nexec ${Bun.which("cp")} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(h.kit, "mission"), command("new"), { mode: 0o755 });
  writeFileSync(bin, command("old", { status: "controller: running", lead: `touch ${d}/a-controller; sleep 5` }), { mode: 0o755 });
  writeFileSync(config, JSON.stringify({ projects: {}, daemon: "own", daemonHome: h.home })); writeFileSync(join(h.home, "server-id"), "srv_made-up");
  const env = { PATH: shim + ":" + (process.env.PATH ?? ""), HOME: d }, files = [bin, config, join(h.home, "config.json"), join(h.home, "server-id")], read = () => files.map((f) => readFileSync(f, "utf8")), was = read();
  copyFileSync(SCRIPT, join(backup, "linked-host.sh")); copyFileSync(join(d, "settings"), join(backup, "settings")); writeFileSync(join(backup, "path"), env.PATH + "\n"); writeFileSync(join(backup, "state"), "ready\n");
  spawnSync(bin, ["daemon", "start"], { env: { ...env, MISSION_CONFIG: config } });
  const state = () => { try { return readFileSync(join(backup, "state"), "utf8").trim(); } catch { return ""; } };
  const run = (step: string) => { const r = spawnSync("sh", [SCRIPT, step, join(d, "settings")], { encoding: "utf8", env, timeout: 60_000 }); return { code: r.status, out: r.stdout + r.stderr }; };
  /** the processes of a step of this install, by their own words */
  const pids = (step: string) => readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { return readFileSync(join("/proc", p, "cmdline"), "utf8").split("\0").slice(1, 4).join(" ").endsWith(`linked-host.sh ${step} ${join(backup, "settings")}`) || readFileSync(join("/proc", p, "cmdline"), "utf8").includes(`linked-host.sh\0${step}\0${join(d, "settings")}`); } catch { return false; } }).map(Number);
  const kill = (step: string) => { const l = pids(step); for (const p of l) { try { process.kill(p, "SIGKILL"); } catch { /* it ended */ } } return l.length; };
  const until = async (f: () => boolean, s = 40) => { for (const end = Date.now() + s * 1000; Date.now() < end; await Bun.sleep(50)) if (f()) return true; return f(); };
  stops.push(() => { rmSync(join(d, "hold"), { force: true }); for (let i = 0; i < 3; i++) { kill("watch"); kill("go"); } spawnSync("sh", ["-c", 'kill $(sed "s/[^0-9]//g" "$1")', "sh", join(h.home, "paseo.pid")]); });
  return { ...h, bin, backup, read, was, run, state, pids, kill, until, runs: () => alive(h.home), log: () => readFileSync(backup + ".log", "utf8") };
}

test("no container: an install that is killed in the middle goes on by itself, and one that is killed on its way back too", async () => {
  const p = plain(); writeFileSync(join(p.d, "hold"), ""); expect(p.run("resume").code).toBe(0);
  expect(await p.until(() => p.state() === "copying" && !p.runs() && p.pids("go").length > 0)).toBe(true);
  expect(p.kill("go")).toBeGreaterThan(0); rmSync(join(p.d, "hold"));
  expect(await p.until(() => p.state() === "waiting")).toBe(true);
  expect([p.runs(), readFileSync(p.bin, "utf8")]).toEqual([true, command("new")]);
  // the watcher itself is started again by the install
  expect(p.kill("watch")).toBeGreaterThan(0); expect(await p.until(() => p.pids("watch").length > 0)).toBe(true);
  expect(p.run("undo").code).toBe(0);
  expect(await p.until(() => p.state() === "back")).toBe(true);
  expect([p.runs(), p.read()]).toEqual([true, p.was]);
  expect(await p.until(() => p.pids("go").length + p.pids("watch").length === 0)).toBe(true);
  expect(p.run("undo").out).toContain("taken back already");
}, 120_000);

test("no container: an install that both processes were killed of goes on with resume, or back with undo", async () => {
  for (const [step, end] of [["resume", "waiting"], ["undo", "back"]] as const) {
    const p = plain(); writeFileSync(join(p.d, "hold"), ""); expect(p.run("resume").code).toBe(0);
    expect(await p.until(() => p.state() === "copying" && !p.runs())).toBe(true);
    for (let i = 0; i < 3; i++) { p.kill("watch"); p.kill("go"); }
    rmSync(join(p.d, "hold")); await Bun.sleep(300);
    expect(p.run(step).code).toBe(0);
    expect([step, await p.until(() => p.state() === end), p.runs()]).toEqual([step, true, true]);
  }
}, 120_000);

test("a path with a slash at its end, with two in it, or through a link is the same path: the running daemon is seen, and is back after an undo", async () => {
  const p = plain({ DAEMON_HOME: "@/link//home/", BIN: "@//bin/mission", BACKUP: "@/backup/" }); symlinkSync(p.d, join(p.d, "link"));
  // (the made-up daemon has the plain path, as its own config says it)
  expect(p.run("look").out).toMatch(/Mission's daemon home is there, pid \d+ runs/);
  expect(p.run("resume").code).toBe(0);
  expect(await p.until(() => p.state() === "waiting")).toBe(true);
  expect(JSON.parse(readFileSync(join(p.d, "config.json"), "utf8")).daemonHome).toBe(p.home);
  expect(p.run("undo").code).toBe(0);
  expect(await p.until(() => p.state() === "back")).toBe(true);
  expect([p.runs(), p.read()]).toEqual([true, p.was]);
}, 120_000);

test("check starts nothing on a machine that is no linked host, and ends", () => {
  const p = plain(), at = Date.now(), r = p.run("check");
  expect(r.code).toBe(1); expect(r.out).toContain("status does not say that the controller is on the home machine");
  expect([existsSync(join(p.d, "a-controller")), Date.now() - at < 4000]).toEqual([false, true]);
}, 30_000);

test("KEEP_MIN is a decimal number of 1 to 999", () => {
  for (const [v, good] of [["08", true], ["09", true], ["015", true], ["999", true], ["0", false], ["000", false], ["1000", false], ["1.5", false], ["", false]] as const) {
    const h = host({ KEEP_MIN: v }), r = h.run("undo");
    expect([v, r.out.includes("KEEP_MIN is minutes, 1 to 999"), r.out.includes("no install in")]).toEqual([v, !good, good]);
  }
  const c = container(false, { KEEP_MIN: "08" }); expect(c.run("boot").code).toBe(0);
  const left = Number(readFileSync(join(c.backup, "until"), "utf8")) - Date.now() / 1000; expect([c.state(), left > 400 && left <= 480]).toEqual(["waiting", true]);
}, 60_000);

test("each state is through to the disk before it counts, and so are the files that it speaks for", () => {
  const c = container(), shim = join(c.d, "shim"), calls = join(c.d, "calls"); mkdirSync(shim);
  for (const x of ["sync", "mv"]) writeFileSync(join(shim, x), `#!/bin/sh\necho "${x} $* $(cat ${c.backup}/state.*.new 2>/dev/null)" >> ${calls}\nexec ${Bun.which(x)} "$@"\n`, { mode: 0o755 });
  const r = spawnSync("sh", [SCRIPT, "boot", join(c.d, "settings")], { env: { PATH: shim + ":" + (process.env.PATH ?? ""), HOME: c.d } }); expect(r.status).toBe(0);
  const did = readFileSync(calls, "utf8").trim().replace(/\.\d+\.new/g, ".new").split("\n"), S = join(c.backup, "state");
  const at = (s: string) => did.indexOf(`mv ${S}.new ${S} ${s}`);
  for (const s of ["copying", "changing", "starting", "waiting"]) { expect([s, did[at(s) - 1], did[at(s) + 1]?.trim()]).toEqual([s, `sync ${S}.new ${s}`, `sync ${c.backup}`]); }
  const whole = did.findIndex((l) => l.trim() === "sync -f " + c.backup); expect(whole > at("copying") && whole < at("changing")).toBe(true);
  for (const x of [c.home, join(c.d, "bin/mission"), join(c.d, "config.json")]) { const i = did.findIndex((l) => l.trim() === "sync -f " + x); expect([x, i > at("changing") && i < at("starting")]).toEqual([x, true]); }
}, 30_000);
