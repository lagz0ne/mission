// mission daemon: what it writes, what it gives the child, and the lines it prints, with a made-up Node; and the runner
// itself, in a real Node, against a made-up @getpaseo/server. scripts/daemon-smoke.ts starts a real daemon.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { spawnSync } from "node:child_process";

import { childEnv, daemonCmd, homeConfig, MARK, nodeOk, PIN, type Ran, RUNNER, type Runner, runNode, USAGE_DAEMON } from "../cmds/daemon.ts";

const world = (version = PIN) => {
  const d = mkdtempSync(join(tmpdir(), "mission-daemon-"));
  const server = join(d, "server"), root = join(server, "node_modules", "@getpaseo", "server");
  mkdirSync(root, { recursive: true });
  if (version !== "") writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@getpaseo/server", version }));
  return { home: join(d, "home"), server, node: "node", notOurs: [join(d, ".paseo"), d] };
};
/** a Node that says its version, then gives the runner's answer */
const fake = (answer: object, nodeV = "v24.1.0") => {
  const calls: { args: string[]; cwd: string; env: Record<string, string> }[] = [];
  const run: Runner = async (_n, args, cwd, env): Promise<Ran> => {
    calls.push({ args, cwd, env });
    return args[0] === "--version" ? { code: 0, stdout: `${nodeV}\n`, stderr: "" } : { code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: "" };
  };
  return { run, calls };
};
const io = () => { const o = { out: "", err: "" }; return { o, io: { out: (s: string) => { o.out += s; }, err: (s: string) => { o.err += s; } } }; };
const made = (w: ReturnType<typeof world>) => { mkdirSync(w.home, { recursive: true }); writeFileSync(join(w.home, MARK), ""); };

describe("mission daemon", () => {
  test("a wrong word gives the usage", async () => {
    const w = world(), { o, io: i } = io(), f = fake({});
    for (const a of [[], ["go"], ["start", "--force"], ["status", "x"]]) expect(await daemonCmd(a, w, {}, i, f.run)).toBe(2);
    expect(o.err).toBe(`${USAGE_DAEMON}\n`.repeat(4));
    expect(f.calls).toEqual([]);
  });
  test("no server: how to install it", async () => {
    const w = world(""), { o, io: i } = io();
    expect(await daemonCmd(["start"], w, {}, i, fake({}).run)).toBe(1);
    expect(o.err).toContain(`npm install --prefix ${w.server} @getpaseo/server@${PIN}`);
  });
  test("status and stop of a home not made yet: not running, and nothing is run or made", async () => {
    const w = world(""), f = fake({});
    for (const [op, code] of [["status", 3], ["stop", 0]] as const) {
      const { o, io: i } = io();
      expect(await daemonCmd([op], w, {}, i, f.run)).toBe(code);
      expect(o.out).toBe("daemon: not running\n");
    }
    expect(f.calls).toEqual([]);
    expect(existsSync(w.home)).toBe(false);
  });
  test("never another daemon's home: the ones named, and any home without the mark", async () => {
    const w = world(), f = fake({ ok: true, action: "stopped", pid: 1, forced: false });
    for (const home of w.notOurs) {
      const { o, io: i } = io();
      expect(await daemonCmd(["stop"], { ...w, home }, {}, i, f.run)).toBe(1);
      expect(o.err).toContain("is not a home Mission owns");
    }
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, "paseo.pid"), "{}");
    for (const op of ["start", "stop", "status"]) {
      const { o, io: i } = io();
      expect(await daemonCmd([op], w, {}, i, f.run)).toBe(op === "status" ? 4 : 1);
      expect(o.err).toContain(`was not made by mission daemon (no ${MARK} in it)`);
    }
    expect(f.calls).toEqual([]);
  });
  test("a relative home or server is refused: it would be another folder from another place", async () => {
    const w = world(), f = fake({});
    for (const x of [{ home: relative(process.cwd(), w.home) }, { server: relative(process.cwd(), w.server) }]) {
      const { o, io: i } = io();
      expect(await daemonCmd(["start"], { ...w, ...x }, {}, i, f.run)).toBe(1);
      expect(o.err).toContain("must be a full path");
    }
    expect(f.calls).toEqual([]);
  });
  test("an empty folder is no home yet; a file is refused", async () => {
    const w = world(), f = fake({});
    mkdirSync(w.home, { recursive: true });
    const a = io();
    expect(await daemonCmd(["status"], w, {}, a.io, f.run)).toBe(3);
    expect(a.o.out).toBe("daemon: not running\n");
    const file = join(w.server, "f"), b = io();
    writeFileSync(file, "");
    expect(await daemonCmd(["status"], { ...w, home: file }, {}, b.io, f.run)).toBe(4);
    expect(b.o.err).toContain(`cannot read ${file}`);
  });
  test("a socket path too long is refused", async () => {
    const w = world(), { o, io: i } = io();
    expect(await daemonCmd(["start"], { ...w, home: join(w.home, "x".repeat(100)) }, {}, i, fake({}).run)).toBe(1);
    expect(o.err).toContain("over 100 bytes");
  });
  test("start refuses a server at another version, and an old Node", async () => {
    const w = world("0.1.0"), { o, io: i } = io(), f = fake({ ok: true });
    expect(await daemonCmd(["start"], w, {}, i, f.run)).toBe(1);
    expect(o.err).toContain(`is 0.1.0, the command line wants ${PIN}`);
    const w2 = world(), x = io();
    expect(await daemonCmd(["start"], w2, {}, x.io, fake({ ok: true }, "v20.11.0").run)).toBe(1);
    expect(x.o.err).toContain("Node v20.11.0 is too old");
    expect([nodeOk("v22.16.0"), nodeOk("v22.15.9"), nodeOk("v23.0.0"), nodeOk("junk")]).toEqual([true, false, true, false]);
  });
  test("start makes a private, marked home with its config, runs in the server folder, prints the pid and the socket", async () => {
    const w = world(), { o, io: i } = io(), f = fake({ ok: true, spawned: true, pid: 42, listen: "/h/paseo.sock" });
    expect(await daemonCmd(["start"], w, { PATH: "/bin", PASEO_AGENT_ID: "a1", PASEO_HOME: "/live", CLAUDECODE: "1", MISSION_CONFIG: "/c" }, i, f.run)).toBe(0);
    expect(o.out).toBe("daemon: started · pid 42 · /h/paseo.sock\n");
    expect(statSync(w.home).mode & 0o777).toBe(0o700);
    expect(existsSync(join(w.home, MARK))).toBe(true);
    expect(JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"))).toEqual(homeConfig(w.home));
    const r = f.calls[1];
    expect(r.cwd).toBe(w.server);
    expect(r.args.slice(3)).toEqual(["start", w.home, join(w.server, "node_modules", "@getpaseo", "server", "dist", "scripts", "supervisor-entrypoint.js"), "300000", ""]);
    expect(r.env).toEqual({ PATH: "/bin" });
  });
  test("start keeps a config that is there only with the socket of its home", async () => {
    const w = world(), f = fake({ ok: true, spawned: false, pid: 7, listen: "/s" });
    made(w);
    writeFileSync(join(w.home, "config.json"), "{\"version\":1}");
    const { o, io: i } = io();
    expect(await daemonCmd(["start"], w, {}, i, f.run)).toBe(1);
    expect(o.err).toContain(`must have daemon.listen "unix://${join(w.home, "paseo.sock")}"`);
    const mine = JSON.stringify({ version: 1, daemon: { listen: `unix://${join(w.home, "paseo.sock")}` }, log: { level: "debug" } });
    writeFileSync(join(w.home, "config.json"), mine);
    expect(await daemonCmd(["start"], w, {}, io().io, f.run)).toBe(0);
    expect(readFileSync(join(w.home, "config.json"), "utf8")).toBe(mine);
  });
  test("the lines of start, stop and status; Paseo's own words become ours", async () => {
    const w = world();
    made(w);
    const say = async (a: string[], ans: object) => { const { o, io: i } = io(); const f = fake(ans); const code = await daemonCmd(a, w, {}, i, f.run); return [code, o.out, o.err, f.calls[1]?.args.slice(6)]; };
    expect(await say(["start"], { ok: true, spawned: false, pid: 7, listen: "/s" })).toEqual([0, "daemon: already running · pid 7 · /s\n", "", ["300000", ""]]);
    expect(await say(["stop"], { ok: true, action: "stopped", pid: 7, forced: false })).toEqual([0, "daemon: stopped · pid 7\n", "", ["60000", ""]]);
    expect(await say(["stop", "--force"], { ok: true, action: "stopped", pid: 7, forced: true })).toEqual([0, "daemon: stopped · pid 7 (killed)\n", "", ["60000", "force"]]);
    expect(await say(["stop"], { ok: true, action: "not_running", pid: null, forced: false })).toEqual([0, "daemon: not running\n", "", ["60000", ""]]);
    expect(await say(["status"], { ok: true, running: true, pid: 7, listen: "/s" })).toEqual([0, "daemon: running · pid 7 · /s\n", "", ["300000", ""]]);
    expect(await say(["status"], { ok: true, running: true, pid: 7, listen: null })).toEqual([150, "daemon: starting · pid 7\n", "", ["300000", ""]]);
    expect(await say(["status"], { ok: false, error: "boom" })).toEqual([4, "", "mission daemon: boom\n", ["300000", ""]]);
    expect(await say(["status"], { ok: true, running: false, pid: null, listen: null })).toEqual([3, "daemon: not running\n", "", ["300000", ""]]);
    const no = await say(["stop"], { ok: false, error: 'Daemon PID 7 did not stop; use --force.\nStatus: paseo daemon status --home "/x"' });
    expect(no.slice(0, 3)).toEqual([1, "", "mission daemon: Daemon PID 7 did not stop; use mission daemon stop --force.\nStatus: mission daemon status\n"]);
  });
  test("the home config: a socket in the home, nothing that reaches out, no skill sync", () => {
    expect(homeConfig("/h")).toEqual({
      version: 1,
      daemon: { listen: "unix:///h/paseo.sock", relay: { enabled: false } },
      features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } },
      agents: { skills: { selection: { mode: "custom", skills: [] } } },
    });
  });
  test("the child's environment: no marks of the caller's session, its logins kept", () => {
    // the marks seen in a lead's session (12-14)
    const marks = ["PASEO_AGENT_ID", "PASEO_AGENT_CWD", "PASEO_WORKSPACE_ID", "PASEO_LISTEN", "MISSION_CONFIG", "TASK_ACTOR", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "AI_AGENT", "CLAUDE_AGENT_SDK_VERSION",
      "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_AUTO_COMPACT_WINDOW", "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS", "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE",
      "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH", "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS"];
    const keep = { HOME: "/h", PATH: "/bin", PASEOX: "k", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1",
      CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1", CLAUDE_CODE_CLIENT_CERT: "/c", CLAUDE_CODE_CLIENT_KEY: "/k", ANTHROPIC_API_KEY: "k" };
    expect(childEnv({ ...keep, ...Object.fromEntries(marks.map((m) => [m, "x"])) })).toEqual(keep);
  });
  test("the config word daemon: own points the command line at Mission's daemon; left out, at paseoHome as before", () => {
    const d = mkdtempSync(join(tmpdir(), "mission-switch-")), main = join(import.meta.dir, "..", "cmds", "mission.ts");
    const go = (conf: object, extra: Record<string, string> = {}) => {
      writeFileSync(join(d, "config.json"), JSON.stringify({ projects: {}, ledgerDir: join(d, "led"), ...conf }));
      const r = spawnSync(process.execPath, [main, "doctor"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: join(d, "config.json"), MISSION_DAEMON_HOME: join(d, "dh"), ...extra } });
      return { code: r.status, err: r.stderr };
    };
    // no daemon runs in either: the error names the home it read
    expect(go({ daemon: "own" }).err).toContain(join(d, "dh", "paseo.pid"));
    expect(go({}).err).toContain(join(d, ".paseo", "paseo.pid"));
    expect(go({ paseoHome: join(d, "ph") }).err).toContain(join(d, "ph", "paseo.pid"));
    // PASEO_HOME still wins, as for the paseo CLI
    expect(go({ daemon: "own" }, { PASEO_HOME: join(d, "env") }).err).toContain(join(d, "env", "paseo.pid"));
    const bad = go({ daemon: "mine" });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('"daemon" is "own" or left out, not "mine"');
  });
  test("the runner, in a real Node, against a made-up daemon-control", async () => {
    const w = world(), root = join(w.server, "node_modules", "@getpaseo", "server");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@getpaseo/server", version: PIN, type: "module", exports: { "./daemon-control": "./dc.js" } }));
    writeFileSync(join(root, "dc.js"), [
      "export const startDaemonInstance = async (a) => ({ spawned: true, instance: { pid: 5, listen: null, seen: [a.home, a.command === process.execPath, a.args, a.mode, a.timeoutMs] } });",
      "export const waitForDaemonReady = async (home, o) => ({ pid: o.instance.pid, listen: JSON.stringify(o.instance.seen) + '|' + o.timeoutMs });",
      "export const stopDaemonInstance = async (home, o) => ({ action: 'stopped', pid: 5, forced: o.force === true, usedLifecycleRpc: false });",
      "export const readDaemonInstance = async (home) => (home === '/none' ? null : { pid: 5, listen: '/s' });",
    ].join("\n"));
    const go = async (...a: string[]) => { const r = await runNode(process.env.MISSION_TEST_NODE || "node", ["--input-type=module", "-e", RUNNER, ...a], w.server, { PATH: process.env.PATH ?? "" }); return r.code === 0 ? JSON.parse(r.stdout) : r; };
    expect(await go("start", "/h", "/e.js", "9", "")).toEqual({ ok: true, spawned: true, pid: 5, listen: '["/h",true,["/e.js"],"managed",9]|9' });
    expect(await go("stop", "/h", "/e.js", "9", "force")).toEqual({ ok: true, action: "stopped", pid: 5, forced: true });
    expect(await go("stop", "/h", "/e.js", "9", "")).toEqual({ ok: true, action: "stopped", pid: 5, forced: false });
    expect(await go("status", "/h", "/e.js", "9", "")).toEqual({ ok: true, running: true, pid: 5, listen: "/s" });
    expect(await go("status", "/none", "/e.js", "9", "")).toEqual({ ok: true, running: false, pid: null, listen: null });
  });
});
