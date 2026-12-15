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
if (!existsSync(BIN)) { console.log(`FAIL: no ${BIN}: bun run build`); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
mkdirSync(fakeHome, { recursive: true });
writeFileSync(cfg, JSON.stringify({ projects: {}, ledgerDir: join(base, "ledgers"), daemon: "own" }));
const daemon = (home: string, word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server } });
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
  const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
  const c = createHostClient(listen, { clientId: "mission-hosts-probe", clientType: "cli", localCredential: () => readFileSync(join(home, "local-credential"), "utf8").trim(), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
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
const cleanup: (() => Promise<unknown>)[] = [];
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
  cleanup.push(() => a.api.hosts.remove(added.registrationId));
  let row = added;
  for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await a.api.hosts.list()).hosts.find((h) => h.registrationId === added.registrationId) ?? row; }
  line(row.status === "online", `A's link to B: ${row.status}`);
  console.log(say(`info the link's rights: ${JSON.stringify((row as { rights?: unknown }).rights ?? null)}`));
  const remote = await a.api.hosts.client(selfB.serverId);
  cleanup.unshift(() => remote.dispose());
  const ws = await step("workspaces.open on B", () => remote.workspaces.open(repo), (w) => !!w.id, (w) => w.directory === repo ? "the repo on B" : String(w.directory));
  if (ws) cleanup.unshift(() => remote.workspaces.archive(ws.id).catch(() => {}));
  const mcpUrl = "http://127.0.0.1:9/probe-mcp";
  // the mock provider takes no MCP server: B's refusal of one proves the field travels through A to B's daemon
  const mcpErr = await remote.agents.create({ config: { provider: "mock/e2e-fast-stream", mcpServers: { mission: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer probe-token" } } } }, cwd: repo, title: "probe mcp" })
    .then((h) => { cleanup.unshift(() => h.archive().catch(() => {})); return "made"; }, (e: Error) => e.message);
  line(/does not support MCP servers/.test(mcpErr), `mcpServers in a create through A reach B's daemon, which checks them: ${mcpErr}`);
  const agent = await step("agents.create on B in a new worktree (mock provider, systemPrompt, metadata)", () => remote.agents.create({
    config: { provider: "mock/e2e-fast-stream", systemPrompt: "probe rules" },
    cwd: repo, title: "probe lead", worktree: { mode: "branch-off", newBranch: "probe-wt", base: "main" }, metadata: { "mission.probe": "yes" },
  }), (h) => !!h.id, (h) => `cwd ${h.cwd === repo ? "the repo itself" : h.cwd ? "another folder" : "none yet"}`);
  if (agent) {
    cleanup.unshift(() => agent.archive().catch(() => {}));
    const cur = await step("refresh: the agent's snapshot", () => agent.refresh(), () => true, () => `cwd ${agent.cwd ?? "none"}`);
    void cur;
    const branches = git(repo, "worktree", "list").stdout;
    line(branches.includes("probe-wt"), `the worktree is made on B by B's daemon: ${branches.includes("probe-wt") ? "branch probe-wt listed" : "not listed"}`);
    await step("run a turn on B (mock), waits for its end", () => agent.run("hello from A", { timeoutMs: 60_000 } as never), (r) => !!r, (r) => `status ${(r as { status?: string }).status}`);
    await step("send a message to the agent on B", () => agent.send("a second message from A"));
    await step("waitForFinish of that turn", () => agent.waitForFinish(60_000), () => true, (r) => `status ${(r as { status?: string }).status}`);
    await step("timeline.refetch through A", () => agent.timeline.refetch(), (t) => JSON.stringify(t).includes("hello from A"), (t) => `${JSON.stringify(t).length} chars, has the prompt: ${JSON.stringify(t).includes("hello from A")}`);
    await step("setMetadata on the agent on B", () => agent.setMetadata({ "mission.stream": "probe" }));
    await step("B's own list shows the agent with its metadata", () => b.api.agents.list(), (l) => JSON.stringify(l).includes("mission.stream"), (l) => `${l.entries.length} agents`);
    await step("agents.list through A", () => remote.agents.list(), (l) => l.entries.some((e) => JSON.stringify(e).includes(agent.id)));
  }
  if (ws) {
    const term = await step("a terminal on B runs a check (bash -c) through A", () => remote.terminals.create({ workspaceId: ws.id, command: "bash", args: ["-c", "echo check-out-$((6*7)); echo EXIT=3; sleep 30"] }), (t) => !!t.id);
    if (term) {
      cleanup.unshift(() => term.kill().catch(() => {}));
      let text = "";
      for (let i = 0; i < 20 && !text.includes("EXIT="); i++) { await Bun.sleep(300); const cap = await term.capture({ stripAnsi: true }); text = JSON.stringify(cap); }
      line(text.includes("check-out-42") && text.includes("EXIT=3"), `capture reads its output and exit marker: ${text.includes("check-out-42") ? "output" : "no output"}, ${text.includes("EXIT=3") ? "exit 3" : "no exit"}`);
      await step("terminal kill through A", () => term.kill());
    }
  }
  await step("agent archive through A", async () => { if (!agent) throw new Error("no agent"); cleanup.shift(); return agent.archive(); }, (r) => !!r.archivedAt);
} catch (e) {
  bad++;
  console.log(say(`FAIL ${(e as Error).stack ?? e}`));
} finally {
  for (const f of cleanup) await f().catch(() => {});
  for (const o of opened) await o.c.close().catch(() => {});
  for (const [name, h] of Object.entries(homes)) { const r = daemon(h, "stop"); line(r.status === 0, `daemon ${name} stop -> ${r.status}`); }
  rmSync(repo, { recursive: true, force: true });
}
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
