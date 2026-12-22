// The probe of remote work (docs/research/hosts.md, The port): which calls of a client of B, routed through A's host
// link (hosts.client), work for a remote lead: a workspace, an agent made in a new worktree with a system prompt and an
// MCP server of its own, a turn, a send, its timeline, its metadata, a terminal that runs a command (a check), archive.
// The agent is Paseo's "mock" provider: no login is needed. It is there only in Paseo's dev mode (PASEO_NODE_ENV), and
// mission daemon passes no PASEO_ variable on, so B, once its home is made, is started by Paseo's own command: B stands
// for another machine's daemon, which Mission does not start either. Two daemons as in scripts/hosts-smoke.ts, homes of their own.
// Run: bun run build, then this. Prints one line per call, then PASS or FAIL: n. Nothing it prints names a folder here.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { hostPort, portOn } from "../server/daemon-port.ts";
import { HOST_KEY, type HostWorktree, manyPort } from "../server/many-port.ts";
import { runRemoteCheck } from "../server/remote-check.ts";
import { homeReach } from "../server/daemon-port.ts";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "hosts-probe");
const fakeHome = join(base, "home"), cfg = join(base, "config.json");
const homes = { a: join(base, "a"), b: join(base, "b") };
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN)) { console.log("FAIL: no dist/mission: bun run build"); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
mkdirSync(fakeHome, { recursive: true });
writeFileSync(cfg, JSON.stringify({ projects: {}, ledgerDir: join(base, "ledgers"), daemon: "own" }));
const daemon = (home: string, word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "" } });
const paseoStart = (home: string) => spawnSync("paseo", ["daemon", "start", "--home", home], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, PASEO_NODE_ENV: "development" } });
const say = (s: string): string => s.split(base).join("<probe>");
let bad = 0;
const line = (ok: boolean, what: string): void => { if (!ok) bad++; console.log(say(`${ok ? "ok  " : "FAIL"} ${what}`)); };
/** one call: its own line, a failure does not stop the next */
const step = async <T>(what: string, f: () => Promise<T>, ok: (v: T) => boolean = () => true, detail: (v: T) => string = () => ""): Promise<T | undefined> => {
  try { const v = await f(); line(ok(v), `${what}${detail(v) ? ": " + detail(v) : ""}`); return v; }
  catch (e) { line(false, `${what}: ${(e as Error).message}`); return undefined; }
};
const openOf = async (home: string) => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen; // a host link goes to this socket
  const { where: listenAt, legacy } = homeReach(home);
  const c = createHostClient(listenAt, { clientId: "mission-hosts-probe", clientType: "cli", ...(legacy ? { legacyLocalCredential: legacy } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c), listen };
};
const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...env, HOME: fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@invalid", GIT_COMMITTER_NAME: "probe", GIT_COMMITTER_EMAIL: "probe@invalid" } });
for (const h of Object.values(homes)) { daemon(h, "stop"); rmSync(join(h, "hosts.json"), { force: true }); }
// a repo only B works in: the probe's own, made anew each run
const repo = join(base, "repo-on-b");
rmSync(repo, { recursive: true, force: true });
rmSync(join(homes.b, "worktrees"), { recursive: true, force: true });
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main"); writeFileSync(join(repo, "README"), "probe\n"); git(repo, "add", "README"); git(repo, "commit", "-q", "-m", "probe");
const opened: { c: { close(): Promise<void> } }[] = [];
let archived = false;
const cleanup: [string, () => Promise<unknown>][] = [];
try {
  if (!existsSync(join(homes.b, "config.json"))) { daemon(homes.b, "start"); daemon(homes.b, "stop"); }
  for (const [name, h] of Object.entries(homes)) {
    const r = name === "b" ? paseoStart(h) : daemon(h, "start");
    line(r.status === 0, `daemon ${name} start -> ${r.status}`);
    if (r.status !== 0) throw new Error(`daemon ${name} did not start: ${(r.stdout + r.stderr).trim()}`);
  }
  const a = await openOf(homes.a); opened.push(a);
  const b = await openOf(homes.b); opened.push(b);
  const selfB = (await b.api.hosts.list()).self;
  const added = await a.api.hosts.add({ connection: b.listen, label: "b" });
  cleanup.push(["remove the host B from A", () => a.api.hosts.remove(added.registrationId)]);
  let row = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await a.api.hosts.list()).hosts.find((h) => h.registrationId === added.registrationId) ?? row; }
  line(row.status === "online", `A's link to B: ${row.status}`);
  console.log(say(`info the link's rights: ${JSON.stringify((row as { rights?: unknown }).rights ?? null)}`));
  const remote = await a.api.hosts.client(selfB.serverId);
  cleanup.unshift(["close the routed client", () => remote.dispose()]);
  const ws = await step("workspaces.open on B", () => remote.workspaces.open(repo), (w) => !!w.id, (w) => w.directory === repo ? "the repo on B" : String(w.directory));
  if (ws) cleanup.unshift(["archive the workspace on B", () => remote.workspaces.archive(ws.id)]);
  const mcpUrl = "http://127.0.0.1:9/probe-mcp";
  // the mock provider takes no MCP server: B's refusal of one proves the field travels through A to B's daemon
  const mcpErr = await remote.agents.create({ config: { provider: "mock/e2e-fast-stream", mcpServers: { mission: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer probe-token" } } } }, cwd: repo, title: "probe mcp" })
    .then((h) => { cleanup.unshift(["archive the agent made with mcpServers", () => h.archive()]); return "made"; }, (e: Error) => e.message);
  line(/does not support MCP servers/.test(mcpErr), `mcpServers in a create through A reach B's daemon, which checks them: ${mcpErr}`);
  const agent = await step("agents.create on B in a new worktree (mock provider, systemPrompt, metadata)", () => remote.agents.create({
    config: { provider: "mock/e2e-fast-stream", systemPrompt: "probe rules" },
    cwd: repo, title: "probe lead", worktree: { mode: "branch-off", newBranch: "probe-wt", base: "main" }, metadata: { "mission.probe": "yes" },
  }), (h) => !!h.id, (h) => `cwd ${h.cwd === repo ? "the repo itself" : h.cwd ? "another folder" : "none yet"}`);
  if (agent) {
    cleanup.unshift(["archive the agent", async () => { if (!archived) await agent.archive(); }]);
    await step("refresh: the agent's snapshot", () => agent.refresh());
    // the agent's folder is a worktree of the repo on B, on the new branch, in B's own worktrees folder
    const cwd = agent.cwd ?? "";
    const head = cwd === "" ? "" : git(cwd, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
    const common = cwd === "" ? "" : git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.trim();
    line(cwd.startsWith(join(homes.b, "worktrees")) && head === "probe-wt" && common === join(realpathSync(repo), ".git"),
      `the agent runs in a worktree B's daemon made: in B's worktrees ${cwd.startsWith(join(homes.b, "worktrees"))}, branch ${head || "none"}, of the repo ${common === join(realpathSync(repo), ".git")}`);
    const status = (r: unknown) => (r as { status?: string }).status;
    await step("run a turn on B (mock), waits for its end", () => agent.run("hello from A", { timeoutMs: 60_000 } as never), (r) => status(r) === "idle", (r) => `status ${status(r)}`);
    await step("send a message to the agent on B", () => agent.send("a second message from A"));
    await step("waitForFinish of that turn", () => agent.waitForFinish(60_000), (r) => status(r) === "idle", (r) => `status ${status(r)}`);
    await step("timeline.refetch through A has both messages", () => agent.timeline.refetch(), (t) => JSON.stringify(t).includes("hello from A") && JSON.stringify(t).includes("a second message from A"),
      (t) => `the prompt ${JSON.stringify(t).includes("hello from A")}, the send ${JSON.stringify(t).includes("a second message from A")}`);
    await step("setMetadata on the agent on B", () => agent.setMetadata({ "mission.stream": "probe" }));
    await step("B's own list shows the agent with its metadata", () => b.api.agents.list(), (l) => JSON.stringify(l).includes("mission.stream"), (l) => `${l.entries.length} agents`);
    await step("agents.list through A", () => remote.agents.list(), (l) => l.entries.some((e) => JSON.stringify(e).includes(agent.id)));
  }
  if (ws && agent?.cwd) {
    // a check as the home tool would run it: in the lead's worktree, its real exit code after a marker with a nonce
    const nonce = crypto.randomUUID().slice(0, 8);
    const check = 'test "$(git rev-parse --abbrev-ref HEAD)" = probe-wt && echo check-out-$((6*7)) && exit 3';
    const term = await step("a terminal on B runs a check in the lead's worktree through A", () => remote.terminals.create({ workspaceId: ws.id, cwd: agent.cwd ?? undefined, command: "bash", args: ["-c", `bash -c ${JSON.stringify(check)}; echo "EXIT-${nonce}=$?"; sleep 30`] }), (t) => !!t.id);
    if (term) {
      cleanup.unshift(["kill the terminal", () => term.kill().catch(() => {})]);
      let text = "";
      for (let i = 0; i < 30 && !text.includes(`EXIT-${nonce}=`); i++) { await Bun.sleep(300); text = JSON.stringify(await term.capture({ stripAnsi: true })); }
      const code = new RegExp(`EXIT-${nonce}=(\\d+)`).exec(text)?.[1] ?? "none";
      line(text.includes("check-out-42") && code === "3", `capture reads the check's output and its exit code: output ${text.includes("check-out-42")}, exit ${code}`);
      await step("terminal kill through A", () => term.kill());
    }
  }
  // Mission's own port over A and B (server/many-port.ts, server/daemon-port.ts hostPort): B as a host member
  if (agent) {
    const hp = await step("hostPort: a whole DaemonClient on B's route through A", () => hostPort(a.c, selfB.serverId), (h) => h.alive());
    if (hp) {
      const m = manyPort(portOn(a.c), [{ name: "host b", port: hp.port, strict: false, serverId: selfB.serverId }]);
      await step("manyPort agents: B's agent through A", () => m.port.agents("all"), (l) => l.some((x) => x.id === agent.id), (l) => `${l.length} agents`);
      await step("manyPort workspaces: B's workspace through A", () => m.port.workspaces("all"), (l) => l.some((x) => x.dir === repo), (l) => `${l.length} workspaces`);
      await step("manyPort schedules: B's list through A (routed, not in PaseoApi)", () => m.port.schedules(), (l) => Array.isArray(l) && m.offline().length === 0, (l) => `${l.length} schedules, offline ${JSON.stringify(m.offline())}`);
      await step("manyPort send: to B's agent, by its id", () => m.port.send(agent.id, "a message through manyPort", { steer: false, from: "" }));
      // a check of B's lead, as the CLI runs it for a remote lead (server/remote-check.ts): in its cwd on B, its real exit
      // code, and the evidence file hashed on B
      const evSha = new Bun.CryptoHasher("sha256").update("x").digest("hex");
      await step("remote check: B's lead's check runs on B in its cwd through A", () => runRemoteCheck(hp.port, { agentId: agent.id, cmd: "printf x > probe-ev.txt; git rev-parse --is-inside-work-tree; echo evidence: probe-ev.txt; exit 3", seconds: "20", host: "host b" }),
        (r) => r.rc === 3 && r.out === "true\nevidence: probe-ev.txt" && r.evidence?.sha256 === evSha && /^host b:\/.+\/probe-ev[.]txt$/.test(r.evidence.path),
        (r) => `rc ${r.rc}, out ${JSON.stringify(r.out)}, evidence named on B ${r.evidence?.path.startsWith("host b:/")}, hashed on B ${r.evidence?.sha256 === evSha}`);
      const wt = await step("manyPort createWorktree with host B: made by B's daemon", () => { const req: HostWorktree = { repo, branch: "probe-many", base: "main", fresh: true, host: selfB.serverId }; return m.port.createWorktree(req); },
        (w) => w.dir.startsWith(join(homes.b, "worktrees")), (w) => `in B's worktrees ${w.dir.startsWith(join(homes.b, "worktrees"))}`);
      if (wt) cleanup.unshift(["archive the manyPort worktree", () => b.api.workspaces.archive(wt.id)]);
      const other = join(base, "second-on-b");
      mkdirSync(other, { recursive: true });
      const wsId = await step("manyPort createWorkspace with mission.host B: on B, not on A", () => m.port.createWorkspace(other, "probe second", { [HOST_KEY]: selfB.serverId }));
      if (wsId) {
        cleanup.unshift(["archive the manyPort workspace", () => b.api.workspaces.archive(wsId)]);
        const [onB, onA] = await Promise.all([b.api.workspaces.list(), a.api.workspaces.list()]);
        line(JSON.stringify(onB).includes(wsId) && !JSON.stringify(onA).includes(wsId), "the new workspace is B's own and not A's");
      }
      await hp.close();
      const after = await step("manyPort with B's route closed: the read still answers", () => m.port.agents("all"), () => true, (l) => `${l.length} agents`);
      line(after !== undefined && m.offline().includes("host b"), `manyPort offline names B: ${JSON.stringify(m.offline())}`);
    }
  }
  await step("agent archive through A", async () => { if (!agent) throw new Error("no agent"); const r = await agent.archive(); archived = true; return r; }, (r) => !!r.archivedAt);
} catch (e) {
  bad++;
  console.log(say(`FAIL ${(e as Error).message ?? e}`));
} finally {
  for (const [what, f] of cleanup) await f().catch((e: Error) => line(false, `${what}: ${e.message}`));
  for (const o of opened) await o.c.close().catch(() => {});
  for (const [name, h] of Object.entries(homes)) { const r = daemon(h, "stop"); line(r.status === 0, `daemon ${name} stop -> ${r.status}`); }
  rmSync(repo, { recursive: true, force: true });
  rmSync(join(base, "second-on-b"), { recursive: true, force: true });
  rmSync(join(homes.b, "worktrees"), { recursive: true, force: true });
}
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
