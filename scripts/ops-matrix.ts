// The operations test of leg gaps (docs/missions/plugin-paseo.md, "What a lead needs, on every host", rows 1-10). It
// MEASURES what a lead gets today; it fixes nothing. Three scratch daemons that `mission daemon` starts, each in a home
// of its own (as scripts/hosts-smoke.ts): "home" adds B and C as hosts by socket and reaches them only with its own
// hosts.client(serverId) and routes. The lead has no model: a scripted ACP agent (test/ops/probe-agent.cjs), a custom
// ACP provider "probe" in each daemon's config.json. The Mission plugin of this worktree is installed on home (its own
// client) and on B (through home's route). Home's plugin uses home's ledger; B's plugin has a config of its own (as on
// another machine), whose project folder holds the probe's workspace: a clone of a scratch bare origin on m-probe.
// Rows print "pass", "FAIL <cause>" or "skip <why>", for home's own Paseo and for B where the row applies.
// Run: bun run build, then: bun scripts/ops-matrix.ts [--allow-fail] [install] [move]
//   --allow-fail: exit 0 when every row ran (pass, FAIL or skip, each with a cause); 1 when the run itself broke.
//   no flag: exit 0 only when every row passes. "move" (row 10 and a lead moved from B to C): not built yet.
//   ready: check the link on home and B, missing on C, then disabled on B.
//   peers: managed home and B, standalone C with the same working plugin.
//   isolation: compare normal and isolated scripted ACP children on home and B.
//   isolation --codex-prompt: also render real Codex prompt inputs inside each scratch child.
//   isolation --codex-turn: offline native Paseo Codex turns with a loopback model fixture.
//   isolation --codex-tools: call the home road and scratch MCP tool, then revoke the grant.
//   isolation --codex-stream: withdraw after Codex acknowledges a challenge in the open SSE response.
//   isolation --codex-switch: change an isolated ACP lead to native Codex, reload it and switch back.
//   isolation --claude-turn: native Claude Code start and reload against an offline Messages endpoint.
//   isolation --claude-alias: repeat through differently named providers that extend Claude.
//   isolation --native-switch: Claude alias to Codex and back with both offline model endpoints.
//   tools: the home controller opens the link from its lead record and releases it after retirement.
//   tools --cut: also remove B from home and add it again while B's lead waits on a slow linked check.
//   tools --restart-home: instead kill home's controller (SIGKILL) and start it again. --restart-b: reload B's plugin.
//   views: exercise row 8 with the built Mission app, Chromium and GenUI on both scratch daemons.
//   link: send the probe lead’s calls to home and run its check on B.
//   research: use a scratch entry to check push, reply, PATH and MCP on B. Add --paseo-cli for the installed CLI.
//   install: only the plugin on home and on B, one line each (running, or the install error); exit 0 when both run.
//   migrate: mission migrate of a native Claude lead from B to C on real daemons: refusal, rollback, good move, send
//     lock (scripts/ops-migrate.ts, six rows). migrate --managed: the same with b and c as managed peers.
// Any end of a run stops the scratch daemons it started: a fail, SIGINT, SIGTERM or SIGHUP here; a SIGKILL or a timeout
// in the run wrapper, which stops each process that still uses the run's folder. OPS_BREAK_AFTER_START=1 fails a run on
// purpose once its daemons run (the wrapper's cleanup proof).
// The plugin is installed as a host gets it from git: the worktree's files in <smoke>/plugin, then the build of
// paseo-plugin.json there (its copy of src/mission into node_modules: Paseo refuses a symlink into src/).
// What it prints names no folder of this machine: the run's folder is <smoke>. "evidence:" names the run's log there.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { routedClient } from "../server/tunnel-client.ts";
import { codexFixture } from "./ops-codex.ts";
import { localCodex, requireLoopback } from "./ops-codex-turn.ts";
import { claudeParent, localClaude } from "./ops-claude.ts";
import { cleanScratchHome, nativeSwitchGuard } from "./ops-native-switch.ts";

const args = process.argv.slice(2);
const toolsOnly = args.includes("tools");
const viewsOnly = args.includes("views");
const readyOnly = args.includes("ready");
const peersOnly = args.includes("peers");
const isolationOnly = args.includes("isolation");
const linkOnly = args.includes("link");
// tools --cut: also cut home's link to B during a slow linked check (b-cut)
// tools --cut | --restart-home | --restart-b: break the link one way while B's lead waits on a slow linked check (b-cut)
const breakWith = !toolsOnly ? "" : args.includes("--cut") ? "cut" : args.includes("--restart-home") ? "restart-home" : args.includes("--restart-b") ? "restart-b" : "";
const cutCheck = breakWith !== "";
let cutLink: ((removed: () => void) => Promise<void>) | undefined;
const research = args.includes("research");
const cliProbe = research && args.includes("--paseo-cli");
const allowFail = args.includes("--allow-fail"), installOnly = args.includes("install");
if (isolationOnly && (viewsOnly || toolsOnly || peersOnly || research || linkOnly || readyOnly || installOnly)) {
  console.error("Run isolation separately so both controls and both isolated launches are measured.");
  process.exit(1);
}
if (args.includes("move")) { console.log("move: FAIL not built"); process.exit(1); }

const ROOT = join(import.meta.dir, "..");
const BIN = join(ROOT, "dist", "mission"), PROBE = join(ROOT, "test", "ops", "probe-agent.cjs");
const env = process.env;
const realHome = env.HOME || homedir();
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const which = (cmd: string): string => spawnSync("bash", ["-c", `command -v ${cmd}`], { encoding: "utf8" }).stdout.trim();
const fromPaseo = (): string => { const p = which("paseo"); return p === "" ? "" : dirname(dirname(realpathSync(p))); };
// the server mission daemon pins (its own install, else the paseo CLI's): only read
const PIN: string = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).dependencies["@getpaseo/client"];
const versionIn = (dir: string): string => readJson(join(dir, "node_modules", "@getpaseo", "server", "package.json"))?.version ?? "";
const server = env.MISSION_DAEMON_SERVER || [join(realHome, ".local", "share", "mission-daemon", "server"), fromPaseo()].find((d) => d !== "" && versionIn(d) === PIN) || fromPaseo();
const NODE = which("node");
const nativeStream = args.includes("--codex-stream");
const nativeTools = nativeStream || args.includes("--codex-tools");
const nativeSwitch = args.includes("--codex-switch");
if (nativeSwitch && (nativeTools || args.includes("--codex-turn"))) throw new Error("Run each Codex check separately");
const native = nativeSwitch || nativeTools || args.includes("--codex-turn");
if (native && args.includes("--codex-prompt")) throw new Error("Run each Codex check separately");
const cross = args.includes("--native-switch");
if (cross && args.some(arg => arg !== "isolation" && arg !== "--native-switch")) throw new Error("Run isolation --native-switch separately");
const claudeAlias = cross || args.includes("--claude-alias");
const claudeMode = claudeAlias || args.includes("--claude-turn");
if (claudeMode && (!isolationOnly || native || args.includes("--codex-prompt") || (claudeAlias && args.includes("--claude-turn")))) {
  throw new Error("Run each Claude isolation check separately");
}
if (native || claudeMode) requireLoopback();
const claudeBin = claudeMode ? which("claude") : undefined;
if (claudeMode && !claudeBin) throw new Error("Claude check requires the native Claude Code CLI");
// the Codex CLI itself: a shell wrapper first on PATH (one that finds Codex under $HOME) fails in a private home
const realCodex = (): string => spawnSync("bash", ["-c", "type -ap codex"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)
  .find((p) => { try { return !/^#!.*\b(ba|z)?sh\b/.test(readFileSync(realpathSync(p), "utf8").slice(0, 80)); } catch { return false; } }) ?? "";
const codex = native || cross || args.includes("--codex-prompt") ? realCodex() : undefined;
if (codex !== undefined && (!isolationOnly || !codex)) {
  console.error("Codex checks need isolation and an installed Codex CLI");
  process.exit(1);
}
if (!existsSync(BIN)) { console.log("FAIL: no dist/mission: bun run build"); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
if (NODE === "") { console.log("FAIL: no node on PATH"); process.exit(1); }

const cache = join(env.XDG_CACHE_HOME || join(realHome, ".cache"), "mission", cliProbe ? "ops-matrix-cli" : "ops-matrix");
const evidenceDir = join(cache, "evidence");
mkdirSync(evidenceDir, { recursive: true });
if (args.includes("migrate")) {
  const managed = args.includes("--managed");
  if (args.length !== (managed ? 2 : 1)) { console.error("Run migrate alone (or migrate --managed)"); process.exit(1); }
  const { migrateMode } = await import("./ops-migrate.ts");
  process.exit(await migrateMode({ bin: BIN, server, cache, realHome, which, root: ROOT, managed }));
}
// A reopened workspace can restore an earlier run's lead with the same mission
// labels. Browser runs need fresh daemon records as well as fresh checkouts.
const withViews = viewsOnly || !(installOnly || toolsOnly || linkOnly || readyOnly || research || peersOnly || isolationOnly);
const scratch = claudeMode ? mkdtempSync(join(claudeParent(), "mission-claude-"))
  : withViews || peersOnly || isolationOnly ? mkdtempSync(join(isolationOnly ? realpathSync(cache) : cache, "run-")) : undefined;
const base = scratch ?? cache;
// a scratch outside the run folder (Claude mode, in /var/tmp): the wrapper removes it too, after a kill
if (env.MATRIX_RUN && scratch) appendFileSync(join(env.MATRIX_RUN, "scratch"), scratch + "\n");
const prompts = codex ? codexFixture(codex, NODE, base, (host) => wsOf(host as "home" | "b")) : undefined;
const fakeHome = join(base, "fake-home");
const names = ["home", "b", "c"] as const;
type Name = (typeof names)[number];
const homes: Record<Name, string> = { home: join(base, "home"), b: join(base, "b"), c: join(base, "c") };
const xdg = (n: Name) => join(base, "xdg", n);
const cfgOf = (n: Name) => join(xdg(n), "mission", "config.json");
const outOf = (n: Name) => join(base, "out", n);
const codexHome = (n: Name) => join(base, "discovery", n, "codex");
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
// mission daemon starts its controller beside each daemon, in that config's ledger folder: B and C have their own
const ledgers = { home: join(base, "ledgers"), b: join(base, "ledgers-b"), c: join(base, "ledgers-c") };
const PLUGIN = join(base, "plugin");
const origin = join(base, "origin.git");
const wsOf = (n: "home" | "b") => claudeMode ? join(base, "ws", "[team] " + n, "group", "checkout") : join(base, "ws", n);
const scratchLeads = new Set<string>();
const MISSION = "ops/probe", BRANCH = "m-probe", GRANTED = "probe-mcp";
// a host has only Paseo and the Mission plugin: no folder that holds a mission command of this machine is on its PATH
const hostPath = (env.PATH ?? "").split(delimiter).filter((d) => d !== "" && !existsSync(join(d, "mission"))).join(delimiter);

const evidence = join(evidenceDir, `run-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
// what the run prints and keeps names no folder of this machine
const say = (s: string): string => s.split(base).join("<smoke>").split(cache).join("<smoke>").split(realHome).join("<home>");
const keep = (s: string): void => appendFileSync(evidence, say(s) + "\n");
const print = (s: string): void => { console.log(say(s)); keep(s); };
const guard = cross ? nativeSwitchGuard() : undefined;
const claude = claudeBin ? localClaude(realpathSync(claudeBin), base, print, claudeAlias, guard) : undefined;
const turns = (native || cross) && codex && prompts
  ? localCodex(codex, prompts, print, nativeStream ? "stream" : nativeTools ? "tools" : "turn", guard) : undefined;
const note = (what: string, v: unknown): void => keep(`--- ${what}\n${typeof v === "string" ? v : JSON.stringify(v, null, 2)}`);

const childEnv = (n: Name) => ({
  // the run wrapper finds (and stops) each process of this run by it, also when the scratch is outside the run folder
  ...(env.MATRIX_RUN ? { MATRIX_RUN: env.MATRIX_RUN } : {}),
  PATH: hostPath, HOME: fakeHome, XDG_CONFIG_HOME: xdg(n), MISSION_CONFIG: cfgOf(n),
  MISSION_DAEMON_HOME: homes[n], MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "",
  // Opening the board triggers Codex app-server discovery even for a scripted
  // agent. Keep discovery state per scratch host and leave HOME as a tripwire.
  ...(withViews || turns || claude ? { CODEX_HOME: codexHome(n) } : {}),
});
// The Mission binary pins one server version. Also probe the installed Paseo CLI in separate scratch homes.
const daemon = (n: Name, word: string) => cliProbe || (peersOnly && n === "c")
  ? spawnSync(which("paseo"), ["daemon", word, "--home", homes[n]], { encoding: "utf8", timeout: 120_000, env: childEnv(n) })
  : spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: childEnv(n) });
const gitEnv = { PATH: env.PATH ?? "", HOME: fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@invalid", GIT_COMMITTER_NAME: "probe", GIT_COMMITTER_EMAIL: "probe@invalid" };
const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8", env: gitEnv });
/** the mission command as home runs it: home's config, nothing of this machine. The scratch is the human's own script
 *  (MISSION_HUMAN=1, no agent id: cmds/mission.ts), so it may seed the scratch ledger's road. */
const missionWith = (ledgerDir: string, ...a: string[]) => spawnSync(BIN, a, { cwd: wsOf("home"), encoding: "utf8", timeout: 60_000, env: { PATH: hostPath, HOME: fakeHome, MISSION_CONFIG: cfgOf("home"), MISSION_LEDGER_DIR: ledgerDir, MISSION_HUMAN: "1" } });
const missionAt = (...a: string[]) => missionWith(ledgers.home, ...a);

// ---- the scratch world, made anew each run ----
for (const n of names) { daemon(n, "stop"); rmSync(join(homes[n], "hosts.json"), { force: true }); }
for (const d of [PLUGIN, fakeHome, join(base, "xdg"), join(base, "out"), ...Object.values(ledgers), origin, join(base, "ws"), join(base, "seed")]) rmSync(d, { recursive: true, force: true });
mkdirSync(fakeHome, { recursive: true });
for (const d of Object.values(ledgers)) mkdirSync(d, { recursive: true });
// row 6: a real MCP server, granted to the mission's project; the row passes only when the probe lists its tool
const PING = "probe_ping";
const mcpServer = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  ...(nativeStream ? { idleTimeout: 45 } : {}),
  async fetch(req) {
    if (req.method !== "POST") return new Response("", { status: 405 });
    const m: any = await req.json().catch(() => null);
    if (m === null || m.id === undefined) return new Response(null, { status: 202 });
    if (nativeStream && turns && m.method === undefined) return turns.acknowledge(m);
    if (nativeTools && turns && m.method === "tools/call") return turns.ping(m.params?.name, req.signal, m.id);
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "probe-mcp", version: "0" } }
      : m.method === "tools/list" ? { tools: [{ name: PING, description: "answers pong", inputSchema: { type: "object", properties: {} } }] }
      : m.method === "tools/call" ? { content: [{ type: "text", text: "pong" }] } : {};
    return Response.json({ jsonrpc: "2.0", id: m.id, result });
  },
});
const missionCfg = (n: "home" | "b" | "c") => ({
  projects: n === "c" ? {} : { ops: wsOf(n) }, ledgerDir: ledgers[n], daemon: "own",
  // row 6: an MCP server granted to the mission's project, on home's loopback (no login in it)
  mcp: {
    ...((toolsOnly || isolationOnly) && n !== "home" ? {} : {
      [GRANTED]: { host: "home", url: `http://127.0.0.1:${mcpServer.port}/mcp`, missions: ["ops/*"] },
    }),
    // B's own grant must never enter the linked lead's session.
    ...(isolationOnly ? { decoy: { host: "home", url: `http://127.0.0.1:${mcpServer.port}/decoy`,
      missions: [n === "home" ? "other/*" : "ops/*"] } } : {}),
  },
});
for (const n of names) { mkdirSync(dirname(cfgOf(n)), { recursive: true }); writeFileSync(cfgOf(n), JSON.stringify(missionCfg(n), null, 2)); }
// each daemon's own config, as mission daemon writes it, with the probe as a custom ACP provider
for (const n of names) {
  mkdirSync(homes[n], { recursive: true, mode: 0o700 });
  if (withViews || turns || claude) mkdirSync(codexHome(n), { recursive: true, mode: 0o700 });
  const personal = join(base, "personal", n);
  if (isolationOnly) {
    mkdirSync(personal, { recursive: true, mode: 0o700 });
    writeFileSync(join(personal, ".personal-marker"), crypto.randomUUID());
  }
  const fixture = n === "c" ? undefined : prompts?.provider(n, personal, homes[n]);
  const provider = (name: string) => ({
    extends: "acp", label: name === "probe" ? "Probe" : "Alternate",
    models: [{ id: "probe", label: "Probe", isDefault: true }],
    ...(isolationOnly
      ? { command: [NODE, PROBE, "--canary", outOf(n), name, ...(fixture?.args ?? [])],
        env: { HOME: personal, OPS_PERSONAL_MARKER: crypto.randomUUID(), ...fixture?.env } }
      : { command: [NODE, PROBE], env: { OPS_PROBE_OUT: outOf(n) } }),
  });
  writeFileSync(join(homes[n], ".mission-daemon"), "This folder is the Paseo home of mission daemon.\n");
  writeFileSync(join(homes[n], "config.json"), JSON.stringify({
    version: 1,
    daemon: { listen: `unix://${join(homes[n], "paseo.sock")}`, relay: { enabled: false } },
    features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } },
    agents: { skills: { selection: { mode: "custom", skills: [] } }, providers: {
      probe: provider("probe"), ...(isolationOnly ? { alternate: provider("alternate") } : {}),
      // The Accounts preload checks login with the profile's env, dropping the daemon's CODEX_HOME.
      ...(withViews ? { codex: { env: { CODEX_HOME: codexHome(n) } } } : {}),
      ...(turns && fixture ? { codex: { command: turns.command, env: { HOME: personal, ...fixture.env } } } : {}),
      ...(claude && n !== "c" ? claude.providers(n, personal) : {}),
    } },
    pluginsEnabled: true,
  }, null, 2), { mode: 0o600 });
}
// Native checks cover the linked worktree layout used by real leads.
mkdirSync(join(base, "seed"), { recursive: true });
git(base, "init", "-q", "--bare", origin);
git(join(base, "seed"), "init", "-q");
writeFileSync(join(base, "seed", "README"), "ops probe\n");
prompts?.seed(join(base, "seed"));
if (prompts) git(join(base, "seed"), "add", "AGENTS.md", ".agents");
if (claude) {
  claude.seed(join(base, "seed"));
  for (const n of ["home", "b"] as const) claude.parents(n, dirname(wsOf(n)));
  git(join(base, "seed"), "add", "CLAUDE.md", ".claude");
}
git(join(base, "seed"), "add", "README"); git(join(base, "seed"), "commit", "-q", "-m", "seed"); git(join(base, "seed"), "push", "-q", origin, "HEAD:main");
mkdirSync(join(base, "ws"), { recursive: true });
for (const n of ["home", "b"] as const) {
  const linked = (prompts || claude) && n === "b";
  const repo = linked ? join(base, "b-repo") : wsOf(n);
  const cloned = git(base, "clone", "-q", origin, repo);
  const checkout = linked ? git(repo, "worktree", "add", "-q", "-b", BRANCH, wsOf(n)) : git(repo, "checkout", "-q", "-b", BRANCH);
  const dotGit = (prompts || claude) && lstatSync(join(wsOf(n), ".git"), { throwIfNoEntry: false });
  if ((prompts || claude) && (cloned.status !== 0 || checkout.status !== 0 || !(linked ? dotGit?.isFile() : dotGit?.isDirectory()))) {
    console.error("FAIL: could not prepare scratch checkout " + n);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    process.exit(1);
  }
}
// the mission in home's ledger: one leg
const seeded = missionAt("leg", MISSION, "gaps", "now", nativeTools && turns ? turns.roadMarker : "measure what fails");
if (seeded.status !== 0) {
  print(`FAIL: cannot seed home's ledger: ${seeded.stdout}${seeded.stderr}`);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}

// ---- rows ----
type Part = { host: string; v: "pass" | "FAIL" | "skip"; why: string };
const leftRunning: string[] = [];
const rows: Record<number, { name: string; parts: Part[] }> = {};
const ROW_NAMES: Record<number, string> = { 1: "start and archive", 2: "mission tool call", 3: "mission command on PATH", 4: "check of a stream", 5: "rules in the session", 6: "granted MCP server", 7: "rotation", 8: "file links in Mission's app", 9: "branch on origin after a turn", 10: "host down seen" };
const mark = (n: number, host: string, v: Part["v"], why = ""): void => { (rows[n] ??= { name: ROW_NAMES[n], parts: [] }).parts.push({ host, v, why }); };

type Api = any;
const openOf = async (home: string) => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const listen: string = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")).listen;
  const listenAt: string = ((p) => p.ownerEndpoint || p.listen)(JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8"))); // the client: Paseo 0.22's owner socket
  const c: any = createHostClient(listenAt, { clientId: "mission-ops-matrix", clientType: "cli", connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return { c, api: createPaseoApi(c) as Api, listen };
};
const waitFile = async (f: string, ms: number): Promise<any> => { for (const t = Date.now(); Date.now() - t < ms; await Bun.sleep(250)) { const v = readJson(f); if (v !== null) return v; } return null; };
const ledgerText = (dir: string): string => { try { return readFileSync(join(dir, "ops", "probe.jsonl"), "utf8"); } catch { return ""; } };
const alivePid = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** b-cut.restarts: what a restart in the middle of a linked call must end in */
function restartChecks(kind: string, r: { ran: number; opened: any; road: any; led: string[] }): void {
  if (r.ran !== 1) throw new Error(kind + ": the check ran " + r.ran + " times");
  if (!r.opened || r.opened.error) throw new Error(kind + ": the call did not end: " + JSON.stringify(r.opened ?? null));
  // B's reload stops the lead's call in Paseo, or home answers it; either way the lead gets an error, never a false pass
  if (kind === "restart-b" && !(r.opened.isError && /Plugin stopped|home disconnected|may have run/.test(r.opened.text ?? ""))) throw new Error(kind + ": the call did not end in a stop or may-have-run: " + JSON.stringify(r.opened));
  // home's ledger has the open once, with no "not run": no result (not known) or the check's true one (it fails as written)
  if (r.led.length !== 1 || !r.led[0].includes('"kind":"open"')) throw new Error(kind + ": home's ledger should have the open once: " + r.led.join(" | "));
  if (r.led.some(l => /not run/.test(l) || (/"baseline"/.test(l) && !l.includes('"baseline":"fail"')))) throw new Error(kind + ": home wrote a false check result: " + r.led.join(" | "));
  // home's store had the call's start and no result: the lead is told it may have run, and nothing runs again
  if (kind === "restart-home" && !/home stopped during this call; it may have run/.test(r.opened.text ?? "")) throw new Error(kind + ": the lead was not told the call may have run: " + JSON.stringify(r.opened));
  if (!r.road || r.road.error || r.road.isError) throw new Error(kind + ": the link did not carry a call after the restart");
}
const short = (s: string, n = 160): string => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };

/** The plugin as a host gets it from git: the files git tracks (an untracked .env or .npmrc never goes) in PLUGIN,
 *  then each build command of paseo-plugin.json there, as Paseo runs them. "" when built, else why not. */
function stagePlugin(): string {
  const ls = spawnSync("git", ["ls-files", "-z", "--cached"], { cwd: ROOT, encoding: "utf8" });
  if (ls.status !== 0) return `its build failed: git ls-files: ${short(ls.stderr)}`;
  for (const f of ls.stdout.split("\0")) {
    if (f === "" || !existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(PLUGIN, f)), { recursive: true });
    cpSync(join(ROOT, f), join(PLUGIN, f), { verbatimSymlinks: true });
  }
  if (research) cpSync(join(ROOT, "test/ops/route-plugin.ts"), join(PLUGIN, "index.server.ts"));
  // Supply a private root only in the temporary plugin entry. The normal
  // daemon strips caller MISSION_* variables and must keep doing so.
  if (isolationOnly) writeFileSync(join(PLUGIN, "index.server.ts"), `
    import { startPlugin } from "./server/plugin.ts";
    import { join } from "node:path";
    export default function contribute(server) {
      return startPlugin(server, { ...process.env, MISSION_ISOLATED_ROOT: join(process.env.PASEO_HOME, "lead-homes") });
    }
  `);
  for (const cmd of readJson(join(PLUGIN, "paseo-plugin.json"))?.build ?? []) {
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: PLUGIN, encoding: "utf8", timeout: 300_000 });
    note(`build ${cmd[0]} ${cmd[1]}`, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    if (r.status !== 0) return `its build failed: ${cmd[0]} ${cmd[1]}: exit ${r.status}: ${short(r.stderr || r.stdout)}`;
  }
  return "";
}

const cleanup: [string, () => Promise<unknown>][] = [];
if (turns) cleanup.push(["stop the offline model", turns.stop]);
if (claude) cleanup.push(["stop the offline Claude model", claude.stop]);
const opened: { c: { close(): Promise<void> } }[] = [];
let broke = "";
/** the Mission plugin on each host: "running", or why not (the cause of rows that need it) */
const plugin: Record<string, string> = { home: "not installed", B: "not installed" };
const pluginWhy = (H: string): string => (plugin[H] === "running" ? "" : "; no Mission plugin there (info line)");

// A busy daemon can finish the install after the client has given up. Only
// reconcile in fresh scratch homes, where this run is the only installer.
async function installMission(client: {
  installDirectoryPlugin(path: string): Promise<{ status: string }>;
  listPlugins(): Promise<{ id: string; enabled: boolean; status: string }[]>;
}) {
  try { return await client.installDirectoryPlugin(PLUGIN); }
  catch (error) {
    if (!scratch || !String(error).includes("No response to plugin.directory.install.request")) throw error;
    for (let i = 0; i < 30; i++) {
      const row = (await client.listPlugins()).find(p => p.id === "mission");
      if (row?.enabled && row.status === "running") {
        print("info install reply timed out, confirmed Mission running on the fresh daemon");
        return row;
      }
      if (row?.status === "failed") break;
      await Bun.sleep(1000);
    }
    throw error;
  }
}

// The scratch daemons and their providers run on this machine. Signal 0 only checks for existence.
function liveProviderPid(pid: unknown, label: string): number {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1) throw new Error(label + " missing provider pid");
  process.kill(pid, 0);
  return pid;
}

async function expectExit(pid: number, label: string): Promise<void> {
  for (const start = Date.now(); Date.now() - start < 15_000; await Bun.sleep(100)) {
    try { process.kill(pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      print(label + " previous provider exited");
      return;
    }
  }
  throw new Error(label + " previous provider still present");
}

async function withGrantWithdrawal<T>(check: (withdraw: () => void) => Promise<T>) {
  const cfg = cfgOf("home"), before = readFileSync(cfg, "utf8");
  try {
    const changed = JSON.parse(before);
    changed.mcp[GRANTED].missions = ["other/*"];
    return await check(() => writeFileSync(cfg, JSON.stringify(changed)));
  } finally { writeFileSync(cfg, before); }
}

/** One lead on one host: create, three turns (tools, shim, commit), archive; rows 1-6 and 9 for that host. */
// Move a lead from its Claude account to the Codex fallback with Mission's own rotation: that account is out, Codex
// has room. The scratch must actually exercise the switch to prove the return trip.
async function rotateToCodex(client: any, id: string, from: string, H: string, text: string): Promise<void> {
  const { keepAccounts } = await import("../server/rotation.ts");
  const { portOn } = await import("../server/daemon-port.ts");
  const { loadConfig } = await import("../server/core/config.ts");
  const real = portOn(client), later = new Date(Date.now() + 3_600_000).toISOString();
  const window = (usedPct: number) => [{ id: "w", usedPct, resetsAt: later }];
  if (!guard) throw new Error("Missing native switch guard");
  const check = guard;
  let listed = false;
  const port = { ...real,
    providerModes: async (ids: string[]) => {
      const modes = await real.providerModes!(ids);
      if (ids.includes("codex")) listed = modes.codex?.includes("auto-review") ?? false;
      return modes;
    },
    usage: async () => [{ id: from, status: "available", error: "", windows: window(99) }, { id: "codex", status: "available", error: "", windows: window(10) }],
    providers: async () => [from, "codex"],
    agents: async (view: "ls" | "all") => (await real.agents(view)).filter((a) => a.id === id).map((a) => ({ ...a, status: "running" })),
    switchProvider: (agentId: string, to: { provider: string; model: string | null; mode: string | null; thinking: string | null }) => {
      check.rotation([{ to: to.provider, mode: to.mode }], listed);
      return real.switchProvider!(agentId, to, text);
    },
  };
  const said: string[] = [];
  const keeper = keepAccounts({ cfg: { ...loadConfig(childEnv("home")), cacheDir: "", rotation: { accounts: [from], switchAt: 95, fallback: ["codex"] } },
    ports: async () => ({ ports: [{ name: H, port }], close: async () => {} }), say: (l) => said.push(l), everyMs: 0 });
  try {
    const moves = await keeper.look();
    guard.rotation(moves, listed);
    if (!moves.length) throw new Error(H + " lead stayed because Auto review was not listed. Switch untested. " + said.join("; "));
    print(H + " rotation moved the lead from " + from + " to the Codex fallback in mode " + moves[0].mode);
  } finally { keeper.close(); }
}

async function lead(host: "home" | "b", api: Api, client?: any, linkedHost?: string, views = false): Promise<void> {
  const route = host === "b" ? client : undefined;
  const H = host === "home" ? "home" : "B", ws = wsOf(host), nonce = crypto.randomUUID().slice(0, 8);
  const agentId = crypto.randomUUID();
  if (linkedHost) {
    const { tokenStore, leadTokensFile } = await import("../server/lead-tokens.ts");
    const store = tokenStore(leadTokensFile(ledgers.home));
    const state = join(ledgers.home, ".lead-mcp.json");
    const registration = store.mint({ agentId, mission: MISSION, serverId: linkedHost, name: "b" });
    store.setCheckout(registration, { dir: ws, branch: BRANCH });
    store.setPlugin(registration, "mission");
    cleanup.unshift(["remove test lead registration", async () => { store.revoke(l => l.agentId === agentId); }]);
    for (let i = 0; i < 100 && !readJson(state)?.linked?.includes(agentId); i++) await Bun.sleep(200);
    if (!readJson(state)?.linked?.includes(agentId)) throw new Error("controller did not link lead");
  }
  let agent: any, workspaceId: string;
  try {
    const w = await api.workspaces.open(ws);
    workspaceId = w.id ?? w;
    cleanup.unshift([`archive the workspace on ${H}`, () => api.workspaces.archive(w.id ?? w)]);
    if (turns) {
      const control = await w.agents.create({ config: { provider: "codex/gpt-5.4" }, title: "Ordinary Codex control" });
      let pid: number;
      try { pid = (await turns.check(control, host, "control")).pid; }
      finally { await control.archive(); }
      await expectExit(pid, H + " Codex control archive");
    }
    if (claude) {
      const control = await w.agents.create({ config: { provider: claude.name(host) + "/sonnet" }, title: "Ordinary Claude control" });
      let pid: number;
      try { pid = (await claude.check(control, host, "control")).pid; }
      finally { await control.archive(); }
      await expectExit(pid, H + " Claude control archive");
    }
    if (isolationOnly && !claude && (!turns || nativeSwitch)) for (const provider of nativeSwitch ? ["probe"] : ["probe", "alternate"]) {
      const control = await w.agents.create({ config: { provider: provider + "/probe" }, title: "ordinary ACP control" });
      const label = H + " ordinary " + provider;
      let controlPid: number;
      try {
        const session = await waitFile(join(outOf(host), control.id + "-session.json"), 60000);
        note(provider + " control on " + H, session?.canary ?? "missing");
        if (session?.canary?.provider !== provider || !session.canary.homeMarker || !session.canary.envMarker || session.env?.PASEO_HOME !== "set" ||
            session.canary.homeDigest !== digest(join(base, "personal", host))) throw new Error("ordinary ACP child did not see its own home and both markers");
        controlPid = liveProviderPid(session.canary.pid, label);
        if (prompts) print(prompts.verify(label, session.canary.codex, host));
        print(label + " child saw both personal markers");
      } finally { await control.archive(); }
      await expectExit(controlPid, label + " archive");
    }
    const provider = claude ? claude.name(host) + "/sonnet" : turns && !nativeSwitch ? "codex/gpt-5.4" : "probe/probe";
    // A Claude lead is refused while a .mcp.json is above its checkout (Claude would load it); then it goes.
    if (claude) {
      // a refused create keeps its id taken: a linked lead tries with another one
      const refused = await w.agents.create({ ...(linkedHost ? { agentId: crypto.randomUUID() } : {}), config: { provider, modeId: "auto" }, title: "ops probe lead",
        labels: { project: "ops", mission: "probe", role: "lead", gen: "1", ...(route || linkedHost ? { missionLink: "home" } : {}) } })
        .then(async (a: any) => { await a.archive().catch(() => {}); return ""; }, (e: Error) => String(e?.message ?? e));
      if (!refused.includes("Claude loads a .mcp.json above the checkout")) throw new Error(H + " a Claude lead opened with a .mcp.json above its checkout: " + short(refused || "no error"));
      print(H + " Claude lead refused while a .mcp.json is above its checkout");
      claude.dropParentMcp(host);
    }
    // A Claude or Codex lead starts in Mission's default mode, as mission start asks (server/core/config.ts mode).
    agent = await w.agents.create({ ...(linkedHost ? { agentId } : {}), config: { provider, ...(claude || (turns && !nativeSwitch) ? { modeId: "auto" } : {}) }, title: "ops probe lead", labels: { project: "ops", mission: "probe", role: "lead", gen: "1", ...(route || linkedHost ? { missionLink: "home" } : {}) } });
  } catch (e) {
    const why = `no agent: ${short((e as Error).message)}`;
    if (views) mark(8, H, "FAIL", why);
    else for (const r of [1, 2, 3, 4, 5, 6, 9]) mark(r, H, "FAIL", why);
    return;
  }
  if (isolationOnly || withViews) scratchLeads.add(agent.id);
  let archived = false;
  cleanup.unshift([`archive the agent on ${H}`, async () => { if (!archived) await agent.archive(); }]);
  if (route && !linkedHost) {
    const { serveLead } = await import("../server/link-home.ts");
    const { loadConfig } = await import("../server/core/config.ts");
    const close = await serveLead(route, {
      agent: agent.id, mission: MISSION, plugin: "mission", cfg: loadConfig(childEnv("home")),
      paseo: async () => { throw new Error("unexpected local Paseo call"); },
    }, e => print("link error: " + short(String(e))));
    cleanup.unshift(["release lead link", close]);
  }
  if (claude) {
    const first = await claude.check(agent, host, "start");
    await agent.reload();
    const resumed = await claude.check(agent, host, "reload", first.answer);
    if (first.pid === resumed.pid) throw new Error(H + " Claude reload kept the same process");
    await expectExit(first.pid, H + " Claude reload");
    let last = resumed;
    if (!cross) await claude.compact(agent, host, MISSION);
    if (cross) {
      if (!turns || !guard) throw new Error("Missing native switch fixture");
      const history = [first.prompt, first.answer, resumed.prompt, resumed.answer];
      // The move goes through Mission's rotation (server/rotation.ts, src/mission/accounts.ts planMoves, the daemon
      // port's switch), as a lead whose account is out moves to a Codex fallback. Only the usage and the lead's
      // running state are the scratch's; the mode is the one Paseo holds for the lead. Keep the turn's own prompt.
      const switched = await turns.check(agent, host, {
        history,
        switchToCodex: text => rotateToCodex(client, agent.id, claude.name(host), H, text),
      });
      await expectExit(resumed.pid, H + " Claude to Codex");
      history.push(switched.prompt, switched.answer);
      await agent.reload();
      const reloaded = await turns.check(agent, host, "reload", { history });
      await expectExit(switched.pid, H + " switched Codex reload");
      history.push(reloaded.prompt, reloaded.answer);
      const returned = await claude.check(agent, host, {
        history, count: 8, freshRule: claude.freshRule(ws),
        switchToClaude: text => client.switchAgentProvider(agent.id, { provider: claude.name(host), model: "sonnet", modeId: "auto", text, activeTurnBehavior: "queue" }),
      });
      await expectExit(reloaded.pid, H + " Codex to Claude");
      history.push(returned.prompt, returned.answer);
      const freshRule = claude.freshRule(ws);
      await agent.reload();
      last = await claude.check(agent, host, "reload", { history, count: 10, freshRule });
      await expectExit(returned.pid, H + " returned Claude reload");
      guard.verify(host);
      const replies = [first.answer, resumed.answer, switched.answer, reloaded.answer, returned.answer, last.answer];
      const page = await agent.timeline.refetch({ direction: "tail", limit: 128, projection: "projected" });
      const seen = page.entries.flatMap(({ item }: { item: { type: string; text?: string } }) =>
        item.type === "assistant_message" && item.text && replies.includes(item.text) ? [item.text] : []);
      if (JSON.stringify(seen) !== JSON.stringify(replies)) throw new Error(H + " native switch timeline lost or reordered replies");
      print(H + " Claude return and reload verified eight then ten prior messages and six ordered timeline replies");
    }
    if (!(await agent.archive())?.archivedAt) throw new Error(H + " Claude archive failed");
    archived = true;
    await expectExit(last.pid, H + " Claude archive");
    return;
  }
  if (turns && !nativeSwitch) {
    const previous = await turns.check(agent, host, "start");
    await agent.reload();
    const resumed = await turns.check(agent, host, "reload", previous.answer);
    if (previous.pid === resumed.pid) throw new Error(H + " Codex reload kept the same process");
    await expectExit(previous.pid, H + " Codex reload");
    if (nativeTools) {
      const denied = await withGrantWithdrawal(async withdraw => {
        const cut = await turns.check(agent, host, "interrupted", resumed.answer, withdraw);
        if (cut.pid !== resumed.pid) throw new Error(H + " Codex changed process during the pending ping");
        return turns.check(agent, host, "revoked", cut.answer);
      });
      if (denied.pid !== resumed.pid) throw new Error(H + " Codex changed process during revocation");
      const restored = await turns.check(agent, host, "restored", denied.answer);
      if (restored.pid !== resumed.pid) throw new Error(H + " Codex changed process after grant restoration");
    }
    if (!(await agent.archive())?.archivedAt) throw new Error(H + " Codex archive failed");
    archived = true;
    await expectExit(resumed.pid, H + " Codex archive");
    return;
  }
  const out = outOf(host), id = String(agent.id).replace(/[^A-Za-z0-9_-]/g, "_");
  const turn = async (word: string, arg: object): Promise<any> => {
    rmSync(join(out, `${id}-${word}.json`), { force: true });
    try {
      const r = await agent.run(`${word} ${JSON.stringify(arg)}`, { timeoutMs: 120_000 } as never);
      keep(`turn ${word} on ${H}: ${r?.status}`);
      if (isolationOnly && r?.status !== "idle") throw new Error(H + " isolated turn did not finish");
    } catch (e) {
      if (isolationOnly) throw e;
      keep(`turn ${word} on ${H} threw: ${(e as Error).message}`);
    }
    return waitFile(join(out, `${id}-${word}.json`), 10_000);
  };
  const session = await waitFile(join(out, `${id}-session.json`), 60_000);
  note(`session on ${H}`, session ?? "none");
  const verifyRevocation = (launch?: string) => withGrantWithdrawal(async withdraw => {
    withdraw();
    const denied = await turn("revoked", { name: GRANTED });
    if (launch && denied?.launch !== launch) throw new Error(H + " wrong process checked revocation");
    if (!denied?.error?.includes("HTTP 403")) throw new Error(H + " lost grant did not return 403");
    print(H + " MCP: home revoked the grant and the next request returned 403");
  });
  if (isolationOnly) {
    const file = join(out, id + "-session.json");
    const launches = new Set<string>();
    const nativeSessions = new Set<string>();
    let activePid: number | undefined;
    const checkpoints: string[] = [];
    const history: string[] = [];
    const verify = async (phase: "start" | "reload" | "switch" | "switch-back", current: any) => {
      const label = H + " " + phase, seen = current?.canary;
      note(label + " canary", seen ?? "missing");
      const provider = phase === "switch" ? "alternate" : "probe";
      const expected = join(homes[host], "lead-homes", digest(JSON.stringify([id, provider])));
      if (seen?.provider !== provider || seen.homeMarker !== false || seen.envMarker !== false || seen.ownConfig !== true ||
          current.env?.PASEO_HOME !== null || current.env?.PASEO_AGENT_ID !== id ||
          JSON.stringify(current.env.MISSION_KEYS) !== '["MISSION_KEY"]' ||
          seen.homeDigest !== digest(expected) || !existsSync(expected)) throw new Error(label + " isolated ACP environment mismatch");
      const reload = phase === "reload";
      const saved = reload || phase === "switch-back";
      if (!seen.launch || launches.has(seen.launch) || !seen.native || seen.saved !== saved ||
          seen.method !== (reload ? "session/load" : "session/new") || nativeSessions.has(seen.native) !== reload) {
        throw new Error(label + " native session or saved state mismatch");
      }
      launches.add(seen.launch);
      nativeSessions.add(seen.native);
      const nextPid = liveProviderPid(seen.pid, label);
      if (prompts) print(prompts.verify(label, seen.codex));
      if (activePid !== undefined) await expectExit(activePid, label);
      activePid = nextPid;
      const checkpoint = "checkpoint-" + crypto.randomUUID();
      const answer = await turn(checkpoint, {});
      if (answer?.launch !== seen.launch || answer.said !== checkpoint + " {}") {
        throw new Error(label + " checkpoint reached the wrong process");
      }
      checkpoints.push("probe: " + checkpoint + " done");
      history.push(checkpoint + " {}", "probe: " + checkpoint + " done");
      const page = await agent.timeline.refetch({ direction: "tail", limit: 128, projection: "projected" });
      const replies = page.entries.flatMap(({ item }: { item: { type: string; text?: string } }) =>
        item.type === "assistant_message" && item.text && (item.text.startsWith("probe: checkpoint-") || checkpoints.includes(item.text)) ? [item.text] : []);
      if (JSON.stringify(replies) !== JSON.stringify(checkpoints)) throw new Error(label + " timeline lost or reordered checkpoints");
      print(label + " ordered timeline replies verified " + checkpoints.length);
      const road = await turn("shim", { mission: MISSION });
      if (!current.missionOnPath || !road?.which || road.launch !== seen.launch || road.code !== 0 || !road.stdout?.includes("measure what fails")) {
        throw new Error(label + " isolated command did not read the seeded home road (exit " + road?.code + ")");
      }
      const names = current.mcpServers.map((s: { name: string }) => s.name).sort();
      if (JSON.stringify(names) !== JSON.stringify(["paseo", GRANTED])) throw new Error(label + " unexpected isolated MCP list");
      const grant = await turn("grant", { name: GRANTED, tool: PING });
      if (!grant?.listed || !grant.pong || grant.launch !== seen.launch) throw new Error(label + " isolated MCP tool did not answer");
      // home keeps the call log of every lead; a lead on B is logged there with B's server id, not "home"
      const calls = join(ledgers.home, ".mcp-calls.jsonl");
      if (!(existsSync(calls) ? readFileSync(calls, "utf8") : "").split("\n").filter(Boolean).some(l => { const r = JSON.parse(l); return r.tool === PING && r.lead === id && r.mission === MISSION && (host === "home") === (r.host === "home"); }))
        throw new Error(label + " call log at home has no row for the isolated MCP call");
      await verifyRevocation(seen.launch);
      print(label + " " + seen.method + " clean home, saved state " + seen.saved + ", home road, grant and revocation passed");
      return expected;
    };
    const first = await verify("start", session);
    writeFileSync(join(first, ".probe-state"), "saved");
    rmSync(file);
    await agent.reload();
    await verify("reload", await waitFile(file, 30_000));
    for (const phase of ["switch", "switch-back"] as const) {
      if (phase === "switch" && nativeSwitch) {
        if (!turns || !activePid) throw new Error(H + " missing provider before switch");
        const switched = await turns.check(agent, host, {
          history,
          switchToCodex: text => client.switchAgentProvider(id, { provider: "codex", model: "gpt-5.4", text, activeTurnBehavior: "queue" }),
        });
        await expectExit(activePid, H + " ACP to Codex");
        await agent.reload();
        history.push(switched.prompt, switched.answer);
        const resumed = await turns.check(agent, host, "reload", { history });
        await expectExit(switched.pid, H + " switched Codex reload");
        activePid = resumed.pid;
        checkpoints.push(switched.answer, resumed.answer);
        // Only synthetic checkpoints go to the probe, never the provider transcript.
        history.push(resumed.prompt, resumed.answer);
        writeFileSync(join(out, id + "-expected-history"), JSON.stringify(history), { mode: 0o600 });
        continue;
      }
      rmSync(file);
      const marker = "handoff-" + crypto.randomUUID();
      await client.switchAgentProvider(id, {
        provider: phase === "switch" ? "alternate" : "probe", model: "probe", text: marker, activeTurnBehavior: "queue",
      });
      const next = await waitFile(file, 30_000);
      const reply = await waitFile(join(out, id + "-" + marker + ".json"), 30_000);
      if (prompts) prompts.verifyHandoff(reply?.markers);
      if (nativeSwitch) {
        if (history.length !== 8 || reply?.ordered !== history.length + 1) {
          throw new Error(H + " return handoff missing or reordered checkpoint after " + reply?.ordered + " matches");
        }
        print(H + " ACP handoff contains all eight prior checkpoint messages in order and no personal or ancestor markers");
      }
      if (!reply?.received || !reply.launch || reply.launch !== next?.canary?.launch ||
          (await agent.waitForFinish(60_000))?.status !== "idle") {
        throw new Error(H + " " + phase + " did not complete the handoff in the new process");
      }
      await verify(phase, next);
    }
    if (activePid === undefined || !(await agent.archive())?.archivedAt) throw new Error(H + " failed to archive the lead");
    archived = true;
    await expectExit(activePid, H + " archive");
    return;
  }
  if (views) {
    try {
      const { checkViews } = await import("./ops-views.ts");
      const side = linkedHost ? "linked" : "home";
      const marker = side + "-" + nonce;
      writeFileSync(join(ws, "example.ts"), `// scratch checkout\nexport const origin = "${marker}";\nexport const ready = true;\n`);
      writeFileSync(join(ws, "README"), `Change from ${marker}\n`);
      const image = join(ROOT, "app/cmds/public", linkedHost ? "apple-touch-icon.png" : "icon-192.png");
      cpSync(image, join(ws, "badge.png"));
      const reply = await turn("views", {});
      if (!reply || reply.error) throw new Error(reply?.error || "probe did not finish the views turn");
      const output = env.OPS_VIEWS_OUT || join(evidenceDir, "views");
      await checkViews({ env: { ...childEnv("home"), XDG_DATA_HOME: join(base, "app-data"), APP_LEDGER_DIR: ledgers.home, PASEO_HOME: homes.home },
        output, side, marker, image, server: linkedHost ?? "", log: keep });
      mark(8, H, "pass", `chat, road, file, snippet, image and diff: ${output}/${side}.png`);
    } catch (error) {
      keep(String((error as Error).stack));
      mark(8, H, "FAIL", short((error as Error).message, 340));
    } finally {
      await agent.archive();
      archived = true;
    }
    return;
  }
  // A label alone is read-only. Use the same birth record as mission start
  // for the local probe. The linked probe is registered at home above.
  if (host === "home") await client.setAgentMetadata(agent.id, {
    mission: { key: MISSION, project: "ops", slug: "probe", gen: 1, prev: "", workspace: workspaceId },
  });
  const checkFile = join(out, `check-${nonce}.txt`);
  const check = linkedHost && toolsOnly
    ? `if [ -f '${checkFile}' ]; then echo 'evidence: ${checkFile}'; mission road ${MISSION} >/dev/null; else printf '%s\\n' "$PASEO_HOME" "$PWD" "$MISSION_IN_CHECK" > '${checkFile}'; exit 1; fi`
    : `printf '%s\\n' "$PASEO_HOME" "$PWD" > '${checkFile}'; exit 1`;
  const tools = await turn("tools", { mission: MISSION, nonce, check, linked: !!linkedHost && toolsOnly });
  note(`tools on ${H}`, tools ?? "none");
  if (research) {
    const ping = tools?.servers?.find((s: any) => s.name === GRANTED)?.tools?.includes(PING);
    print(`probe PATH: ${!!session?.probePath}, MCP tools/list: ${!!ping}`);
    if (!session?.probePath || !ping) throw new Error("probe launch failed");
    return;
  }
  if (linkedHost && toolsOnly) {
    const granted = tools?.servers?.find((s: any) => s.name === GRANTED);
    if (granted?.calls?.[PING]?.text !== "pong") throw new Error("linked MCP ping failed: " + short(JSON.stringify(granted ?? "missing")));
    print("linked MCP: listed the granted tool and got pong from home");
    const logged = (existsSync(join(ledgers.home, ".mcp-calls.jsonl")) ? readFileSync(join(ledgers.home, ".mcp-calls.jsonl"), "utf8") : "").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
    if (!logged.some((r: any) => r.tool === PING && r.server === GRANTED && r.mission === MISSION && r.lead === agent.id)) throw new Error("call log has no row for the linked MCP ping: " + short(JSON.stringify(logged)));
    print("call log: home logged the ping with its lead, mission and server");
    const result = tools?.servers?.find((s: any) => s.tools?.includes("mission_log"));
    const { LINK_TOOLS } = await import("../shared/lead-tools.ts");
    const expected = LINK_TOOLS.map(t => "mission_" + t.name);
    if (!expected.every(name => result?.tools.includes(name))) throw new Error("missing lead tools");
    const calls = result.calls;
    if (!result.leadSkill || !calls.mission_rules?.text?.includes("Plan the work. Check the result. Report to the human.") ||
        !calls.mission_rules.text.includes(MISSION)) throw new Error("ACP missing the linked skill or home rules");
    print("linked ACP: found the lead skill on mission_rules and read the mission's rules from home");
    const log = ledgerText(ledgers.home);
    if (!log.includes("probe note " + nonce) || !log.includes("found: " + nonce) || ledgerText(ledgers.b).includes(nonce)) {
      throw new Error("linked writes did not land only at home");
    }
    if (!calls.mission_leg_show?.text.includes(nonce) || !calls.mission_ledger?.text.includes("s-" + nonce)) throw new Error("missing lead reads");
    if (Object.values(calls).some((r: any) => r.isError !== false)) throw new Error("lead tool failed");
    const ran = existsSync(checkFile) ? readFileSync(checkFile, "utf8").split("\n") : [];
    if (ran[0] !== homes.b || ran[1] !== ws || ran[2] !== "1" || !log.split("\n").some(l => l.includes("s-" + nonce) && l.includes('"baseline":"fail"'))) {
      throw new Error("linked check did not run on B with failing baseline at home");
    }
    const shell = await turn("shim", { mission: MISSION, nonce, linked: true });
    note("linked shell", shell);
    if (shell?.rules?.code !== 0 || !shell.rules.stdout.includes(`Work and test only in ${ws} on ${BRANCH}. Before each ship`) ||
        shell.rules.stdout.trimEnd() !== calls.mission_rules.text.trimEnd()) throw new Error("linked shell and tool rules did not agree on B's checkout");
    print("linked rules: the shell and mission_rules agree on B's directory and branch");
    const proof = new Bun.CryptoHasher("sha256").update(readFileSync(checkFile)).digest("hex").slice(0, 16);
    if (shell?.close?.code !== 0 || !ledgerText(ledgers.home).split("\n").some(l =>
      l.includes("s-" + nonce) && l.includes('"res":"ok"') && l.includes(proof) && l.includes("b:" + checkFile))) {
      throw new Error("linked shell close did not bring host evidence home");
    }
    print("check on B failed at open, read home and passed at close with host evidence");
    const ref = missionAt("ledger", MISSION);
    if (!shell?.which || shell.read.code !== 0 || !shell.read.stdout.includes(nonce) || shell.write.code !== 0 ||
        shell.ledger.code !== 0 || shell.ledger.stdout !== ref.stdout || shell.ledger.stderr !== ref.stderr ||
        !ledgerText(ledgers.home).includes("shell note " + nonce) || ledgerText(ledgers.b).includes(nonce) ||
        shell.denied.code !== 1 || !shell.denied.stderr) throw new Error("remote shell did not match home");
    print("plugin PATH: leg show and log passed, ledger matches home, foreign write refused");
    const { termRunOn } = await import("../server/term-run.ts");
    const terminal = termRunOn(route, { cwd: ws, workspaceId });
    const read = await terminal('command -v mission && mission ledger "$1"', [MISSION], "");
    note("terminal ledger", read);
    if (read.code !== 0 || !read.out.startsWith(shell.which + "\n") || !read.out.includes("shell note " + nonce)) {
      throw new Error("workspace terminal did not read home through the plugin");
    }
    print("workspace terminal reads home through the same command");
    // The session is still open. A changed grant at home must stop the very next call.
    await verifyRevocation();
    if (cutCheck) {
      // b-cut: the link drops while home waits on B's check. The call must end in one result, the check run once.
      const runs = join(out, `cut-runs-${nonce}.txt`), stream = "s-cut-" + nonce;
      const ended = runs + ".done";
      const slow = `printf x >> '${runs}'; sleep ${breakWith === "restart-b" ? 20 : 8}; : > '${ended}'; echo 'cut check failed, as open wants'; exit 1`;
      const pending = turn("cut", { mission: MISSION, nonce: "cut-" + nonce, check: slow });
      for (let i = 0; i < 120 && !existsSync(runs); i++) await Bun.sleep(250);
      if (!existsSync(runs)) throw new Error("the slow check did not start on B");
      if (!cutLink) throw new Error("no way to cut the link");
      // home's log after the cut only: a line from before it proves nothing
      const homeLog = () => existsSync(join(ledgers.home, ".lead-mcp.log")) ? readFileSync(join(ledgers.home, ".lead-mcp.log"), "utf8") : "";
      const logAt = homeLog().length;
      await cutLink(() => { if (existsSync(ended)) throw new Error("the cut came after the check ended"); });
      if (breakWith === "cut") print("cut: home removed B while B's check ran, and added it again");
      const res = (await pending) ?? await waitFile(join(out, `${id}-cut.json`), 150_000);
      if (breakWith !== "cut") {
        // b-cut.restarts: measure first; the expected outcome is asserted below. Wait until no process works on this call
        // (a home-side retry may live up to its 90 s window), so a late ledger line is seen.
        await Bun.sleep(9000);
        const busy = () => Bun.spawnSync(["pgrep", "-f", "cut-" + nonce]).exitCode === 0;
        for (let i = 0; i < 400 && busy(); i++) await Bun.sleep(250);
        if (busy()) throw new Error(breakWith + ": a process still works on the call after 100 s");
        // a reload of B's plugin makes Paseo resume the lead's session; the scripted probe cannot resume (no ACP session
        // resume), so for B the link back is home's own state: the link was lost, dialed again, and the lead is linked
        const lost = "connection lost for " + String(agent.id).slice(0, 7) + "; dialing again";
        const relinked = async () => { for (let i = 0; i < 120; i++) { const log = homeLog().slice(logAt); if (log.includes(lost) && readJson(join(ledgers.home, ".lead-mcp.json"))?.linked?.includes(agent.id)) return { isError: false, text: "lost, then linked again" }; await Bun.sleep(250); } return { isError: true, text: "not lost and linked again" }; };
        const after = breakWith === "restart-b" ? { calls: { mission_road: await relinked() } } : await turn("cut", { mission: MISSION, nonce: "after-" + nonce, check: "exit 1" });
        const ran = readFileSync(runs, "utf8").length, led = ledgerText(ledgers.home).split("\n").filter(l => l.includes(stream));
        note("restart result", res ?? "none"); note("restart after", after ?? "none"); note("restart ledger", led.join("\n"));
        print(`${breakWith}: check ran ${ran} time(s); open: ${short(JSON.stringify(res?.calls?.mission_open ?? res ?? "none"), 400)}; after: ${short(JSON.stringify(after?.calls?.mission_road ?? after ?? "none"), 200)}; ledger: ${short(led.join(" | "), 400)}`);
        restartChecks(breakWith, { ran, opened: res?.calls?.mission_open, road: after?.calls?.mission_road, led });
      } else {
      const ran = readFileSync(runs, "utf8").length, led = ledgerText(ledgers.home).split("\n").filter(l => l.includes(stream));
      note("cut result", res ?? "none");
      note("cut ledger", led.join("\n"));
      const opened = res?.calls?.mission_open, road = res?.calls?.mission_road;
      print(`cut: check ran ${ran} time(s); open: ${short(JSON.stringify(opened ?? "none"), 300)}; ledger: ${short(led.join(" | "), 400)}`);
      if (ran !== 1) throw new Error("the cut check ran " + ran + " times");
      if (!opened || opened.error || opened.isError) throw new Error("the cut call did not end in its result");
      if (!road || road.error || road.isError) throw new Error("the link did not carry a call after the cut");
      if (!led.some(l => l.includes('"baseline":"fail"'))) throw new Error("home's ledger has no check result for the cut call");
      const leadLog = homeLog().slice(logAt);
      if (!leadLog.includes("connection lost for " + String(agent.id).slice(0, 7) + "; dialing again")) throw new Error("home's link to B was not cut and dialed again");
      print("cut: the call ended in its one result over the new link; the check ran once and home's ledger has it");
      }
    }
    const { tokenStore, leadTokensFile } = await import("../server/lead-tokens.ts");
    tokenStore(leadTokensFile(ledgers.home)).revoke(l => l.agentId === agent.id);
    const active = () => readJson(join(ledgers.home, ".lead-mcp.json"))?.linked?.includes(agent.id);
    for (let i = 0; i < 50 && active(); i++) await Bun.sleep(100);
    if (active()) throw new Error("link remained after revoke");
    print("controller linked B, writes only at home, reads returned, link retired");
    // b-cut: home kept each of B's linked calls by id, with its result (server/link-calls.ts)
    const keptFile = join(ledgers.home, ".link-calls.jsonl");
    const kept = (existsSync(keptFile) ? readFileSync(keptFile, "utf8") : "").split("\n").filter(Boolean).map(l => JSON.parse(l))
      .filter((r: { key: string; result?: unknown }) => JSON.parse(r.key)[0] === agent.id && r.result);
    if (kept.length === 0) throw new Error("home kept none of B's linked calls (" + (existsSync(keptFile) ? "rows for other agents only" : "no " + keptFile) + ")");
    print("home kept " + kept.length + " of B's linked calls by id, each with its result");
    return;
  }
  if (route && !linkedHost) {
    const calls = tools?.servers?.find((s: any) => s.tools?.includes("mission_log"))?.calls;
    const central = ledgerText(ledgers.home), local = ledgerText(ledgers.b);
    const ran = existsSync(checkFile) ? readFileSync(checkFile, "utf8").split("\n") : [];
    const logged = central.includes("probe note " + nonce) && !local.includes(nonce);
    const checked = ran[0] === homes.b && ran[1] === ws && central.split("\n").some(line =>
      line.includes('"s-' + nonce + '"') && line.includes('"baseline":"fail"'));
    print(`link B: log only at home ${logged}, check on B with result at home ${checked}`);
    if (!logged || !checked || ["mission_log", "mission_open", "mission_road", "mission_rules"].some(k => calls?.[k]?.isError !== false)) {
      throw new Error("lead link failed: " + short(JSON.stringify(calls ?? {}), 200));
    }
    return;
  }
  // row 3 at home's side first, in the same minute as the probe's
  const shim = await turn("shim", { mission: MISSION });
  const ref = missionAt("road", MISSION);
  note(`shim on ${H}`, shim ?? "none"); note("mission road at home", ref.stdout + ref.stderr);
  const commit = await turn("commit", { nonce });
  note(`commit on ${H}`, commit ?? "none");
  await Bun.sleep(3000); // agent.turn.after runs after the turn has ended

  // row 1
  try { const r = await agent.archive(); archived = true; mark(1, H, r?.archivedAt ? "pass" : "FAIL", r?.archivedAt ? "" : "archive gave no archivedAt"); }
  catch (e) { mark(1, H, "FAIL", `archive: ${short((e as Error).message)}`); }
  if (session === null) { for (const r of [2, 3, 4, 5, 6, 9]) mark(r, H, "FAIL", "the probe's session never opened (no session file)"); return; }

  // row 2
  const servers: any[] = tools?.servers ?? [];
  const withTools = servers.find((s) => (s.tools ?? []).includes("mission_log"));
  const homeLed = ledgerText(ledgers.home), bLed = ledgerText(ledgers.b);
  // Replay the same CLI inputs in an independent ledger. Give the check its
  // own file so that the reference cannot supply the probe's evidence.
  const reference = join(base, "reference", host);
  const logged = missionWith(reference, "log", MISSION, "-", "probe note " + nonce);
  const opened = missionWith(reference, "open", MISSION, "s-" + nonce, "probe check " + nonce, "--check",
    check.replace(checkFile, checkFile + ".control"));
  const matches = (call: any, ref: typeof logged) => call?.isError === false &&
    ref.status === 0 && call.text === ref.stdout + ref.stderr;
  if (tools === null) mark(2, H, "FAIL", "the tools turn wrote nothing");
  else if (!withTools) mark(2, H, "FAIL", `no mission_* tool on the probe's MCP servers [${servers.map((s) => `${s.name}: ${s.error ? short(s.error, 80) : (s.tools ?? []).length + " tools"}`).join(", ") || "none"}]${pluginWhy(H)}`);
  else if (!matches(withTools.calls.mission_log, logged)) mark(2, H, "FAIL", "log reply differs from the home command");
  else if (homeLed.includes(`probe note ${nonce}`) && !bLed.includes(nonce)) mark(2, H, "pass", "log bytes match home");
  else if (bLed.includes(`probe note ${nonce}`)) mark(2, H, "FAIL", `the tool exists (server "${withTools.name}"), but its write landed in B's own ledger, not home's`);
  else mark(2, H, "FAIL", `the tool exists, its write is in no ledger: ${short(JSON.stringify(withTools.calls?.mission_log ?? {}))}`);

  // row 3
  if (shim === null) mark(3, H, "FAIL", "the shim turn wrote nothing");
  else if (!shim.which) mark(3, H, "FAIL", `mission is not on the probe's PATH (exit ${shim.code})${plugin[H] === "running" ? "; the plugin sets no PATH" : pluginWhy(H)}`);
  else if (shim.stdout === ref.stdout && shim.stderr === ref.stderr && shim.code === 0 && ref.status === 0) mark(3, H, "pass", "road bytes match home");
  else mark(3, H, "FAIL", `output differs from home's: ${short(shim.stdout + shim.stderr, 100)}`);

  // row 4: where the check ran, and whose ledger holds its result
  const ran = existsSync(checkFile) ? readFileSync(checkFile, "utf8").split("\n") : null;
  const opened4 = (led: string) => led.split("\n").some((l) => l.includes(`"s-${nonce}"`) && l.includes('"open"'));
  if (!withTools) mark(4, H, "FAIL", `no mission_open tool to open a stream with a check${pluginWhy(H)}`);
  else if (ran === null) mark(4, H, "FAIL", `the check did not run: ${short(JSON.stringify(withTools.calls?.mission_open ?? {}))}`);
  else {
    const where = ran[0] === homes[host] ? `PASEO_HOME of ${H}` : ran[0] === "" ? "no PASEO_HOME" : `PASEO_HOME ${ran[0]}`;
    const inWs = ran[1] === ws || ran[1] === realpathSync(ws);
    if (!matches(withTools.calls.mission_open, opened)) mark(4, H, "FAIL", "open reply differs from the home command");
    else if (ran[0] === homes[host] && inWs && opened4(homeLed) && !opened4(bLed)) mark(4, H, "pass", "open bytes match home");
    else mark(4, H, "FAIL", `the check ran with ${where}${inWs ? " in the lead's folder" : ` in ${ran[1]}`}; its result is ${opened4(homeLed) ? "in home's ledger" : opened4(bLed) ? "in B's own ledger, not home's" : "in no ledger"}`);
  }

  // row 5
  const rulesTool = withTools?.calls?.mission_rules;
  if (session.systemPrompt?.rules === true || session.meta?.rules === true) mark(5, H, "pass");
  else mark(5, H, "FAIL", `the probe sees no rules: session/new has no system prompt (${session.systemPrompt === null ? "none" : "one without the rules"}; _meta ${session.meta === null ? "none" : "without the rules"}; other params: ${(session.otherParams ?? []).join(",") || "none"}); Paseo gives an ACP provider no appendSystemPrompt (supportsAppendSystemPrompt false)${rulesTool && !rulesTool.isError && !rulesTool.error ? "; only the mission_rules tool gives them" : ""}${pluginWhy(H)}`);

  // row 6
  const mcpNames: string[] = (session.mcpServers ?? []).map((s: any) => s.name);
  const granted = servers.find((s) => s.name === GRANTED);
  if (mcpNames.includes(GRANTED) && (granted?.tools ?? []).includes(PING)) mark(6, H, "pass");
  else if (mcpNames.includes(GRANTED)) mark(6, H, "FAIL", `granted "${GRANTED}" is in the probe's mcpServers, but its tools/list did not give ${PING}: ${short(granted?.error ?? JSON.stringify(granted?.tools ?? []))}`);
  else mark(6, H, "FAIL", `granted "${GRANTED}" is not in the probe's mcpServers [${mcpNames.join(", ") || "none"}]${plugin[H] === "running" ? "; agent.open.before sets no mcpServers" : pluginWhy(H)}`);

  // row 9
  if (commit === null || commit.code !== 0) mark(9, H, "FAIL", `the probe could not commit: ${short(JSON.stringify(commit))}`);
  else {
    const at = git(base, "--git-dir", origin, "rev-parse", "--verify", "-q", `refs/heads/${BRANCH}`).stdout.trim();
    if (at === commit.head) mark(9, H, "pass");
    else mark(9, H, "FAIL", `the commit is only in the workspace: origin has ${at === "" ? `no ${BRANCH}` : `${BRANCH} at another commit`} (no push after the turn)${pluginWhy(H)}`);
  }
}

let probed = false;
// a run stopped by a signal stops its scratch daemons (each with its controller) too; a SIGKILL is the run wrapper's
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.on(sig, () => {
  keep(`${sig}: stopping the scratch daemons`);
  for (const n of names) keep(`daemon ${n} stop -> ${daemon(n, "stop").status}`);
  process.exit(code);
});
run: try {
  for (const n of names) {
    const t = Date.now(), r = daemon(n, "start");
    keep(`daemon ${n} start -> ${r.status} in ${Date.now() - t}ms: ${(r.stdout + r.stderr).trim()}`);
    if (r.status !== 0) throw new Error(`daemon ${n} did not start: ${(r.stdout + r.stderr).trim().split("\n")[0]}`);
  }
  // the cleanup proof: a run that fails once its daemons run must leave none
  if (env.OPS_BREAK_AFTER_START === "1") throw new Error("OPS_BREAK_AFTER_START: this run fails on purpose");
  const H = await openOf(homes.home); opened.push(H);
  const B = await openOf(homes.b); opened.push(B);
  const C = await openOf(homes.c); opened.push(C);
  const sid = { b: (await B.api.hosts.list()).self.serverId as string, c: (await C.api.hosts.list()).self.serverId as string };
  // home adds B and C by socket; from here on home reaches them only through its own links
  const regs: Record<string, string> = {};
  for (const [n, o] of [["b", B], ["c", C]] as const) {
    const added = await H.api.hosts.add({ connection: o.listen, label: n });
    regs[n] = added.registrationId;
    cleanup.push([`remove host ${n}`, () => H.api.hosts.remove(added.registrationId)]);
    let row = added;
    for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await H.api.hosts.list()).hosts.find((h: any) => h.registrationId === added.registrationId) ?? row; }
    if (row.status !== "online") throw new Error(`home's link to ${n} is ${row.status}`);
  }
  // B and C are reached only through home from here
  await B.c.close().catch(() => {}); await C.c.close().catch(() => {});

  // the Mission plugin: on home with home's own client, on B through home's route (the paseo CLI on B if the route refuses)
  // Paseo's error names the module it refused; the cause keeps its path inside this worktree only
  const cause = (e: unknown): string => short((e as Error).message.replace(/^Request failed: /, "").replace(/^Build failed with 1 error:\s*error: /, "").replace(/ requestType=\S+ code=\S+$/, "").split(ROOT + "/").join(""), 140);
  const built = stagePlugin();
  if (built !== "") plugin.home = plugin.B = built;
  else try { const p = await installMission(H.c); plugin.home = p.status === "running" ? "running" : `status ${p.status}`; }
  catch (e) { plugin.home = `its install failed: ${cause(e)}`; keep(`plugin on home: ${(e as Error).message}`); }
  let r: Awaited<ReturnType<typeof routedClient>> | null = null;
  try { r = await routedClient(H.c, sid.b); }
  catch (e) { plugin.B = `home's route to B failed: ${cause(e)}`; }
  if (r !== null && built !== "") await r.close();
  else if (r !== null) {
    try { const p = await installMission(r.c); plugin.B = p.status === "running" ? "running" : `status ${p.status}`; }
    catch (e) {
      const m = (e as Error).message;
      keep(`plugin on B through home's route: ${m}`);
      // B answered (its handler refused): the CLI on B would get the same answer; only a route that refuses the call falls back
      if (/requestType=plugin\./.test(m)) plugin.B = `its install (through home's route) failed: ${cause(e)}`;
      else {
        const cli = spawnSync("paseo", ["plugin", "install", PLUGIN, "--home", homes.b, "--json"], { encoding: "utf8", timeout: 120_000, env: { PATH: env.PATH ?? "", HOME: fakeHome } });
        note("paseo plugin install on B", cli.stdout + cli.stderr);
        plugin.B = cli.status === 0 ? "running" : `the route refused the install (${cause(e)}); the paseo CLI on B: exit ${cli.status}`;
      }
    } finally { await r.close(); }
  }
  for (const h of ["home", "B"]) print(`info plugin on ${h}: ${plugin[h]}`);
  if (installOnly) throw new Error("install only");

  // Run the browser proof last, so its edits and plugin cannot affect the
  // other rows. Both sides start on the mission page in a fresh browser.
  const views = async () => {
    try {
      if (plugin.home !== "running" || plugin.B !== "running") throw new Error("Mission must run on both daemons");
      const { stageGenui } = await import("./ops-views.ts");
      const dir = stageGenui(base);
      const route = await routedClient(H.c, sid.b);
      cleanup.push(["close the view route", route.close]);
      for (const client of [H.c, route.c]) {
        const installed = await client.installDirectoryPlugin(dir);
        if (installed.status !== "running") throw new Error("GenUI: " + installed.status);
      }
      await lead("home", H.api, undefined, undefined, true);
      const linked = await H.api.hosts.client(sid.b);
      cleanup.push(["close the view client", () => linked.dispose()]);
      await lead("b", linked, route.c, sid.b, true);
    } catch (error) {
      mark(8, "all", "FAIL", short((error as Error).message));
    }
  };
  if (viewsOnly) {
    await views();
    const results = rows[8]?.parts ?? [];
    for (const part of results) print(`8 ${part.host} ${part.v} ${part.why}`);
    probed = results.length === 2 && results.every(part => part.v === "pass");
    if (!probed) throw new Error("row 8 did not pass on both hosts");
    break run;
  }
  if (toolsOnly || isolationOnly) {
    const route = await routedClient(H.c, sid.b);
    cleanup.unshift(["close terminal route", route.close]);
    if (await route.c.invokePluginRpc("mission", "mission.tools", {}) !== 1) throw new Error("missing tools capability");
    const remote = await H.api.hosts.client(sid.b);
    cleanup.unshift(["close the route to B", () => remote.dispose()]);
    if (isolationOnly) await lead("home", H.api, H.c);
    cutLink = breakWith === "restart-home" ? async (removed) => {
      const before = readJson(join(ledgers.home, ".lead-mcp.json"))?.pid;
      if (!before) throw new Error("home's controller is not running");
      process.kill(before, "SIGKILL");
      removed();
      for (let i = 0; i < 40 && alivePid(before); i++) await Bun.sleep(250);
      const r = daemon("home", "start");
      keep("home restart: " + (r.stdout + r.stderr).trim());
      let now: number | undefined;
      for (let i = 0; i < 80 && (!(now = readJson(join(ledgers.home, ".lead-mcp.json"))?.pid) || now === before || !alivePid(now)); i++) await Bun.sleep(250);
      if (!now || now === before) throw new Error("home's controller did not start again");
      print(`restart: home's controller pid ${before} killed; pid ${now} started`);
    } : breakWith === "restart-b" ? async (removed) => {
      const reload = route.c.reloadPlugin("mission");
      try { removed(); } catch (e) { await reload.catch(() => {}); throw e; }
      await reload;
      removed(); // the reload must land while the check runs, not after it
      for (let i = 0; i < 120; i++) { try { if (await route.c.invokePluginRpc("mission", "mission.tools", {}) === 1) break; } catch { /* reloading */ } await Bun.sleep(250); }
      print("restart: B's plugin reloaded");
    } : async (removed) => {
      await H.api.hosts.remove(regs.b);
      removed();
      await Bun.sleep(3000);
      const added = await H.api.hosts.add({ connection: B.listen, label: "b" });
      cleanup.push(["remove host b again", () => H.api.hosts.remove(added.registrationId)]);
      let row = added;
      for (let i = 0; i < 60 && row.status !== "online"; i++) { await Bun.sleep(500); row = (await H.api.hosts.list()).hosts.find((h: any) => h.registrationId === added.registrationId) ?? row; }
      if (row.status !== "online") throw new Error("home's link to b is " + row.status + " after the cut");
    };
    await lead("b", remote, route.c, sid.b);
    if (rows[1]?.parts.length) throw new Error(rows[1].parts[0].why);
    probed = true;
    break run;
  }
  if (peersOnly) {
    const { hostReadiness, verifyPeers } = await import("../server/host-ready.ts");
    const c = await routedClient(H.c, sid.c);
    try {
      const p = await installMission(c.c);
      if (p.status !== "running" || await c.c.invokePluginRpc("mission", "mission.tools", {}) !== 1)
        throw new Error("standalone plugin not running");
      const sub = c.c.observePluginRpc("mission", "mission.link", { agent: "probe-" + crypto.randomUUID() },
        { signal: AbortSignal.timeout(10000) });
      try { await sub.ready; } finally { await sub.release(); }
      print("standalone control passed mission.tools and mission.link");
    } finally { await c.close(); }
    const rows = await hostReadiness(H.c, routedClient, 10000);
    print(rows.join("\n"));
    // Give the launch planner the scratch clone without configuring a broker
    // in the controller. Subscribe for a fresh ID without invoking a provider.
    const { managedHostLead } = await import("../server/host-start.ts");
    const configFile = join(base, "managed.json");
    writeFileSync(configFile, JSON.stringify({ hosts: { b: { projects: { ops: wsOf("b") } } } }));
    // The controller publishes its own directory after hosts.add returns.
    const { readLeadState } = await import("../server/lead-state.ts");
    const listed = () => {
      const peers = readLeadState(ledgers.home)?.paseo ?? [];
      return [sid.b, sid.c].every(id => peers.some(peer => peer.serverId === id && peer.online));
    };
    for (let i = 0; i < 180 && !listed(); i++) await Bun.sleep(500);
    if (!listed()) throw new Error("controller did not list both scratch hosts online");
    const plan = await managedHostLead({ ledgerDir: ledgers.home, configFile, mission: MISSION, project: "ops", host: "b", taken: [] },
      id => verifyPeers(H.c, id, routedClient, 10000));
    try {
      plan.setCheckout?.({ dir: plan.repo, branch: BRANCH });
      await plan.install?.(plan.repo);
      if (!plan.linked || plan.serverId !== sid.b) throw new Error("managed pair did not subscribe");
      print("home controller subscribed on managed B without a broker");
    } finally { await plan.revoke(); }
    const rejection = await verifyPeers(H.c, sid.c, routedClient, 10000).then(() => "", e => e.message);
    if (!rejection.startsWith("host: no matching Mission launch")) throw new Error("unexpected standalone verdict: " + rejection);
    print("managed pair accepted, standalone refused");
    // No clone is configured for C. Even a regressed preflight cannot create
    // a workspace or start a provider. The rejection must precede clone lookup.
    // The readiness gate now runs first. Prove that its human override
    // still cannot launch on a standalone daemon, even in this empty project.
    const start = (...flags: string[]) => spawnSync(BIN, ["new", "ops/refused", "scratch", "--host", "c", ...flags], {
      cwd: wsOf("home"), encoding: "utf8", timeout: 30000, env: { ...childEnv("home"), MISSION_MANAGED_PEERS: "1", MISSION_HUMAN: "1" },
    });
    const missing = start();
    if (!missing.status || !(missing.stdout + missing.stderr).includes("The config names no clone of ops on host c")) {
      throw new Error("standalone fixture did not stop at the missing clone");
    }
    const cli = start("--anyway");
    note("managed new", cli.stdout + cli.stderr);
    if (!cli.status || !(cli.stdout + cli.stderr).includes(rejection)) throw new Error("managed new did not reject standalone C");
    print("compiled mission new refused C before clone lookup");
    probed = true;
    break run;
  }
  if (readyOnly) {
    const { hostReadiness } = await import("../server/host-ready.ts");
    const check = async (expected: string) => {
      const rows = await hostReadiness(H.c, routedClient, 10000);
      print(rows.join("\n"));
      if (!["home: link ready (mission)", "b: " + expected, "c: not ready: Mission plugin missing"].every(row => rows.includes(row))) {
        throw new Error("unexpected host readiness");
      }
    };
    await check("link ready (mission)");
    const route = await routedClient(H.c, sid.b);
    try { await route.c.disablePlugin("mission"); } finally { await route.close(); }
    await check("not ready: mission disabled");
    const tab = await H.c.invokePluginRpc("mission", "mission.view", {});
    const doctor = spawnSync(BIN, ["doctor"], { cwd: wsOf("home"), encoding: "utf8", timeout: 30000, env: childEnv("home") });
    note("doctor", doctor.stdout + doctor.stderr);
    note("tab hosts", tab.hosts);
    for (const line of ["home: link ready (mission)", "b: not ready: mission disabled", "c: not ready: Mission plugin missing"]) {
      if (!tab.hosts?.includes(line)) throw new Error("tab missing " + line);
      if (!doctor.stdout?.includes(line)) throw new Error("doctor missing " + line);
    }
    print("doctor and tab agree");
    probed = true;
    break run;
  }
  if (linkOnly) {
    const route = await routedClient(H.c, sid.b);
    cleanup.unshift(["close lead route", route.close]);
    const remote = await H.api.hosts.client(sid.b);
    cleanup.unshift(["close the route to B", () => remote.dispose()]);
    await lead("b", remote, route.c);
    if (rows[1]?.parts.length) throw new Error(rows[1].parts[0].why);
    probed = true;
    break run;
  }
  if (research) {
    if (plugin.home !== "running" || plugin.B !== "running") throw new Error("probe install failed");
    const route = await routedClient(H.c, sid.b);
    cleanup.unshift(["close probe route", route.close]);
    const sub = route.c.observePluginRpc("mission", "probe.events", {});
    cleanup.unshift(["release probe", () => sub.release()]);
    const challenge = new Promise<string>((resolve, reject) => {
      sub.subscribe({
        snapshot() {},
        update(m: any) {
          if (m.type === "plugin.rpc.event") resolve(m.payload.event);
          if (m.type === "plugin.rpc.closed") reject(new Error(m.payload.error || "probe closed"));
        },
        error: reject,
      });
    });
    const [, value] = await Promise.race([
      Promise.all([sub.ready, challenge]),
      Bun.sleep(15000).then(() => { throw new Error("no push from B"); }),
    ]);
    if (!await route.c.invokePluginRpc("mission", "probe.reply", { challenge: value, port: mcpServer.port })) {
      throw new Error("wrong challenge or missing registerProvider");
    }
    print("probe push, reply and registerProvider present: pass");
    const remote = await H.api.hosts.client(sid.b);
    cleanup.unshift(["close the route to B", () => remote.dispose()]);
    await lead("b", remote);
    if (rows[1]?.parts.length) throw new Error(rows[1].parts[0].why);
    probed = true;
    break run;
  }

  // home's own lead, then B's lead through home's route
  await lead("home", H.api, H.c);
  const remote = await H.api.hosts.client(sid.b);
  cleanup.unshift(["close the route to B", () => remote.dispose()]);
  const route = await routedClient(H.c, sid.b);
  cleanup.unshift(["close the lead route", route.close]);
  await lead("b", remote, route.c, sid.b);

  mark(7, "all", "skip", "needs two provider accounts and a usage limit; the probe has no account");
  await views();

  // row 10: C goes down; how long until home's hosts.list() says C is not online
  const t0 = Date.now(), stopped = daemon("c", "stop");
  keep(`daemon c stop -> ${stopped.status}: ${(stopped.stdout + stopped.stderr).trim()}`);
  let status = "online";
  while (Date.now() - t0 < 150_000) {
    status = (await H.api.hosts.list()).hosts.find((h: any) => h.registrationId === regs.c)?.status ?? "gone";
    if (status !== "online") break;
    await Bun.sleep(500);
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (status === "online") mark(10, "C", "FAIL", `still online after ${secs} s`);
  else mark(10, "C", Number(secs) <= 120 ? "pass" : "FAIL", `C is ${status} after ${secs} s`);
} catch (e) {
  broke = (e as Error).message;
  keep(`broke: ${(e as Error).stack ?? e}`);
} finally {
  for (const [what, f] of cleanup) await f().catch((e: Error) => {
    keep(`cleanup ${what}: ${e.message}`);
    if (viewsOnly || peersOnly || isolationOnly) { probed = false; broke ||= `cleanup ${what}: ${e.message}`; }
  });
  for (const o of opened) await o.c.close().catch(() => {});
  await mcpServer.stop(true);
  for (const n of names) {
    let r = daemon(n, "stop");
    if (r.status !== 0) { keep(`daemon ${n} stop -> ${r.status}, again`); r = daemon(n, "stop"); }
    keep(`daemon ${n} stop -> ${r.status}`);
    const pid = readJson(join(homes[n], "paseo.pid"))?.pid, lead = readJson(join(ledgers[n], ".lead-mcp.json"))?.pid;
    const alive = typeof pid === "number" && spawnSync("kill", ["-0", String(pid)]).status === 0;
    // the controller beside the daemon: a run killed on 12-20 left all three for 2 days
    const leadAlive = typeof lead === "number" && spawnSync("kill", ["-0", String(lead)]).status === 0;
    if (r.status !== 0 || alive || leadAlive) leftRunning.push(`${n} (stop exit ${r.status}${alive ? `, pid ${pid} alive` : ""}${leadAlive ? `, controller ${lead} alive` : ""})`);
  }
  rmSync(join(base, "seed"), { recursive: true, force: true });
}

// Inspect the scratch home before discarding it. The full matrix reports
// unexpected files even though only the evidence directory survives.
const left = existsSync(fakeHome) ? readdirSync(fakeHome) : ["(missing home)"];
const cleanHome = left.length === 0 || ((isolationOnly || withViews) && cleanScratchHome(fakeHome, scratchLeads, MISSION));
if (withViews) print("Codex discovery state present on: " + (names.filter(n => readdirSync(codexHome(n)).length).join(", ") || "none"));
if (scratch && !leftRunning.length) rmSync(scratch, { recursive: true, force: true });
if (viewsOnly || isolationOnly) print(cleanHome ? "scratch HOME clean" : "FAIL scratch HOME entries: " + left.join(", "));

if (research || linkOnly || readyOnly || toolsOnly || viewsOnly || peersOnly || isolationOnly) {
  if (!probed) print("FAIL " + short(broke, 240));
  if (leftRunning.length) print("FAIL cleanup " + leftRunning.join(", "));
  print(`evidence: ${evidence}`);
  process.exit(probed && !leftRunning.length && (!(viewsOnly || isolationOnly) || cleanHome) ? 0 : 1);
}

if (installOnly) {
  if (broke !== "install only") print(`the run broke: ${short(broke, 200)}`);
  if (leftRunning.length > 0) print(`FAIL a scratch daemon may still run: ${leftRunning.join(", ")}`);
  print(`evidence: ${evidence}`);
  process.exit(broke === "install only" && leftRunning.length === 0 && plugin.home === "running" && plugin.B === "running" ? 0 : 1);
}

// ---- the rows ----
let allPass = true, allRan = broke === "";
for (let n = 1; n <= 10; n++) {
  const r = rows[n];
  if (!r || r.parts.length === 0) { allPass = false; allRan = false; print(`${n} ${ROW_NAMES[n]}: FAIL not measured${broke ? ` (the run broke: ${short(broke, 120)})` : ""}`); continue; }
  const v = r.parts.some((p) => p.v === "FAIL") ? "FAIL" : r.parts.every((p) => p.v === "skip") ? "skip" : "pass";
  if (v !== "pass") allPass = false;
  if (r.parts.some((p) => p.v !== "pass" && p.why === "")) allRan = false;
  const detail = r.parts.length === 1 && r.parts[0].host === "all" ? r.parts[0].why
    : r.parts.map((p) => `${p.host}: ${p.v === "FAIL" ? "" : p.v + (p.why ? " " : "")}${p.why}`).join(" | ");
  print(`${n} ${r.name}: ${v}${detail ? " " + (v === "pass" && r.parts.every((p) => p.why === "") ? `(${r.parts.map((p) => p.host).join(", ")})` : detail) : ""}`);
}
if (leftRunning.length > 0) { allRan = false; print(`FAIL a scratch daemon may still run: ${leftRunning.join(", ")}`); }
if (!cleanHome) { allRan = false; print(`FAIL the run wrote to its home folder: ${left.join(", ")}`); }
if (broke) print(`the run broke: ${short(broke, 200)}`);
print(`evidence: ${evidence}`);
process.exit(allRan && (allowFail || allPass) ? 0 : 1);
