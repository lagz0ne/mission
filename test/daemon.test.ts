// mission daemon: what it writes, what it gives the child, and the lines it prints, with a made-up Node; and the runner
// itself, in a real Node, against a made-up @getpaseo/server. scripts/daemon-smoke.ts starts a real daemon.
import { describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { spawn, spawnSync } from "node:child_process";

import { createScope, type Operation } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { exits } from "@tinkered/cli/test";

import { type DaemonWhere, daemonTool, type Io, MARK, PIN, type Ran, RUNNER, type Runner, USAGE_DAEMON } from "../cmds/daemon.ts";

/** the files of a home, as the command writes them */
type HomeFiles = { put: (home: string, f: string, text: string) => void; replace: (home: string, text: string, f?: string) => string; drop: (p: string, whole?: boolean) => void; read: (home: string, f: string) => string };
/** one operation of mission daemon, through a scope of its own, with a made-up runner and io when given */
const through = async <T, I>(op: Operation.Handle<T, I>, input: I, io?: Io, run?: Runner, files?: HomeFiles): Promise<Awaited<T>> => {
  const s = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), daemonTool], presets: [...(io ? [preset(daemonTool.io, () => io)] : []), ...(run ? [preset(daemonTool.runner, () => run)] : []), ...(files ? [preset(daemonTool.files, () => files)] : [])] }).ready;
  try { return await s.run(op, { input }); } finally { await s.close(); }
};
const daemonCmd = (argv: string[], where: DaemonWhere, env: Record<string, string | undefined>, io: Io, run: Runner, files?: HomeFiles) => through(daemonTool.cmd, { argv, where, env }, io, run, files);
const homeConfig = (home: string) => through(daemonTool.homeConfig, { home });
const carriedConfig = (home: string, live: Record<string, unknown>, mine: Record<string, unknown> = {}) => through(daemonTool.carriedConfig, { home, live, mine });
const childEnv = (env: Record<string, string | undefined>) => through(daemonTool.childEnv, env);
const nodeOk = (version: string) => through(daemonTool.nodeOk, version);
/** the real runner */
const runNode: Runner = async (...a) => { const s = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), daemonTool] }).ready; try { return await s.resolve(daemonTool.runner)(...a); } finally { await s.close(); } };

/** a process id that Linux gives nobody: over its highest one */
const NOBODY = 2 ** 22 + 1;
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
    expect([await nodeOk("v22.16.0"), await nodeOk("v22.15.9"), await nodeOk("v23.0.0"), await nodeOk("junk")]).toEqual([true, false, true, false]);
  });
  test("start makes a private, marked home with its config, runs in the server folder, prints the pid and the socket", async () => {
    const w = world(), { o, io: i } = io(), f = fake({ ok: true, spawned: true, pid: 42, listen: "/h/paseo.sock" });
    expect(await daemonCmd(["start"], w, { PATH: "/bin", PASEO_AGENT_ID: "a1", PASEO_HOME: "/live", CLAUDECODE: "1", MISSION_CONFIG: "/c" }, i, f.run)).toBe(0);
    expect(o.out).toBe("daemon: started · pid 42 · /h/paseo.sock\n");
    expect(statSync(w.home).mode & 0o777).toBe(0o700);
    expect(existsSync(join(w.home, MARK))).toBe(true);
    expect(JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"))).toEqual(await homeConfig(w.home));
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
  test("start puts the daemon in a scope of its own in the slice <daemonUnit>.slice, a new scope each start; a failed systemd-run says how (the human, 12-15)", async () => {
    const w = { ...world(), unit: "mission-daemon" };
    made(w);
    /** a Node and a systemd-run: start answers spawned unless it runs; systemd-run fails when told */
    const box = (running: boolean, unitFails = "") => {
      const calls: { node: string; args: string[] }[] = [];
      const run: Runner = async (node, args): Promise<Ran> => {
        calls.push({ node, args });
        if (args[0] === "--version") return { code: 0, stdout: "v24.1.0\n", stderr: "" };
        if (node === "systemd-run" && unitFails !== "") return unitFails.startsWith("Executable not found") ? { code: null, stdout: "", stderr: unitFails, unspawned: true } : { code: 1, stdout: "", stderr: `${unitFails}\n` };
        const op = args[args.indexOf(RUNNER) + 1];
        const ans = op === "status" ? { ok: true, running, pid: running ? 7 : null, listen: running ? "/s" : null } : { ok: true, spawned: !running, pid: 7, listen: "/s" };
        return { code: 0, stdout: `${JSON.stringify(ans)}\n`, stderr: "" };
      };
      return { run, calls };
    };
    const IN = "/user.slice/user-1000.slice/user@1000.service/mission.slice/mission-daemon.slice/mission-daemon-1.scope";
    const go = async (argv: string[], b: ReturnType<typeof box>, where: DaemonWhere, cg: string | null) => {
      const { o, io: i } = io();
      const s = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), daemonTool], presets: [preset(daemonTool.io, () => i), preset(daemonTool.runner, () => b.run), preset(daemonTool.procs, () => ({ unitOf: () => cg, alive: () => false }))] }).ready;
      try { return { code: await s.run(daemonTool.cmd, { input: { argv, where, env: {} } }), ...o }; } finally { await s.close(); }
    };
    // the start runs inside systemd-run --scope, in the slice, under a scope name of its own, with the same Node and words
    const a = box(false), ra = await go(["start"], a, w, IN);
    expect(ra).toEqual({ code: 0, out: "daemon: started · pid 7 · /s\n", err: "" });
    expect(a.calls.map((c) => c.node)).toEqual(["node", "systemd-run"]);
    const sr = a.calls[1]?.args ?? [];
    expect(sr.slice(0, 5)).toEqual(["--user", "--scope", "--quiet", "--collect", "--slice=mission-daemon.slice"]);
    expect(sr[5]).toMatch(/^--unit=mission-daemon-\d+-\d+$/);
    // an agent the kernel kills for memory must not make systemd stop the scope, and the daemon with it (h-mem)
    expect(sr[6]).toBe("--property=OOMPolicy=continue");
    expect(sr.slice(7)).toEqual(["--", "node", "--input-type=module", "-e", RUNNER, "start", w.home, sr[14] ?? "", "300000", ""]);
    // two starts, two scope names: what an old scope still holds blocks nothing
    const a2 = box(false);
    await new Promise((ok) => setTimeout(ok, 2));
    await go(["start"], a2, w, IN);
    expect(a2.calls[1]?.args[5]).not.toBe(sr[5]);
    // one that runs answers spawned: false (its empty scope goes); here it runs in paseo.service: the line says how to move it
    const b = box(true), rb = await go(["start"], b, w, "/user.slice/user-1000.slice/user@1000.service/app.slice/paseo.service");
    expect(rb).toEqual({ code: 0, out: "daemon: already running · pid 7 · /s\ndaemon: not in its own scope but in paseo.service: a stop or restart there ends it; mission daemon stop, then start, to move it\n", err: "" });
    // status says it too; in its slice, or where it cannot be told, only the line
    expect((await go(["status"], box(true), w, "/")).out).toContain("not in its own scope but in the root");
    expect(await go(["status"], box(true), w, IN)).toEqual({ code: 0, out: "daemon: running · pid 7 · /s\n", err: "" });
    expect(await go(["status"], box(true), w, null)).toEqual({ code: 0, out: "daemon: running · pid 7 · /s\n", err: "" });
    // with no unit (the config word "", or not Linux): as before, never systemd-run, never a word about scopes
    expect(await go(["status"], box(true), { ...w, unit: "" }, "/app.slice/paseo.service")).toEqual({ code: 0, out: "daemon: running · pid 7 · /s\n", err: "" });
    const c = box(false);
    expect((await go(["start"], c, { ...w, unit: "" }, null)).code).toBe(0);
    expect(c.calls.map((x) => x.node)).toEqual(["node", "node"]);
    // systemd-run fails: refused, with where to look; no user systemd, or no systemd-run: says so
    const f = await go(["start"], box(false, "Failed to start transient scope unit: Unit mission-daemon-1.scope was already loaded or has a fragment file."), w, null);
    expect(f).toEqual({ code: 1, out: "", err: 'mission daemon: cannot start the daemon in a scope of its own (slice mission-daemon.slice): Failed to start transient scope unit: Unit mission-daemon-1.scope was already loaded or has a fragment file.; look: systemctl --user status mission-daemon.slice. To start it without one, set "daemonUnit": "" in the config\n' });
    for (const why of ["Failed to connect to user scope bus via local transport: No such file or directory", 'Executable not found in $PATH: "systemd-run"']) {
      const n = await go(["start"], box(false, why), w, null);
      expect(n.code).toBe(1);
      expect(n.err).toContain(`${why}; the user systemd cannot be reached from here (it needs XDG_RUNTIME_DIR, and systemd-run on PATH). To start it without one, set "daemonUnit": "" in the config`);
    }
    // the runner killed by a signal (no answer, code null, no "spawn ... E..." line): the runner's end, not systemd's
    const killed = { calls: [], run: (async (_n: string, args: string[]) => (args[0] === "--version" ? { code: 0, stdout: "v24.1.0\n", stderr: "" } : { code: null, stdout: "", stderr: "" })) as Runner };
    expect(await go(["start"], killed as ReturnType<typeof box>, w, null)).toEqual({ code: 1, out: "", err: "mission daemon: the runner ended with null: \n" });
    // a name that is not a plain slice name: refused before anything runs
    for (const bad of ["a b", "mission-daemon.slice", "x.service"]) {
      const g = box(false);
      expect(await go(["start"], g, { ...w, unit: bad }, null)).toEqual({ code: 1, out: "", err: `mission daemon: daemonUnit "${bad}" is not a slice name: letters, digits, _ : and -, no suffix\n` });
      expect(g.calls).toEqual([]);
    }
  });
  test("start carries the live daemon's config: providers, plugins, Paseo's tools, relay, cors, app; Mission's own parts win", async () => {
    const w = world(), from = join(w.home, "..", "live"), f = fake({ ok: true, spawned: true, pid: 1, listen: "/s" });
    mkdirSync(from, { recursive: true });
    const live = {
      version: 1,
      daemon: { listen: "127.0.0.1:6767", mcp: { injectIntoAgents: true }, relay: { enabled: true }, cors: { allowedOrigins: ["https://app.example"] } },
      app: { baseUrl: "https://app.example" },
      pluginsEnabled: true,
      plugins: { genui: { source: "directory", path: "/p/genui", enabled: true } },
      agents: { providers: { claude: { env: { TOKEN: "t" } }, codex: { enabled: false } }, skills: { selection: { mode: "all" } } },
      features: { webUi: { enabled: true }, voiceMode: { enabled: false } },
      log: { level: "debug" },
    };
    writeFileSync(join(from, "config.json"), JSON.stringify(live));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, f.run)).toBe(0);
    const got = JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"));
    expect(got).toEqual({
      version: 1,
      daemon: { listen: `unix://${join(w.home, "paseo.sock")}`, mcp: { injectIntoAgents: true }, relay: { enabled: true }, cors: { allowedOrigins: ["https://app.example"] } },
      app: { baseUrl: "https://app.example" },
      pluginsEnabled: true,
      plugins: { genui: { source: "directory", path: "/p/genui", enabled: true } },
      agents: { providers: { claude: { env: { TOKEN: "t" } }, codex: { enabled: false } }, skills: { selection: { mode: "custom", skills: [] } } },
      features: { webUi: { enabled: false }, voiceMode: { enabled: false } },
    });
    expect(statSync(join(w.home, "config.json")).mode & 0o777).toBe(0o600);
    // at each start: a change on the live side comes along, a hand edit of Mission's is replaced
    writeFileSync(join(from, "config.json"), JSON.stringify({ ...live, pluginsEnabled: false }));
    writeFileSync(join(w.home, "config.json"), JSON.stringify({ ...got, app: { baseUrl: "https://by-hand.example" } }));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, f.run)).toBe(0);
    const again = JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"));
    expect(again.pluginsEnabled).toBe(false);
    expect(again.app).toEqual({ baseUrl: "https://app.example" });
    expect(readdirSync(w.home).filter((n) => n.includes(".tmp"))).toEqual([]);
  });
  /** a home that carries from a live one; accounts: their names after a start; here, there: a change of the accounts on that side */
  const carry = (there: Record<string, unknown>) => {
    const w = world(), from = join(w.home, "..", "live"), cf = join(w.home, "config.json");
    mkdirSync(from, { recursive: true });
    const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
    const set = (f: string, change: (a: Record<string, any>, c: Record<string, any>) => void): void => { const c = read(f); change(c.agents.providers, c); writeFileSync(f, JSON.stringify(c)); };
    writeFileSync(join(from, "config.json"), JSON.stringify({ version: 1, agents: { providers: there } }));
    const lines = io();
    const start = async (answer: object = { ok: true, spawned: true, pid: 1, listen: "/s" }): Promise<string[]> => { lines.o.out = ""; lines.o.err = ""; expect([await daemonCmd(["start"], { ...w, from }, {}, lines.io, fake(answer).run), lines.o.err]).toEqual([0, ""]); return Object.keys(accounts()).sort(); };
    const accounts = (): Record<string, any> => read(cf).agents.providers;
    return { w, from, cf, start, accounts, lines: lines.o, here: (f: (a: Record<string, any>, c: Record<string, any>) => void) => set(cf, f), there: (f: (a: Record<string, any>, c: Record<string, any>) => void) => set(join(from, "config.json"), f) };
  };
  const acc = (token: string, more: object = {}) => ({ extends: "claude", label: "L", env: { CLAUDE_CODE_OAUTH_TOKEN: token }, ...more });
  test("an account that was added here stays, start after start; one that came from the live config goes when it goes there", async () => {
    const c = carry({ claude: { enabled: true }, "claude-a": acc("a1"), "claude-b": acc("b1") });
    expect([await c.start(), c.lines.out]).toEqual([["claude", "claude-a", "claude-b"], "daemon: started · pid 1 · /s\n"]);
    c.here((a) => { a["claude-mine"] = acc("m1"); });
    for (let i = 0; i < 2; i++) expect(await c.start()).toEqual(["claude", "claude-a", "claude-b", "claude-mine"]);
    expect(c.accounts()["claude-mine"]).toEqual(acc("m1"));
    // removed there: a login that is gone there does not stay here, also when something of it was changed here
    c.here((a) => { a["claude-b"].label = "other"; });
    c.there((a) => { delete a["claude-b"]; a["claude-new"] = acc("n1"); });
    for (let i = 0; i < 2; i++) expect(await c.start()).toEqual(["claude", "claude-a", "claude-mine", "claude-new"]);
    // the same name comes there later: it is another account from then on
    c.there((a) => { a["claude-b"] = acc("b2"); });
    expect(await c.start()).toContain("claude-b");
    expect(c.lines.out).toBe("daemon: started · pid 1 · /s\n");
    // what is kept of the carry is names and hashes, for this user only
    const kept = join(c.w.home, ".carried-accounts"), text = readFileSync(kept, "utf8");
    expect(statSync(kept).mode & 0o777).toBe(0o600);
    for (const secret of ["a1", "b2", "n1", "m1"]) expect(text).not.toContain(`"${secret}"`);
    expect(Object.keys(JSON.parse(text).accounts).sort()).toEqual(["claude", "claude-a", "claude-b", "claude-new"]);
  });
  test("an account that was retired here does not come back, also when the live one changes; one paused here stays paused", async () => {
    const c = carry({ "claude-a": acc("a1"), "claude-b": acc("b1") });
    await c.start();
    c.here((a) => { delete a["claude-a"]; a["claude-b"].enabled = false; });
    for (let i = 0; i < 2; i++) expect(await c.start()).toEqual(["claude-b"]);
    c.there((a) => { a["claude-a"].env.CLAUDE_CODE_OAUTH_TOKEN = "a2"; a["claude-b"].env.CLAUDE_CODE_OAUTH_TOKEN = "b2"; });
    for (let i = 0; i < 2; i++) expect(await c.start()).toEqual(["claude-b"]);
    // the new login of the live one, and the pause of this one
    expect(c.accounts()["claude-b"]).toEqual(acc("b2", { enabled: false }));
  });
  test("an account that both have: the side that changed it since the last carry wins, part by part; both changed it: this home's stays", async () => {
    const c = carry({ "claude-a": acc("a1", { models: [{ id: "m", label: "M" }] }), "claude-b": acc("b1"), "claude-c": acc("c1") });
    await c.start();
    // Paseo writes the file with its keys in another order: that is no change
    c.here((a) => { const { extends: e, ...rest } = a["claude-a"]; a["claude-a"] = { ...rest, models: [{ label: "M", id: "m" }], extends: e }; a["claude-b"].env = { CLAUDE_CODE_OAUTH_TOKEN: "b-here" }; a["claude-c"].env.CLAUDE_CODE_OAUTH_TOKEN = "c-here"; });
    c.there((a) => { a["claude-a"].models = [{ id: "n", label: "N" }]; a["claude-a"].env = { ANTHROPIC_API_KEY: "k" }; a["claude-b"].env.CLAUDE_CODE_OAUTH_TOKEN = "b-there"; });
    await c.start();
    expect(c.accounts()).toEqual({ "claude-a": { extends: "claude", label: "L", env: { ANTHROPIC_API_KEY: "k" }, models: [{ id: "n", label: "N" }] }, "claude-b": acc("b-here"), "claude-c": acc("c-here") });
    // from here on only the live one changes b
    c.there((a) => { a["claude-c"].label = "C"; });
    await c.start();
    expect(c.accounts()["claude-c"]).toEqual(acc("c-here", { label: "C" }));
  });
  test("a home from before this was kept: what only one side has is not known, so all stay and are named once; no value is printed", async () => {
    const c = carry({ "claude-a": acc("a1"), "claude-b": acc("b1") });
    await c.start();
    rmSync(join(c.w.home, ".carried-accounts"));
    c.here((a) => { a["claude-mine"] = acc("m1"); delete a["claude-b"]; a["claude-a"].enabled = false; });
    expect(await c.start()).toEqual(["claude-a", "claude-b", "claude-mine"]);
    expect(c.accounts()["claude-a"]).toEqual(acc("a1", { enabled: false }));
    expect(c.lines.out).toBe(`daemon: which accounts came from ${c.from} at the last carry is not known, so none goes. Only here, kept: claude-mine. Only there, they come with a start from stopped: claude-b. Remove what should not be here in Accounts. Not the same, this home's stays: claude-a. To take one from there, do not remove it in Accounts (it would stay away): mission daemon stop, take it out of agents.providers in ${c.w.home}/config.json and, when that file is there, out of accounts in ${c.w.home}/.carried-accounts, then start.\ndaemon: started · pid 1 · /s\n`);
    expect(await c.start()).toEqual(["claude-a", "claude-b", "claude-mine"]);
    expect(c.lines.out).toBe("daemon: started · pid 1 · /s\n");
    // a file that does not read, or is of another live home, is as none
    for (const bad of ["{", "[]", readFileSync(join(c.w.home, ".carried-accounts"), "utf8").replace(c.from, "/elsewhere")]) {
      writeFileSync(join(c.w.home, ".carried-accounts"), bad);
      expect(await c.start()).toEqual(["claude-a", "claude-b", "claude-mine"]);
      expect(c.lines.out).toContain("Only here, kept: claude-mine.");
    }
  });
  test("one that is not the same is taken from the live config the way that line says, whether a carry was kept since or not; one retired here stays away", async () => {
    for (const kept of [false, true]) {
      const c = carry({ "claude-a": acc("a1"), "claude-b": acc("b1") }), record = join(c.w.home, ".carried-accounts");
      await c.start();
      rmSync(record);
      c.there((a) => { a["claude-a"].env.CLAUDE_CODE_OAUTH_TOKEN = "a2"; });
      if (kept) {
        await c.start();
        expect(c.accounts()["claude-a"]).toEqual(acc("a1"));
        c.here((a) => { delete a["claude-b"]; });
      }
      c.here((a) => { delete a["claude-a"]; });
      if (kept) { const r = JSON.parse(readFileSync(record, "utf8")); delete r.accounts["claude-a"]; writeFileSync(record, JSON.stringify(r)); }
      await c.start();
      expect(c.accounts()).toEqual(kept ? { "claude-a": acc("a2") } : { "claude-a": acc("a2"), "claude-b": acc("b1") });
      expect(c.lines.out.includes("not known")).toBe(!kept);
    }
  });
  test("an older version started the daemon in between, or its way back removed the file: the last carry is not known, and none goes", async () => {
    // the older start: the live config whole, and the hash of what the daemon started with; it does not know .carried-accounts
    const older = (c: ReturnType<typeof carry>): void => { const all = JSON.parse(readFileSync(c.cf, "utf8")), live = JSON.parse(readFileSync(join(c.from, "config.json"), "utf8")); all.agents.providers = live.agents.providers; const text = JSON.stringify(all); writeFileSync(c.cf, text); writeFileSync(join(c.w.home, ".config-started"), new Bun.CryptoHasher("sha256").update(text).digest("hex") + "\n"); };
    const c = carry({ "claude-a": acc("a1"), "claude-b": acc("b1") });
    await c.start();
    c.there((a) => { delete a["claude-b"]; a["claude-a"].env.CLAUDE_CODE_OAUTH_TOKEN = "a2"; });
    older(c);
    c.here((a) => { a["claude-b"] = acc("b-here"); });
    // a start that carries nothing (the daemon ended while it ran) does not make the old word good again
    writeFileSync(join(c.w.home, "paseo.pid"), "{}");
    await c.start({ ok: true, running: true, spawned: true, pid: 2, listen: "/s" });
    rmSync(join(c.w.home, "paseo.pid"));
    c.there((a) => { a["claude-a"].env.CLAUDE_CODE_OAUTH_TOKEN = "a3"; });
    expect(await c.start()).toEqual(["claude-a", "claude-b"]);
    expect(c.lines.out).toContain("is not known, so none goes. Only here, kept: claude-b. Remove what should not be here in Accounts. Not the same, this home's stays: claude-a.");
    expect(c.accounts()["claude-b"]).toEqual(acc("b-here"));
    // from here on it is known again; what the running daemon writes itself does not end that
    c.here((a) => { a["claude-mine"] = acc("m1"); });
    c.there((a) => { a["claude-new"] = acc("n1"); });
    expect([await c.start(), c.lines.out]).toEqual([["claude-a", "claude-b", "claude-mine", "claude-new"], "daemon: started · pid 1 · /s\n"]);
    c.there((a) => { delete a["claude-new"]; });
    expect(await c.start()).toEqual(["claude-a", "claude-b", "claude-mine"]);
  });
  test("a start whose daemon did not come up keeps what is known of the carry", async () => {
    const c = carry({ "claude-a": acc("a1"), "claude-b": acc("b1") });
    await c.start();
    c.there((a) => { a["claude-c"] = acc("c1"); });
    expect(await daemonCmd(["start"], { ...c.w, from: c.from }, {}, io().io, fake({ ok: false, error: "no" }).run)).toBe(1);
    c.there((a) => { delete a["claude-c"]; });
    expect([await c.start(), c.lines.out]).toEqual([["claude-a", "claude-b"], "daemon: started · pid 1 · /s\n"]);
  });
  test("a home whose config is lost or does not read: no account was retired in it, so all of the live ones come", async () => {
    for (const lost of ["", "{", "[]"]) {
      const c = carry({ "claude-a": acc("a1"), "claude-b": acc("b1") });
      await c.start();
      if (lost === "") rmSync(c.cf); else writeFileSync(c.cf, lost);
      expect(await c.start()).toEqual(["claude-a", "claude-b"]);
    }
  });
  test("a start while the daemon runs writes nothing: the file is the daemon's own then; it says that a change waits", async () => {
    const c = carry({ "claude-a": acc("a1") }), up = { ok: true, running: true, spawned: false, pid: 1, listen: "/s" };
    mkdirSync(join(c.from, "plugin-settings"));
    await c.start();
    writeFileSync(join(c.w.home, "paseo.pid"), "{}");
    const files = () => Object.fromEntries(readdirSync(c.w.home).filter((n) => n.startsWith(".") || n === "config.json").map((n) => [n, [readFileSync(join(c.w.home, n), "utf8"), statSync(join(c.w.home, n)).mtimeMs]]));
    // the running daemon wrote the file anew, with its keys in another order
    const { agents, ...rest } = JSON.parse(readFileSync(c.cf, "utf8")), started = join(c.w.home, ".config-started");
    writeFileSync(c.cf, JSON.stringify({ agents, ...rest }));
    const then = new Bun.CryptoHasher("sha256").update(readFileSync(c.cf)).digest("hex"), record = join(c.w.home, ".carried-accounts");
    writeFileSync(started, then);
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")), started: then }));
    const before = files();
    await c.start(up);
    expect([files(), c.lines.out]).toEqual([before, "daemon: already running · pid 1 · /s\n"]);
    c.there((a, all) => { a["claude-b"] = acc("b1"); all.pluginsEnabled = false; });
    for (let i = 0; i < 2; i++) {
      expect(await c.start(up)).toEqual(["claude-a"]);
      expect([files(), c.lines.out]).toEqual([before, "daemon: already running · pid 1 · /s\ndaemon: its config changed since it started: mission daemon stop, then start, to use it\n"]);
    }
    // a pid file that a dead daemon left: the start carries
    expect(await c.start({ ok: true, running: false, spawned: true, pid: 2, listen: "/s" })).toEqual(["claude-a", "claude-b"]);
  });
  test("a start while the daemon runs names the accounts too, once, and the start after it carries as it said", async () => {
    const c = carry({ "claude-a": acc("a1") }), up = { ok: true, running: true, spawned: false, pid: 1, listen: "/s" };
    await c.start();
    rmSync(join(c.w.home, ".carried-accounts"));
    c.here((a) => { a["claude-mine"] = acc("m1"); });
    writeFileSync(join(c.w.home, "paseo.pid"), "{}");
    const cf = readFileSync(c.cf, "utf8"), line = `daemon: which accounts came from ${c.from} at the last carry is not known, so none goes. Only here, kept: claude-mine.`;
    await c.start(up);
    expect(c.lines.out).toStartWith(line);
    await c.start(up);
    expect(c.lines.out).not.toContain("which accounts");
    // another account since: said again
    c.here((a) => { a["claude-more"] = acc("m2"); });
    await c.start(up);
    expect(c.lines.out).toContain("claude-mine, claude-more");
    c.here((a) => { delete a["claude-more"]; });
    expect([JSON.parse(readFileSync(c.cf, "utf8")), existsSync(join(c.w.home, ".carried-accounts"))]).toEqual([JSON.parse(cf), false]);
    // from stopped it is said where it happens, and is over
    const down = { ok: true, running: false, spawned: true, pid: 2, listen: "/s" };
    expect(await c.start(down)).toEqual(["claude-a", "claude-mine"]);
    expect(c.lines.out).toStartWith(line);
    expect(existsSync(join(c.w.home, ".accounts-said"))).toBe(false);
    for (const answer of [up, down]) { await c.start(answer); expect(c.lines.out).not.toContain("which accounts"); }
  });
  test("a pid file, and no word on whether the daemon runs: refused before anything is written", async () => {
    const c = carry({ "claude-a": acc("a1") });
    await c.start();
    writeFileSync(join(c.w.home, "paseo.pid"), "not one");
    writeFileSync(join(c.w.home, ".config.json.99.tmp"), "x");
    c.there((a) => { a["claude-b"] = acc("b1"); });
    const files = () => readdirSync(c.w.home).filter((n) => n !== "paseo.pid").map((n) => [n, readFileSync(join(c.w.home, n), "utf8")]), before = files(), said = io();
    for (const answer of [{ ok: false, error: "Cannot read daemon state" }, {}]) expect(await daemonCmd(["start"], { ...c.w, from: c.from }, {}, said.io, fake(answer).run)).toBe(1);
    expect(files()).toEqual(before);
    expect(said.o.err).toContain(`mission daemon: cannot tell whether the daemon runs, so nothing was written or started: Cannot read daemon state. Look at ${join(c.w.home, "paseo.pid")}\n`);
    // what an earlier start left half-way goes with the next one
    rmSync(join(c.w.home, "paseo.pid"));
    await c.start();
    expect(existsSync(join(c.w.home, ".config.json.99.tmp"))).toBe(false);
  });
  test("the daemon ends between the look and the start: nothing was carried, and it says so", async () => {
    const c = carry({ "claude-a": acc("a1") });
    await c.start();
    writeFileSync(join(c.w.home, "paseo.pid"), "{}");
    c.there((a) => { a["claude-b"] = acc("b1"); });
    expect(await c.start({ ok: true, running: true, spawned: true, pid: 2, listen: "/s" })).toEqual(["claude-a"]);
    expect(c.lines.out).toBe(`daemon: started · pid 2 · /s\ndaemon: the one before ended during this start, so nothing was carried from ${c.from}: mission daemon stop, then start, to carry\n`);
    // what is known of the last carry still holds
    c.there((a) => { delete a["claude-a"]; });
    expect(await c.start({ ok: true, running: false, spawned: true, pid: 3, listen: "/s" })).toEqual(["claude-b"]);
  });
  test("the live config gone before a carry was kept: all stay and are named", async () => {
    const c = carry({ "claude-a": acc("a1") });
    await c.start();
    rmSync(join(c.w.home, ".carried-accounts"));
    c.here((a) => { a["claude-mine"] = acc("m1"); });
    rmSync(join(c.from, "config.json"));
    expect(await c.start()).toEqual(["claude-a", "claude-mine"]);
    expect(c.lines.out).toBe(`daemon: the config of ${c.from} is gone, and which accounts came from there is not known, so all stay: claude-a, claude-mine. Remove what should not be here in Accounts\ndaemon: started · pid 1 · /s\n`);
    expect(c.accounts()["claude-a"]).toEqual(acc("a1"));
    expect([await c.start(), c.lines.out]).toEqual([["claude-a", "claude-mine"], "daemon: started · pid 1 · /s\n"]);
  });
  test("two files of the same accounts share no hash", async () => {
    const kept = async (): Promise<string> => { const c = carry({ "claude-a": acc("a1", { enabled: true }) }); await c.start(); return readFileSync(join(c.w.home, ".carried-accounts"), "utf8"); };
    const [a, b] = [await kept(), await kept()], hashes = (s: string) => s.match(/[0-9a-f]{64}/g)!;
    expect(hashes(a).length).toBeGreaterThan(3);
    // but for the one of the config the daemon started with, which names its own folder
    expect(hashes(a).filter((h) => hashes(b).includes(h))).toEqual([]);
    expect(hashes(a)).not.toContain(new Bun.CryptoHasher("sha256").update("true").digest("hex"));
  });
  test("the live config gone: its accounts go, those that were added here stay", async () => {
    const c = carry({ "claude-a": acc("a1") });
    await c.start();
    c.here((a) => { a["claude-mine"] = acc("m1"); });
    rmSync(join(c.from, "config.json"));
    expect([await c.start(), c.lines.out]).toEqual([["claude-mine"], `daemon: the config of ${c.from} is gone: a start from stopped drops the accounts that came from it: claude-a\ndaemon: started · pid 1 · /s\n`]);
    expect([await c.start(), c.lines.out]).toEqual([["claude-mine"], "daemon: started · pid 1 · /s\n"]);
    expect(existsSync(join(c.w.home, ".carried-accounts"))).toBe(false);
  });
  test("a linked host carries nothing: its accounts stay as its home machine wrote them", async () => {
    const c = carry({ "claude-a": acc("a1") });
    await c.start();
    c.here((a) => { a["claude-mine"] = acc("m1"); delete a["claude-a"]; });
    const was = readFileSync(c.cf, "utf8");
    expect(await daemonCmd(["start"], { ...c.w, from: c.from, linked: true }, {}, io().io, fake({ ok: true, spawned: true, pid: 1, listen: "/s" }).run)).toBe(0);
    expect(readFileSync(c.cf, "utf8")).toBe(was);
    expect(readdirSync(c.w.home).filter((n) => n.startsWith(".carried"))).toEqual([]);
  });
  test("no live config: the home config of its own, kept as before; the home itself, or a live config that is no JSON, is not carried", async () => {
    const w = world(), f = fake({ ok: true, spawned: true, pid: 1, listen: "/s" });
    expect(await daemonCmd(["start"], { ...w, from: join(w.home, "..", "none") }, {}, io().io, f.run)).toBe(0);
    expect(JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"))).toEqual(await homeConfig(w.home));
    // from the home itself (PASEO_HOME of a lead on Mission's daemon): nothing to carry, the config stays
    expect(await daemonCmd(["start"], { ...w, from: w.home }, {}, io().io, f.run)).toBe(0);
    expect(JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"))).toEqual(await homeConfig(w.home));
    const bad = join(w.home, "..", "bad");
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, "config.json"), "{ not json");
    const { o, io: i } = io(), before = readFileSync(join(w.home, "config.json"), "utf8");
    expect(await daemonCmd(["start"], { ...w, from: bad }, {}, i, f.run)).toBe(1);
    expect(o.err).toContain(`cannot carry ${join(bad, "config.json")}`);
    expect(readFileSync(join(w.home, "config.json"), "utf8")).toBe(before);
  });
  test("all else carries (a system prompt, speech providers); the host names, the password, the log, the worktrees and the socket do not", async () => {
    const got = await carriedConfig("/h", { daemon: { auth: { password: "x" }, appendSystemPrompt: "p", hostnames: ["a"], allowedHosts: true, trustedProxies: ["b"], listen: "0.0.0.0:1" }, providers: { speech: 1 }, log: { file: "/live/daemon.log" }, worktrees: { root: "/w" } });
    expect(got).toEqual({
      version: 1,
      daemon: { appendSystemPrompt: "p", listen: "unix:///h/paseo.sock" },
      providers: { speech: 1 },
      features: { webUi: { enabled: false } },
      agents: { skills: { selection: { mode: "custom", skills: [] } } },
    });
    // a daemon part that is no object: Mission's socket only
    expect((await carriedConfig("/h", { daemon: "x" })).daemon).toEqual({ listen: "unix:///h/paseo.sock" });
  });
  test("Mission's own parts of the home's config stay (a password set on it); a check folder a killed start left goes", async () => {
    const w = world(), from = join(w.home, "..", "live"), ok = fake({ ok: true, spawned: true, pid: 1, listen: "/s" }).run;
    mkdirSync(from, { recursive: true });
    writeFileSync(join(from, "config.json"), JSON.stringify({ daemon: { auth: { password: "live" } }, pluginsEnabled: true }));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    const c = JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"));
    expect(c.daemon.auth).toBeUndefined();
    writeFileSync(join(w.home, "config.json"), JSON.stringify({ ...c, daemon: { ...c.daemon, auth: { password: "mine" } }, log: { level: "debug" } }));
    mkdirSync(join(w.home, ".config-check.999"));
    writeFileSync(join(w.home, ".config-check.999", "config.json"), "{}");
    writeFileSync(join(from, "config.json"), JSON.stringify({ daemon: { auth: { password: "live" } }, pluginsEnabled: false }));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    const again = JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"));
    expect([again.daemon.auth, again.log, again.pluginsEnabled]).toEqual([{ password: "mine" }, { level: "debug" }, false]);
    expect(existsSync(join(w.home, ".config-check.999"))).toBe(false);
  });
  test("a live config that is no JSON is refused without a word of it; one that cannot be read too", async () => {
    const w = world(), from = join(w.home, "..", "live"), f = fake({ ok: true, spawned: true, pid: 1, listen: "/s" });
    mkdirSync(from, { recursive: true });
    writeFileSync(join(from, "config.json"), '{"agents":{"providers":{"claude":{"env":{"TOKEN": SECRETsecret123}}}}}');
    const { o, io: i } = io();
    expect(await daemonCmd(["start"], { ...w, from }, {}, i, f.run)).toBe(1);
    expect(o.err).toBe(`mission daemon: cannot carry ${join(from, "config.json")}: not valid JSON\n`);
    expect(o.err).not.toContain("SECRET");
    writeFileSync(join(from, "config.json"), "{}");
    chmodSync(join(from, "config.json"), 0o000);
    try {
      const { o: o2, io: i2 } = io();
      expect(await daemonCmd(["start"], { ...w, from }, {}, i2, f.run)).toBe(1);
      expect(o2.err).toContain("cannot carry");
    } finally { chmodSync(join(from, "config.json"), 0o600); }
  });
  test("a changed config while it runs says so, each time; the plugins' settings go along, as files", async () => {
    const w = world(), from = join(w.home, "..", "live");
    mkdirSync(join(from, "plugin-settings", "genui"), { recursive: true });
    writeFileSync(join(from, "plugin-settings", "genui", "settings.json"), "{\"style\":1}");
    writeFileSync(join(w.home, "..", "linked.json"), "{\"l\":1}");
    symlinkSync(join(w.home, "..", "linked.json"), join(from, "plugin-settings", "genui", "link.json"));
    writeFileSync(join(from, "config.json"), JSON.stringify({ pluginsEnabled: true }));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, fake({ ok: true, spawned: true, pid: 1, listen: "/s" }).run)).toBe(0);
    expect(readFileSync(join(w.home, "plugin-settings", "genui", "settings.json"), "utf8")).toBe("{\"style\":1}");
    expect(lstatSync(join(w.home, "plugin-settings", "genui", "link.json")).isSymbolicLink()).toBe(false);
    const running = fake({ ok: true, spawned: false, pid: 1, listen: "/s" }).run;
    const same = io();
    expect(await daemonCmd(["start"], { ...w, from }, {}, same.io, running)).toBe(0);
    expect(same.o.out).toBe("daemon: already running · pid 1 · /s\n");
    writeFileSync(join(from, "config.json"), JSON.stringify({ pluginsEnabled: false }));
    const said = "daemon: already running · pid 1 · /s\ndaemon: its config changed since it started: mission daemon stop, then start, to use it\n";
    for (let i = 0; i < 2; i++) { const ch = io(); expect(await daemonCmd(["start"], { ...w, from }, {}, ch.io, running)).toBe(0); expect(ch.o.out).toBe(said); }
  });
  /** A live home with settings and plugins, and Mission's home beside it. */
  const pair = () => {
    const w = world(), from = join(w.home, "..", "live"), ok = fake({ ok: true, spawned: true, pid: 1, listen: "/s" }).run;
    const at = (home: string, f: string) => join(home, "plugin-settings", f), record = join(w.home, ".carried-plugin-settings");
    const config = (v: object) => { mkdirSync(from, { recursive: true }); writeFileSync(join(from, "config.json"), JSON.stringify(v)); };
    config({ pluginsEnabled: true });
    return {
      w, from, record, config,
      start: async (more: Partial<DaemonWhere> = {}, run: Runner = ok, files?: HomeFiles) => { const c = io(); expect({ code: await daemonCmd(["start"], { ...w, from, ...more }, {}, c.io, run, files), err: c.o.err }).toEqual({ code: 0, err: "" }); return c.o.out; },
      no: async () => { const c = io(); expect(await daemonCmd(["start"], { ...w, from }, {}, c.io, ok)).toBe(1); return c.o.err; },
      here: (f: string) => { try { return readFileSync(at(w.home, f), "utf8"); } catch { return null; } },
      set: (home: string, f: string, text: string) => { mkdirSync(join(at(home, f), ".."), { recursive: true }); writeFileSync(at(home, f), text); },
      at, plugins: () => JSON.parse(readFileSync(join(w.home, "config.json"), "utf8")).plugins,
    };
  };
  test("a plugin setting made here outlives each start, with no live settings and with those of another plugin; where both have the file, the one here stays", async () => {
    const p = pair(), genui = "genui/preferences.json", other = "other/preferences.json";
    await p.start();
    expect(existsSync(p.record)).toBe(false);
    p.set(p.w.home, genui, "here");
    await p.start();
    expect(p.here(genui)).toBe("here");
    p.set(p.from, other, "live");
    await p.start();
    expect([p.here(genui), p.here(other)]).toEqual(["here", "live"]);
    expect(statSync(p.at(p.w.home, other)).mode & 0o777).toBe(0o600);
    // made here and there: no start copied it, so it is this home's, also when it is the same for a while
    for (const live of ["live", "here", "live again"]) { p.set(p.from, genui, live); await p.start(); expect(p.here(genui)).toBe("here"); }
    // the live home drops its settings: nothing here goes
    rmSync(join(p.from, "plugin-settings"), { recursive: true });
    await p.start();
    expect([p.here(genui), p.here(other)]).toEqual(["here", "live"]);
    expect(readdirSync(p.w.home).filter((n) => n.startsWith(".plugin-settings"))).toEqual([]);
  });
  test("a live change of a plugin setting comes while the one here is what a start copied, and never after a change here", async () => {
    const p = pair(), f = "genui/preferences.json", g = "genui/other.json";
    for (const live of ["one", "two", "three"]) { p.set(p.from, f, live); await p.start(); expect(p.here(f)).toBe(live); if (live === "one") { await p.start(); expect(p.here(f)).toBe(live); } }
    expect(statSync(p.record).mode & 0o777).toBe(0o600);
    expect(readFileSync(p.record, "utf8")).not.toContain("three");
    // changed here, to what an older copy said, and later back to the last one: words of this home too
    p.set(p.w.home, f, "two"); p.set(p.from, f, "four"); p.set(p.from, g, "new");
    await p.start();
    expect([p.here(f), p.here(g)]).toEqual(["two", "new"]);
    p.set(p.w.home, f, "three"); p.set(p.from, f, "five");
    await p.start();
    expect(p.here(f)).toBe("three");
    // the plugin and its settings were removed here: the live ones come again with it
    rmSync(p.at(p.w.home, "genui"), { recursive: true });
    await p.start();
    expect([p.here(f), p.here(g)]).toEqual(["five", "new"]);
  });
  test("the first start of this version, or a record that does not read: what is here stays, what is missing comes", async () => {
    for (const bad of [null, "{", "[]", "newer"]) {
      const p = pair();
      p.set(p.from, "a/x.json", "one"); p.set(p.from, "a/y.json", "one");
      await p.start();
      rmSync(p.at(p.w.home, "a/y.json"));
      if (bad === null) rmSync(p.record); else writeFileSync(p.record, bad === "newer" ? readFileSync(p.record, "utf8").replace('"version":1', '"version":2') : bad);
      p.set(p.from, "a/x.json", "two");
      await p.start();
      expect([p.here("a/x.json"), p.here("a/y.json")]).toEqual(["one", "one"]);
    }
  });
  test("a start cut between the record and the copies of the settings: the next one still knows which files are only copies", async () => {
    const p = pair(), files = ["a/x.json", "b/x.json"], all = (text: string) => { for (const f of files) p.set(p.from, f, text); };
    all("one");
    await p.start();
    all("two");
    // the second folder takes no write, so the start ends after the record and the first file
    chmodSync(p.at(p.w.home, "b"), 0o500);
    try { expect(await p.no()).toContain("cannot copy the plugins' settings from"); } finally { chmodSync(p.at(p.w.home, "b"), 0o700); }
    expect(files.map(p.here)).toEqual(["two", "one"]);
    all("three");
    await p.start();
    expect(files.map(p.here)).toEqual(["three", "three"]);
    // cut again, and then changed here: it stays
    all("four");
    chmodSync(p.at(p.w.home, "b"), 0o500);
    try { await p.no(); } finally { chmodSync(p.at(p.w.home, "b"), 0o700); }
    p.set(p.w.home, "b/x.json", "mine");
    await p.start();
    expect(files.map(p.here)).toEqual(["four", "mine"]);
  });
  test("links among the live settings come as files, one to nothing or back up does not stop a start, half a write stays out; a link here is not written through", async () => {
    const p = pair(), d = join(p.w.home, ".."), half = "a/x.json.0f8fad5b-d9cb-469f-a165-70867728950e.tmp";
    mkdirSync(join(d, "far")); writeFileSync(join(d, "far", "in.json"), "far"); writeFileSync(join(d, "one.json"), "one");
    p.set(p.from, "a/x.json", "x"); p.set(p.from, half, "hal");
    symlinkSync(join(d, "one.json"), p.at(p.from, "a/link.json"));
    symlinkSync(join(d, "far"), p.at(p.from, "b"));
    symlinkSync(join(d, "nothing"), p.at(p.from, "a/gone.json"));
    symlinkSync(p.at(p.from, "a"), p.at(p.from, "a/up"));
    await p.start();
    expect(["a/x.json", "a/link.json", "b/in.json", "a/gone.json", half].map(p.here)).toEqual(["x", "one", "far", null, null]);
    expect(["a/link.json", "b"].map((f) => lstatSync(p.at(p.w.home, f)).isSymbolicLink())).toEqual([false, false]);
    expect(existsSync(p.at(p.w.home, "a/up"))).toBe(false);
    // the human put a link here, to a folder of their own
    rmSync(p.at(p.w.home, "b"), { recursive: true });
    symlinkSync(join(d, "far"), p.at(p.w.home, "b"));
    rmSync(p.at(p.from, "b")); p.set(p.from, "b/in.json", "live");
    await p.start();
    expect(readFileSync(join(d, "far", "in.json"), "utf8")).toBe("far");
    expect(lstatSync(p.at(p.w.home, "b")).isSymbolicLink()).toBe(true);
  });
  test("the live config gone: the settings that a start copied and nobody changed go, those made or changed here stay; with no record all stay", async () => {
    for (const known of [true, false]) {
      const p = pair();
      p.set(p.from, "a/x.json", "live"); p.set(p.from, "a/y.json", "live"); p.set(p.from, "b/x.json", "live");
      await p.start();
      p.set(p.w.home, "a/y.json", "mine"); p.set(p.w.home, "c/x.json", "mine");
      if (!known) rmSync(p.record);
      rmSync(join(p.from, "config.json"));
      for (let i = 0; i < 2; i++) {
        await p.start();
        expect(["a/x.json", "a/y.json", "b/x.json", "c/x.json"].map(p.here)).toEqual(known ? [null, "mine", null, "mine"] : ["live", "mine", "live", "mine"]);
        expect([existsSync(p.at(p.w.home, "b")), existsSync(p.record)]).toEqual([!known, false]);
      }
    }
  });
  test("a plugin that the live Paseo installed runs from a copy in this home, so the next update there takes nothing away here", async () => {
    const p = pair(), copies = join(p.w.home, "carried-plugins"), one = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", two = "28c71cc0-a004-4e60-be7f-d3eed631164c", old = "0123456789ab-b1043937-1b70-4fc5-b005-f22b9236dbc4";
    const entry = (path: string, enabled = true) => ({ source: "directory", path, enabled }), under = (...a: string[]) => join(p.from, "plugins", ...a);
    const put = (dir: string, text: string) => { mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true }); writeFileSync(join(dir, "node_modules", "run.js"), text); chmodSync(join(dir, "node_modules", "run.js"), 0o755); symlinkSync("../run.js", join(dir, "node_modules", ".bin", "run")); return join(dir, "node_modules"); };
    const dev = put(join(p.w.home, "..", "dev"), "dev"), byHand = put(under("by-hand"), "by hand"), lost = under("lost", two, "node_modules");
    const runs = (id: string) => readFileSync(join(p.plugins()[id].path, "run.js"), "utf8");
    p.config({ plugins: { genui: entry(put(under("genui", one), "one")), off: entry(put(under("off", old), "off"), false), dev: entry(dev), hand: entry(byHand), lost: entry(lost), twice: entry(join(under("genui", one), "node_modules")) } });
    expect(await p.start()).toBe("daemon: started · pid 1 · /s\n");
    expect(p.plugins()).toEqual({ genui: entry(join(copies, "genui", one, "node_modules")), off: entry(join(copies, "off", old, "node_modules"), false), dev: entry(dev), hand: entry(byHand), lost: entry(lost), twice: entry(join(copies, "genui", one, "node_modules")) });
    expect(lstatSync(join(copies, "genui", one, "node_modules", ".bin", "run")).isSymbolicLink()).toBe(true);
    expect(statSync(join(copies, "genui", one, "node_modules", "run.js")).mode & 0o777).toBe(0o755);
    // the folder there goes: nothing changes here, also over a start
    rmSync(under("genui", one), { recursive: true });
    expect(readFileSync(join(copies, "genui", one, "node_modules", ".bin", "run"), "utf8")).toBe("one");
    await p.start();
    expect(runs("genui")).toBe("one");
    // the update as Paseo leaves it: the new one comes with a start from stopped, the copy before goes. One while the daemon runs says that it waits
    p.config({ plugins: { genui: entry(put(under("genui", two), "two")) } });
    const up: Runner = async (_n, args) => (args[0] === "--version" ? { code: 0, stdout: "v24.1.0\n", stderr: "" } : { code: 0, stdout: `${JSON.stringify(args[3] === "status" ? { ok: true, running: true, pid: 1 } : { ok: true, spawned: false, pid: 1, listen: "/s" })}\n`, stderr: "" });
    writeFileSync(join(p.w.home, "paseo.pid"), "1");
    expect(await p.start({}, up)).toContain("mission daemon stop, then start, to use it");
    expect([runs("genui"), readdirSync(join(copies, "genui"))]).toEqual(["one", [one]]);
    rmSync(join(p.w.home, "paseo.pid"));
    await p.start();
    expect([runs("genui"), readdirSync(join(copies, "genui")), readdirSync(join(copies, "off"))]).toEqual(["two", [two], []]);
    writeFileSync(join(p.w.home, "paseo.pid"), "1");
    expect(await p.start({}, up)).not.toContain("to use it");
    rmSync(join(p.w.home, "paseo.pid"));
    // the live config gone: its plugins go, and their copies
    rmSync(join(p.from, "config.json"));
    await p.start();
    expect([p.plugins(), existsSync(copies)]).toEqual([undefined, false]);
  });
  test("a plugin that cannot be copied runs from the live home, and the start says so; half a copy is never used", async () => {
    const p = pair(), id = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", dir = join(p.from, "plugins", "genui", id), entry = { source: "directory", path: join(dir, "checkout"), enabled: true };
    mkdirSync(join(dir, "checkout", "shut"), { recursive: true }); writeFileSync(join(dir, "checkout", "a.js"), "a"); writeFileSync(join(dir, "checkout", "shut", "b.js"), "b");
    p.config({ plugins: { genui: entry } });
    // half a copy of a start that was killed
    mkdirSync(join(p.w.home, ".carried-plugins." + NOBODY, "checkout"), { recursive: true }); writeFileSync(join(p.w.home, MARK), "");
    chmodSync(join(dir, "checkout", "shut"), 0);
    let said = "";
    try { said = await p.start(); } finally { chmodSync(join(dir, "checkout", "shut"), 0o700); }
    expect(said).toBe(`daemon: cannot copy the plugin genui from ${dir} (EACCES): it runs from there, and the next update there removes it\ndaemon: started · pid 1 · /s\n`);
    expect(p.plugins()).toEqual({ genui: entry });
    expect(readdirSync(p.w.home).filter((n) => n.startsWith(".carried-plugins"))).toEqual([]);
    expect(await p.start()).toBe("daemon: started · pid 1 · /s\n");
    expect(readFileSync(join(p.plugins().genui.path, "shut", "b.js"), "utf8")).toBe("b");
  });
  test("a folder of copies that cannot be removed stops no start, and stays; the record files go all the same", async () => {
    const p = pair(), id = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", next = "28c71cc0-a004-4e60-be7f-d3eed631164c", copies = join(p.w.home, "carried-plugins");
    const put = (v: string) => { const dir = join(p.from, "plugins", "genui", v); mkdirSync(join(dir, "shut"), { recursive: true }); writeFileSync(join(dir, "shut", "a.js"), v); p.config({ plugins: { genui: { source: "directory", path: dir, enabled: true } } }); };
    put(id); p.set(p.from, "a/x.json", "live");
    await p.start();
    const shut = [join(copies, "genui", id, "shut"), join(p.w.home, ".carried-plugins." + NOBODY, "shut")];
    mkdirSync(shut[1]!, { recursive: true }); writeFileSync(join(shut[1]!, "b.js"), "b");
    for (const d of shut) chmodSync(d, 0o555);
    try {
      // its next version comes; the old copy and what a start killed half-way left stay
      put(next);
      await p.start();
      expect([p.plugins().genui.path, ...shut.map((d) => existsSync(d))]).toEqual([join(copies, "genui", next), true, true]);
      rmSync(join(p.from, "config.json"));
      for (let i = 0; i < 2; i++) await p.start();
      expect([p.plugins(), existsSync(join(shut[0]!, "a.js")), p.here("a/x.json")]).toEqual([undefined, true, null]);
      expect([".carried-config", ".carried-accounts", ".carried-plugin-settings"].map((f) => existsSync(join(p.w.home, f)))).toEqual([false, false, false]);
    } finally { for (const d of shut) chmodSync(d, 0o755); }
  });
  test("a settings file here that does not read is the human's own; so is what stands where a file or a folder should", async () => {
    const p = pair();
    p.set(p.from, "a/x.json", "one"); p.set(p.from, "a/y.json", "one");
    await p.start();
    const shut = p.at(p.w.home, "a/x.json");
    chmodSync(shut, 0);
    try {
      for (const f of ["a/x.json", "a/y.json"]) p.set(p.from, f, "two");
      await p.start();
      expect(p.here("a/y.json")).toBe("two");
      rmSync(join(p.from, "config.json"));
      await p.start();
    } finally { chmodSync(shut, 0o600); }
    expect([p.here("a/x.json"), p.here("a/y.json")]).toEqual(["one", null]);
    // the live settings are a file; the record is a folder: a start copies what is missing, writes over nothing, and leaves the folder
    const q = pair();
    await q.start();
    writeFileSync(join(q.from, "plugin-settings"), "a file");
    q.set(q.w.home, "a/x.json", "mine");
    await q.start();
    rmSync(join(q.from, "plugin-settings"));
    mkdirSync(q.record); writeFileSync(join(q.record, "note"), "the human's");
    for (const live of ["one", "two"]) { q.set(q.from, "a/x.json", live); q.set(q.from, "a/y.json", live); await q.start(); expect([q.here("a/x.json"), q.here("a/y.json")]).toEqual(["mine", "one"]); }
    rmSync(join(q.from, "config.json"));
    for (let i = 0; i < 2; i++) await q.start();
    expect([q.here("a/y.json"), readFileSync(join(q.record, "note"), "utf8")]).toEqual(["one", "the human's"]);
  });
  test("a link where the copies are, or in them: nothing behind it goes", async () => {
    const p = pair(), id = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", far = join(p.w.home, "..", "far"), copies = join(p.w.home, "carried-plugins");
    mkdirSync(join(far, "other", id), { recursive: true }); writeFileSync(join(far, "other", id, "a.js"), "a");
    await p.start();
    symlinkSync(far, copies);
    await p.start();
    expect(existsSync(join(far, "other", id, "a.js"))).toBe(true);
    rmSync(copies); mkdirSync(join(copies, "genui", id), { recursive: true }); symlinkSync(join(far, "other"), join(copies, "other"));
    await p.start();
    expect([existsSync(join(far, "other", id, "a.js")), existsSync(join(copies, "genui", id))]).toEqual([true, false]);
  });
  // two starts at once. Each makes its copy beside, then renames it into place; the other one is played by its rename alone, at a step of
  // this start that is known, so no run depends on which process is faster
  const both = async () => {
    const p = pair(), id = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", dir = join(p.from, "plugins", "genui", id), copy = join(p.w.home, "carried-plugins", "genui", id);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 3000; i++) writeFileSync(join(dir, i + ".js"), "one");
    p.config({ plugins: { genui: { source: "directory", path: dir, enabled: true } } });
    const other = join(p.w.home, "..", "other"), beside = join(p.w.home, ".carried-plugins." + process.pid); cpSync(dir, other, { recursive: true });
    const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), daemonTool] }).ready, real = await scope.resolve(daemonTool.files); await scope.close();
    return { p, copy, other, beside, real };
  };
  test("two starts at once, the other one's copy is in place before this one's rename: it is used, and nothing is said", async () => {
    const { p, copy, other, beside, real } = await both(), seen: boolean[] = [];
    // this one's copy is whole, and it takes away what is no whole copy: right after that the other one's rename
    const drop = (at: string, whole = false): void => { real.drop(at, whole); if (at === copy) { seen.push(readdirSync(beside).length === 3000 && !existsSync(copy)); renameSync(other, copy); } };
    expect(await p.start({}, undefined, { ...real, drop })).toBe("daemon: started · pid 1 · /s\n");
    expect(seen).toEqual([true]);
    expect([p.plugins().genui.path, readdirSync(copy).length, existsSync(beside)]).toEqual([copy, 3000, false]);
  });
  test("two starts at once, this one's rename comes first: the other one's fails, and the copy stays whole", async () => {
    const { p, copy, other, beside, real } = await both(), seen: unknown[] = [];
    // the config is written right after the rename
    const replace = (home: string, text: string, f?: string): string => { if (seen.length === 0) { seen.push(readdirSync(copy).length); try { renameSync(other, copy); seen.push("renamed"); } catch (e) { seen.push(e instanceof Error && "code" in e ? e.code : e); } } return real.replace(home, text, f); };
    expect(await p.start({}, undefined, { ...real, replace })).toBe("daemon: started · pid 1 · /s\n");
    expect(seen).toEqual([3000, "ENOTEMPTY"]);
    expect([p.plugins().genui.path, readdirSync(copy).length, readdirSync(other).length, existsSync(beside)]).toEqual([copy, 3000, 3000, false]);
    expect(await p.start()).toBe("daemon: started · pid 1 · /s\n");
    expect(readdirSync(copy).length).toBe(3000);
  });
  test("a copy that is there but empty, or with parts missing, is made again; one that is whole, or behind a link, is not touched", async () => {
    const p = pair(), id = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", dir = join(p.from, "plugins", "genui", id), copy = join(p.w.home, "carried-plugins", "genui", id);
    mkdirSync(join(dir, "lib", "deep"), { recursive: true });
    for (const f of ["a.js", "lib/b.js", "lib/deep/c.js"]) writeFileSync(join(dir, f), f);
    p.config({ plugins: { genui: { source: "directory", path: dir, enabled: true } } });
    const all = () => readdirSync(copy, { recursive: true }).map(String).sort(), want = ["a.js", "lib", "lib/b.js", "lib/deep", "lib/deep/c.js"];
    await p.start();
    expect(all()).toEqual(want);
    for (const gone of ["lib/deep/c.js", "lib", "a.js", "."]) {
      rmSync(join(copy, gone), { recursive: true }); mkdirSync(copy, { recursive: true });
      expect(await p.start()).toBe("daemon: started · pid 1 · /s\n");
      expect([all(), readFileSync(join(copy, "lib", "deep", "c.js"), "utf8"), p.plugins().genui.path]).toEqual([want, "lib/deep/c.js", copy]);
    }
    // what the plugin wrote in its folder is no reason to make it again
    writeFileSync(join(copy, "own.js"), "own"); writeFileSync(join(copy, "a.js"), "changed here");
    await p.start();
    expect([all(), readFileSync(join(copy, "a.js"), "utf8")]).toEqual([[...want, "own.js"].sort(), "changed here"]);
    // the human put a link there: nothing goes behind it
    const far = join(p.w.home, "..", "far"); mkdirSync(join(far, id), { recursive: true }); writeFileSync(join(far, id, "mine.js"), "mine");
    rmSync(join(copy, ".."), { recursive: true }); symlinkSync(far, join(copy, ".."));
    await p.start();
    expect(all()).toEqual(["mine.js"]);
    // the install is gone there: a copy with something in it stays in use, an empty one is said
    rmSync(join(copy, "..")); mkdirSync(copy, { recursive: true }); writeFileSync(join(copy, "a.js"), "a"); rmSync(dir, { recursive: true });
    expect([await p.start(), all()]).toEqual(["daemon: started · pid 1 · /s\n", ["a.js"]]);
    rmSync(join(copy, "a.js"));
    expect(await p.start()).toContain(`cannot copy the plugin genui from ${dir} (ENOENT)`);
  });
  test("the copy that another start makes now stays; the one of a start that is over goes", async () => {
    const p = pair(), of = (pid: number) => join(p.w.home, ".carried-plugins." + pid), other = spawn("sleep", ["60"]);
    try {
      const pids = [other.pid!, 1, NOBODY, process.pid];
      for (const pid of pids) { mkdirSync(of(pid), { recursive: true }); writeFileSync(join(of(pid), "a.js"), "a"); }
      writeFileSync(join(p.w.home, MARK), "");
      await p.start();
      // process 1 is another user's: it lives too
      expect(pids.map((pid) => existsSync(join(of(pid), "a.js")))).toEqual([true, true, false, false]);
      const over = new Promise((ok) => { other.once("exit", ok); });
      other.kill("SIGKILL");
      await over;
      await p.start();
      expect(existsSync(of(other.pid!))).toBe(false);
    } finally { other.kill("SIGKILL"); }
  });
  test("a linked host: a start touches no plugin setting and no plugin path, whatever the Paseo beside it has", async () => {
    const p = pair(), id = "5c2e8bff-263f-46f3-8422-1fcfb53c08f5", dir = join(p.from, "plugins", "genui", id);
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "a.js"), "one");
    p.config({ plugins: { genui: { source: "directory", path: dir, enabled: true } } });
    p.set(p.from, "genui/x.json", "live");
    // carried once, before the machine was a linked host
    await p.start();
    const config = readFileSync(join(p.w.home, "config.json"), "utf8");
    p.set(p.from, "genui/x.json", "live two"); p.set(p.w.home, "genui/y.json", "mine");
    for (const gone of [false, true]) {
      if (gone) rmSync(p.from, { recursive: true });
      await p.start({ linked: true });
      expect([p.here("genui/x.json"), p.here("genui/y.json"), readFileSync(join(p.w.home, "config.json"), "utf8")]).toEqual(["live", "mine", config]);
      expect(readFileSync(join(p.plugins().genui.path, "a.js"), "utf8")).toBe("one");
    }
    // a machine by itself again: what is there is its own
    p.config({}); p.set(p.from, "genui/x.json", "live three");
    await p.start();
    expect([p.here("genui/x.json"), p.here("genui/y.json")]).toEqual(["live", "mine"]);
  });
  test("the hosts go along once, to a new home only, checked by the pinned server first; from then on they are its own", async () => {
    const row = { registrationId: "r1", serverId: "srv_1", label: "a host", connection: "ssh://a-host", enabled: true, status: "online", error: null, lastOnlineAt: null, nextRetryAt: null, targetDescription: "a-host", metadata: {}, source: { id: "owner", key: "k" } };
    const live = (hosts: string) => {
      const w = world(), from = join(w.home, "..", "live");
      mkdirSync(from, { recursive: true });
      writeFileSync(join(from, "config.json"), JSON.stringify({ pluginsEnabled: true }));
      writeFileSync(join(from, "hosts.json"), hosts, { mode: 0o600 });
      return { w, from };
    };
    const seen: string[] = [];
    const ok: Runner = async (_n, args) => {
      if (args[0] === "--version") return { code: 0, stdout: "v24.1.0\n", stderr: "" };
      if (args[3] === "check") seen.push(readFileSync(join(args[4] ?? "", "hosts.json"), "utf8"));
      return { code: 0, stdout: `${JSON.stringify({ ok: true, spawned: true, pid: 1, listen: "/s" })}\n`, stderr: "" };
    };
    const { w, from } = live(JSON.stringify([row]));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    expect(seen.map((s) => JSON.parse(s))).toEqual([[row]]);
    expect(JSON.parse(readFileSync(join(w.home, "hosts.json"), "utf8"))).toEqual([row]);
    expect(statSync(join(w.home, "hosts.json")).mode & 0o777).toBe(0o600);
    // not a new home: a daemon that runs, or ran, owns its hosts (Paseo writes the file over on its next change)
    rmSync(join(w.home, "hosts.json"));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    expect(existsSync(join(w.home, "hosts.json"))).toBe(false);
    // a live file that cannot be read: nothing is written, and the start after the fix copies it
    for (const [hosts, why] of [["{", "not valid JSON"], ["{}", "not a JSON list"]]) {
      const b = live(hosts), no = io();
      expect(await daemonCmd(["start"], { ...b.w, from: b.from }, {}, no.io, ok)).toBe(1);
      expect(no.o.err).toBe(`mission daemon: cannot copy the hosts from ${join(b.from, "hosts.json")}: ${why}\n`);
      expect(existsSync(join(b.w.home, "hosts.json"))).toBe(false);
      expect(existsSync(join(b.w.home, "config.json"))).toBe(false);
      writeFileSync(join(b.from, "hosts.json"), JSON.stringify([row]));
      expect(await daemonCmd(["start"], { ...b.w, from: b.from }, {}, io().io, ok)).toBe(0);
      expect(JSON.parse(readFileSync(join(b.w.home, "hosts.json"), "utf8"))).toEqual([row]);
    }
    // rows the pinned server would not read (another Paseo): nothing is written; the reason names paths, no values
    const c = live(JSON.stringify([{ label: "x", connection: "ssh://x" }])), no = io();
    const refuse: Runner = async (_n, args) => args[0] === "--version"
      ? { code: 0, stdout: "v24.1.0\n", stderr: "" }
      : { code: 1, stdout: `${JSON.stringify({ ok: false, hosts: true, error: "- 0.serverId: Invalid input: expected string, received undefined" })}\n`, stderr: "" };
    expect(await daemonCmd(["start"], { ...c.w, from: c.from }, {}, no.io, refuse)).toBe(1);
    expect(no.o.err).toBe(`mission daemon: the hosts of ${c.from} do not fit Paseo ${PIN}; nothing changed:\n- 0.serverId: Invalid input: expected string, received undefined\n`);
    expect(existsSync(join(c.w.home, "hosts.json"))).toBe(false);
    expect(existsSync(join(c.w.home, "config.json"))).toBe(false);
  });
  test("a live config the pinned server refuses (another Paseo) is never written, and the one there stays", async () => {
    const w = world(), from = join(w.home, "..", "live");
    mkdirSync(from, { recursive: true });
    writeFileSync(join(from, "config.json"), JSON.stringify({ pluginsEnabled: true }));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, fake({ ok: true, spawned: true, pid: 1, listen: "/s" }).run)).toBe(0);
    const there = readFileSync(join(w.home, "config.json"), "utf8");
    writeFileSync(join(from, "config.json"), JSON.stringify({ pluginsEnabled: true, features: { newThing: {} } }));
    const ops: string[] = [];
    const run: Runner = async (_n, args) => {
      if (args[0] === "--version") return { code: 0, stdout: "v24.1.0\n", stderr: "" };
      ops.push(args[3] ?? "");
      expect(readFileSync(join(args[4] ?? "", "config.json"), "utf8")).toContain("newThing");
      return { code: 1, stdout: `${JSON.stringify({ ok: false, error: `[Config] Invalid config in ${args[4]}/config.json:\n  - features: Unrecognized key: "newThing"` })}\n`, stderr: "" };
    };
    const no = io();
    expect(await daemonCmd(["start"], { ...w, from }, {}, no.io, run)).toBe(1);
    expect(ops).toEqual(["check"]);
    expect(no.o.err).toBe(`mission daemon: the config of ${from} does not fit Paseo ${PIN}; nothing changed:\n- features: Unrecognized key: "newThing"\n`);
    expect(readFileSync(join(w.home, "config.json"), "utf8")).toBe(there);
    expect(readdirSync(w.home).filter((n) => n.startsWith(".config-check"))).toEqual([]);
  });
  test("the live config gone: the home's own config again, with nothing of the live one", async () => {
    const w = world(), from = join(w.home, "..", "live");
    mkdirSync(join(from, "plugin-settings"), { recursive: true });
    writeFileSync(join(from, "plugin-settings", "p.json"), "{}");
    writeFileSync(join(from, "config.json"), JSON.stringify({ agents: { providers: { claude: { env: { TOKEN: "t" } } } } }));
    const ok = fake({ ok: true, spawned: true, pid: 1, listen: "/s" }).run;
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    expect(readFileSync(join(w.home, "config.json"), "utf8")).toContain("TOKEN");
    rmSync(join(from, "config.json"));
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    expect(JSON.parse(readFileSync(join(w.home, "config.json"), "utf8"))).toEqual(await homeConfig(w.home));
    expect(existsSync(join(w.home, "plugin-settings"))).toBe(false);
    expect(readdirSync(w.home).filter((n) => !["config.json", MARK, ".config-started"].includes(n))).toEqual([]);
    // and from then on the user's own config stays
    const mine = JSON.stringify({ version: 1, daemon: { listen: `unix://${join(w.home, "paseo.sock")}` } });
    writeFileSync(join(w.home, "config.json"), mine);
    expect(await daemonCmd(["start"], { ...w, from }, {}, io().io, ok)).toBe(0);
    expect(readFileSync(join(w.home, "config.json"), "utf8")).toBe(mine);
  });
  test("the home config: a socket in the home, nothing that reaches out, no skill sync", async () => {
    expect(await homeConfig("/h")).toEqual({
      version: 1,
      daemon: { listen: "unix:///h/paseo.sock", relay: { enabled: false } },
      features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } },
      agents: { skills: { selection: { mode: "custom", skills: [] } } },
    });
  });
  test("the child's environment: no marks of the caller's session, its logins kept", async () => {
    // the marks seen in a lead's session (12-14)
    const marks = ["PASEO_AGENT_ID", "PASEO_AGENT_CWD", "PASEO_WORKSPACE_ID", "PASEO_LISTEN", "MISSION_CONFIG", "TASK_ACTOR", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "AI_AGENT", "CLAUDE_AGENT_SDK_VERSION",
      "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_AUTO_COMPACT_WINDOW", "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS", "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE",
      "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH", "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS"];
    const keep = { HOME: "/h", PATH: "/bin", PASEOX: "k", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1",
      CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1", CLAUDE_CODE_CLIENT_CERT: "/c", CLAUDE_CODE_CLIENT_KEY: "/k", ANTHROPIC_API_KEY: "k" };
    expect(await childEnv({ ...keep, ...Object.fromEntries(marks.map((m) => [m, "x"])) })).toEqual(keep);
  });
  test("the config word daemon: own points the command line at Mission's daemon; left out, at paseoHome as before", () => {
    const d = mkdtempSync(join(tmpdir(), "mission-switch-")), main = join(import.meta.dir, "..", "cmds", "mission.ts");
    const go = (conf: object, extra: Record<string, string> = {}) => {
      writeFileSync(join(d, "config.json"), JSON.stringify({ projects: {}, ledgerDir: join(d, "led"), ...conf }));
      // status, not doctor: the doctor checks the dependencies first and stops before it reads the daemon (deps-check)
      const r = spawnSync(process.execPath, [main, "status"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: join(d, "config.json"), MISSION_DAEMON_HOME: join(d, "dh"), ...extra } });
      return { code: r.status, err: r.stderr };
    };
    // no daemon runs in either: the error names the home it read
    expect(go({ daemon: "own" }).err).toContain(join(d, "dh", "paseo.pid"));
    expect(go({}).err).toContain(join(d, ".paseo", "paseo.pid"));
    expect(go({ paseoHome: join(d, "ph") }).err).toContain(join(d, "ph", "paseo.pid"));
    // without the word, PASEO_HOME wins, as for the paseo CLI; with it, the word wins (a lead's env carries the PASEO_HOME
    // of the daemon it runs on, and new missions must start on Mission's daemon)
    expect(go({}, { PASEO_HOME: join(d, "env") }).err).toContain(join(d, "env", "paseo.pid"));
    expect(go({ daemon: "own" }, { PASEO_HOME: join(d, "env") }).err).toContain(join(d, "dh", "paseo.pid"));
    const bad = go({ daemon: "mine" });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('"daemon" is "own" or left out, not "mine"');
    // six runs of the command line from its source: over 30s on a busy offload host (vibea, 12-15)
  }, 120000);
  test("the runner, in a real Node, against a made-up daemon-control", async () => {
    const w = world(), root = join(w.server, "node_modules", "@getpaseo", "server");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@getpaseo/server", version: PIN, type: "module", exports: { "./daemon-control": "./dc.js", "./configuration": "./cfg.js" } }));
    writeFileSync(join(root, "cfg.js"), "export const loadConfig = (home) => { if (home === '/bad') throw new Error('[Config] Invalid config in /bad/config.json:\\n  - features: Unrecognized key'); return {}; };");
    writeFileSync(join(root, "dc.js"), [
      "export const startDaemonInstance = async (a) => ({ spawned: a.home !== '/existing', instance: { pid: 5, listen: null, seen: [a.home, a.command === process.execPath, a.args, a.mode, a.timeoutMs] } });",
      "export const waitForDaemonReady = async (home, o) => ({ pid: o.instance.pid, listen: JSON.stringify(o.instance.seen) + '|' + o.timeoutMs });",
      "export const stopDaemonInstance = async (home, o) => ({ action: 'stopped', pid: 5, forced: o.force === true, usedLifecycleRpc: false });",
      "export const readDaemonInstance = async (home) => (home === '/none' ? null : { pid: 5, listen: '/s' });",
    ].join("\n"));
    const go = async (...a: string[]) => { const r = await runNode(process.env.MISSION_TEST_NODE || "node", ["--input-type=module", "-e", RUNNER, ...a], w.server, { PATH: process.env.PATH ?? "" }); return r.code === 0 ? JSON.parse(r.stdout) : r; };
    mkdirSync(w.home, { recursive: true });
    const record = { pid: 5, startedAt: new Date().toISOString() };
    writeFileSync(join(w.home, "paseo.pid"), JSON.stringify(record));
    expect(await go("start", w.home, "/e.js", "9", "")).toEqual({ ok: true, spawned: true, pid: 5, listen: JSON.stringify([w.home, true, ["/e.js"], "managed", 9]) + "|9" });
    expect(JSON.parse(readFileSync(join(w.home, ".mission-launch.json"), "utf8"))).toEqual({ ...record, version: 1 });
    expect(await go("start", "/existing", "/e.js", "9", "")).toMatchObject({ ok: true, spawned: false });
    writeFileSync(join(w.home, "paseo.pid"), JSON.stringify({ ...record, pid: 6 }));
    const changed = await go("start", w.home, "/e.js", "9", "");
    expect(changed.code).toBe(1);
    expect(changed.stdout).toContain("daemon started but Mission could not record its launch");
    expect(JSON.parse(readFileSync(join(w.home, ".mission-launch.json"), "utf8"))).toEqual({ ...record, version: 1 });
    expect(await go("stop", "/h", "/e.js", "9", "force")).toEqual({ ok: true, action: "stopped", pid: 5, forced: true });
    expect(await go("stop", "/h", "/e.js", "9", "")).toEqual({ ok: true, action: "stopped", pid: 5, forced: false });
    expect(await go("status", "/h", "/e.js", "9", "")).toEqual({ ok: true, running: true, pid: 5, listen: "/s" });
    expect(await go("status", "/none", "/e.js", "9", "")).toEqual({ ok: true, running: false, pid: null, listen: null });
    expect(await go("check", "/good", "", "0", "")).toEqual({ ok: true });
    const bad = await go("check", "/bad", "", "0", "");
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout)).toEqual({ ok: false, error: "[Config] Invalid config in /bad/config.json:\n  - features: Unrecognized key" });
  });
});

test("the seam carries from the paseoHome word, not from PASEO_HOME", () => {
  const d = mkdtempSync(join(tmpdir(), "mission-daemon-from-")), main = join(import.meta.dir, "..", "cmds", "mission.ts");
  const server = join(d, "server"), root = join(server, "node_modules", "@getpaseo", "server");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@getpaseo/server", version: PIN }));
  for (const [dir, text] of [["word", "{ not json"], ["env", "{}"]] as const) { mkdirSync(join(d, dir), { recursive: true }); writeFileSync(join(d, dir, "config.json"), text); }
  writeFileSync(join(d, "config.json"), JSON.stringify({ projects: {}, ledgerDir: join(d, "led"), paseoHome: join(d, "word") }));
  const r = spawnSync(process.execPath, [main, "daemon", "start"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: join(d, "config.json"), MISSION_DAEMON_HOME: join(d, "dh"), MISSION_DAEMON_SERVER: server, PASEO_HOME: join(d, "env") } });
  expect(r.status).toBe(1);
  expect(r.stderr).toBe(`mission daemon: cannot carry ${join(d, "word", "config.json")}: not valid JSON\n`);
});

test("daemonDropEnv defaults to keeping every login on daemon start", async () => {
  const env = { PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "one", ANTHROPIC_API_KEY: "two", ANTHROPIC_AUTH_TOKEN: "three" };
  const f = fake({ ok: true, spawned: true, pid: 5, listen: "/s" });
  expect(await daemonCmd(["start"], world(), { ...env }, io().io, f.run)).toBe(0);
  expect(f.calls.length).toBeGreaterThan(1);
  for (const call of f.calls) expect(call.env).toEqual(env);
});

test("daemonDropEnv removes only named shell logins on every start and leaves configured profiles alone", async () => {
  const w = world(), from = join(w.server, "from");
  mkdirSync(from);
  const providers = { alternate: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "profile" } } };
  writeFileSync(join(from, "config.json"), JSON.stringify({ agents: { providers } }));
  for (const shell of ["one", "two", undefined]) {
    const f = fake({ ok: true, spawned: true, pid: 5, listen: "/s" }), { o, io: i } = io();
    const env = { PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: shell, ANTHROPIC_API_KEY: "kept" };
    const where = { ...w, unit: "mission-daemon", from, dropEnv: ["CLAUDE_CODE_OAUTH_TOKEN"] };
    expect(await daemonCmd(["start"], where, env, i, f.run)).toBe(0);
    expect(f.calls.length).toBeGreaterThan(1);
    for (const call of f.calls) expect(call.env).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "kept" });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(shell);
    expect(o.err).toBe("");
    expect(JSON.parse(readFileSync(join(w.home, "config.json"), "utf8")).agents.providers).toEqual(providers);
  }
});

test("bad daemonDropEnv refuses before spawning and does not echo values", async () => {
  for (const dropEnv of [null, "secret", ["CLAUDE_CODE_OAUTH_TOKN"], ["CLAUDE_CODE_OAUTH_TOKEN=secret"], [42], ["PATH"]]) {
    const w = world(), f = fake({}), { o, io: i } = io();
    const where = { ...w, dropEnv };
    expect(await daemonCmd(["start"], where, { CLAUDE_CODE_OAUTH_TOKEN: "secret" }, i, f.run)).toBe(1);
    expect(o.err).toContain("daemonDropEnv");
    expect(o.err).not.toContain("secret");
    expect(f.calls).toEqual([]);
    expect(existsSync(w.home)).toBe(false);
  }
});

test("the CLI reads daemonDropEnv from the selected config before starting anything", () => {
  const w = world(), file = join(w.server, "config.json");
  writeFileSync(file, JSON.stringify({ daemonDropEnv: ["bad=secret"], projects: {}, daemonServer: w.server }));
  const r = spawnSync(process.execPath, [join(import.meta.dir, "..", "cmds", "mission.ts"), "daemon", "start"], {
    encoding: "utf8", env: { HOME: w.home, MISSION_CONFIG: file, PATH: process.env.PATH ?? "", MISSION_DAEMON_NODE: "/no-such-node" },
  });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("daemonDropEnv");
  expect(r.stderr).not.toContain("secret");
});
