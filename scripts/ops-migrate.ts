// mode "migrate" of scripts/ops-matrix.ts: a real-daemon scratch proof of mission migrate <project/slug> --host c
// (src/mission/lead-cmds.ts cmdMigrate; test/tinker/migrate.test.ts proves the same flows on fakes). Three scratch daemons
// that dist/mission daemon start starts (home, b, c), each with a home, a HOME and a config of its own; home adds b and
// c as hosts, and its controller keeps a broker on each. The lead harness is native Claude Code (it takes a system
// prompt), on b and c, against an offline Messages endpoint here (loopback only, a scratch key, no login). Each mission
// command is home's dist/mission, as the human runs it (MISSION_HUMAN=1). One line per row: pass, or FAIL <cause>.
//   1 start on b: mission start <key> --host b; the lead ends its first turn; its branch m-<slug> holds the handoff.
//   2 schedule on b: Paseo's scheduleCreate, target b's lead, every 24 h (it does not fire in the run).
//   3 refusal: a workTools gh check fails the preflight ("missing (exit 1)") for a login with no token (ghost: the
//     [ -n "$t" ] guard) and for a wrong account; b is unchanged; the "logins" share note names the human's click; the
//     made-up login in home's and b's HOME is not on c (checked again after rows 4 and 5).
//   4 rollback: c's start fails after the cutover (the mission command cannot be put on c: a file is in its folder's place);
//     "migrate failed; lead on host b resumed"; b's lead has its same token (its mission road call works), is not
//     parked, and its schedule is active again. The mixed-case right account passes its preflight row here.
//   5 good move: c fixed; the lead on c ends its first good turn; b's lead is archived; only c's lead has a token; the
//     schedule is paused on b and made again on c for c's lead; c's worktree is at the sha b pushed.
// --managed: b and c are managed peers (scripts/ops-matrix.ts peers): the Mission plugin of this worktree runs on home, b
//   and c, home's commands run with MISSION_MANAGED_PEERS=1, and the leads use the plugin link (rows 1 and 5 check it). Row
//   4 makes c fail the start's peer check instead (a managed lead gets no mission command on c).
//   6 send lock: in row 5's real cutover (b's token held) mission send says nothing was sent, and b's schedule is
//     paused; so does a send while a process holds the mission lock.
// recover (b-move.recover): rows 1 and 2 as above; then b is lost (its daemon stops):
//   3 home's controller sees b offline within 2 min; a start on c at once is refused ("host b was seen <n> s ago").
//   4 2 min after b was last seen: mission start --host c goes on from origin's branch (the commit b never pushed is
//     lost); c's lead ends its first good turn and reads the road; b's token goes, b's lead stays parked.
//   5 the board says "host lost: b -> c" and that the old lead stays parked; retire while b is down ends nothing.
//   6 b is back: retire archives only the old lead there (its schedule paused or completed); c's lead goes on.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

import { portOn } from "../server/daemon-port.ts";
import { readLeadState } from "../server/lead-mcp.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { verifyPeers } from "../server/host-ready.ts";
import { routedClient } from "../server/tunnel-client.ts";
import { claudeParent } from "./ops-claude.ts";
import { requireLoopback } from "./ops-codex-turn.ts";

type Name = "home" | "b" | "c";
const NAMES: Name[] = ["home", "b", "c"];
const PROJECT = "ops", SLUG = "moving", KEY = PROJECT + "/" + SLUG, BRANCH = "m-" + SLUG;
// mission/app's check of a gh login (logins ignore case); an empty token must not fall back to the active login
const GH_CHECK = 't=$(gh auth token --user "$TOOL_ACCOUNT") && [ -n "$t" ] && [ "$(GH_TOKEN=$t gh api user --jq .login | tr A-Z a-z)" = "$(printf %s "$TOOL_ACCOUNT" | tr A-Z a-z)" ]';
// a made-up gh on c: its logins and tokens are lines "<login> <token>" in one scratch file (made up, no real login)
const ghStub = (logins: string) => "#!/bin/sh\n" +
  'case "$1 $2" in\n' +
  '"auth token") u=$(printf %s "$4" | tr A-Z a-z); awk -v u="$u" \'tolower($1)==u { print $2; f=1 } END { exit f ? 0 : 1 }\' ' + "'" + logins + "' ;;\n" +
  '"api user") [ -n "$GH_TOKEN" ] || { echo ghost; exit 0; }; awk -v t="$GH_TOKEN" \'NF==2 && $2==t { print $1; f=1 } END { exit f ? 0 : 1 }\' ' + "'" + logins + "' ;;\n" +
  "*) exit 2 ;;\nesac\n";
const ROAD_ASK = "MIGRATE-ROAD-CHECK";
// the mission road tool as Claude names it: mcp__mission__road from the broker's MCP server, or a mission_road tool that
// Paseo gives a linked lead (a managed peer) through its own MCP server
const ROAD_TOOL = /^mcp__(mission__road|[A-Za-z0-9_-]+__mission_road)$/;

export interface MigrateWorld { bin: string; server: string; cache: string; realHome: string; which: (cmd: string) => string; root: string; managed: boolean; recover?: boolean }

/** The run of mode migrate; gives the exit code (0: every row passed and every process stopped). */
export async function migrateMode(o: MigrateWorld): Promise<number> {
  requireLoopback();
  const claudeBin = o.which("claude");
  if (!claudeBin) { console.log("FAIL: migrate needs the native Claude Code CLI on PATH"); return 1; }
  const claudeExe = realpathSync(claudeBin);
  const env = process.env;
  // Claude reads instructions above a git root: the scratch is in a folder with none above it (as isolation --claude-turn)
  const base = mkdtempSync(join(claudeParent(), "mission-migrate-"));
  if (env.MATRIX_RUN) appendFileSync(join(env.MATRIX_RUN, "scratch"), base + "\n");
  const say = (s: string): string => s.split(base).join("<smoke>").split(o.cache).join("<smoke>").split(o.realHome).join("<home>");
  const print = (s: string): void => { console.log(say(s)); };
  const short = (s: string, n = 220): string => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
  const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
  const digest = (s: string) => createHash("sha256").update(s).digest("hex");

  const homes: Record<Name, string> = { home: join(base, "home"), b: join(base, "b"), c: join(base, "c") };
  const hh = (n: Name) => join(base, "hh", n); // the HOME of each host: its mission command and token files go there
  const xdg = (n: Name) => join(base, "xdg", n);
  const cfgOf = (n: Name) => join(xdg(n), "mission", "config.json");
  const ledgers: Record<Name, string> = { home: join(base, "ledgers"), b: join(base, "ledgers-b"), c: join(base, "ledgers-c") };
  const clone = (n: Name) => join(base, "clone", n);
  const claudeHome = (n: "b" | "c") => join(base, "claude", n);
  const origin = join(base, "origin.git"), stub = join(base, "stub");
  // a host has Paseo and git only: no folder that holds a mission command of this machine is on its PATH
  const hostPath = (env.PATH ?? "").split(delimiter).filter((d) => d !== "" && !existsSync(join(d, "mission"))).join(delimiter);
  const childEnv = (n: Name): Record<string, string> => ({
    ...(env.MATRIX_RUN ? { MATRIX_RUN: env.MATRIX_RUN } : {}),
    PATH: n === "c" ? stub + delimiter + hostPath : hostPath, HOME: hh(n), XDG_CONFIG_HOME: xdg(n), MISSION_CONFIG: cfgOf(n),
    MISSION_DAEMON_HOME: homes[n], MISSION_DAEMON_SERVER: o.server, MISSION_DAEMON_UNIT: "",
  });
  const daemon = (n: Name, word: string) => spawnSync(o.bin, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: childEnv(n) });
  const gitEnv = { PATH: env.PATH ?? "", HOME: hh("home"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@invalid", GIT_COMMITTER_NAME: "probe", GIT_COMMITTER_EMAIL: "probe@invalid" };
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8", env: gitEnv });
  /** the mission command as the human runs it at home: home's config, home's daemon, no agent id. Not spawnSync: the
   *  offline model in this process must answer while the command waits on a lead's turn */
  const children = new Set<{ kill(): void }>();
  const mission = async (a: string[], extra: Record<string, string> = {}, ms = 120_000) => {
    const p = Bun.spawn([o.bin, ...a], { cwd: clone("home"), env: { ...childEnv("home"), MISSION_HUMAN: "1", ...(o.managed ? { MISSION_MANAGED_PEERS: "1" } : {}), ...extra }, stdout: "pipe", stderr: "pipe" });
    children.add(p);
    const timer = setTimeout(() => p.kill(), ms);
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    clearTimeout(timer);
    children.delete(p);
    print("--- mission " + a.join(" ") + " -> exit " + code + "\n" + (stdout + stderr).trim());
    return { code, stdout, stderr };
  };

  // ---- the offline Messages endpoint: /<host>/v1/messages. It never logs a request body or a header ----
  const seen: Record<string, number> = { b: 0, c: 0 };
  const road: Record<string, { error: boolean; text: string } | string> = {};
  let roadCalls = 0, odd = 0;
  const asks: string[] = [], oddPaths: string[] = [];
  const events = (model: string, block: any, delta: any, stop: string) => {
    const message = { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", model, content: [], usage: { input_tokens: 8, output_tokens: 0 }, stop_reason: null, stop_sequence: null };
    const list = [
      { type: "message_start", message }, { type: "content_block_start", index: 0, content_block: block },
      { type: "content_block_delta", index: 0, delta }, { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" },
    ];
    return new Response(list.map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const textReply = (body: any, text: string) => body.stream === false
    ? Response.json({ id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 8, output_tokens: 5 } })
    : events(body.model, { type: "text", text: "" }, { type: "text_delta", text }, "end_turn");
  const texts = (c: any): string[] => typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => String(x.text ?? "")) : [];
  const model = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const m = /^\/(b|c)\/v1\/messages(\/count_tokens)?$/.exec(new URL(req.url).pathname);
      if (req.method !== "POST" || !m) { odd++; oddPaths.push(req.method + " " + new URL(req.url).pathname); return new Response(null, { status: 404 }); }
      const body: any = await req.json().catch(() => null);
      if (!body) { odd++; return new Response(null, { status: 400 }); }
      if (m[2]) return Response.json({ input_tokens: 10 });
      const host = m[1] ?? "";
      const tools: string[] = (body.tools ?? []).map((t: any) => String(t?.name ?? ""));
      const last = (body.messages ?? []).filter((x: any) => x?.role === "user").at(-1);
      const blocks: any[] = Array.isArray(last?.content) ? last.content : [];
      const result = blocks.find((b) => b?.type === "tool_result" && String(b.tool_use_id ?? "").startsWith("toolu_road_"));
      if (result) {
        const text = typeof result.content === "string" ? result.content : (result.content ?? []).map((x: any) => x?.text ?? "").join("\n");
        road[host] = { error: result.is_error === true, text };
        return textReply(body, "road read");
      }
      if (tools.length > 0) seen[host] = (seen[host] ?? 0) + 1;
      asks.push(host + ":" + (body.stream === false ? "plain" : "stream") + ":tools=" + tools.length + (tools.some((t) => ROAD_TOOL.test(t)) ? "+mission" : "") + ":msgs=" + (body.messages?.length ?? 0));
      if (tools.length > 0 && texts(last?.content).some((t) => t.includes(ROAD_ASK)) && road[host] === undefined) {
        const name = tools.find((t) => ROAD_TOOL.test(t));
        if (!name) { road[host] = "no mission road tool; tools: " + tools.filter((t) => t.startsWith("mcp__")).join(", "); return textReply(body, "no road tool"); }
        const id = "toolu_road_" + host + "_" + ++roadCalls;
        return events(body.model, { type: "tool_use", id, name, input: {} }, { type: "input_json_delta", partial_json: JSON.stringify({ mission: KEY }) }, "tool_use");
      }
      return textReply(body, "ok, " + host + " lead here");
    },
  });
  // Claude Code with a scratch key and the offline endpoint only; exec keeps the provider's own arguments
  const claudeProvider = (n: "b" | "c") => ({
    command: ["/bin/sh", "-c", "export ANTHROPIC_BASE_URL=http://127.0.0.1:" + model.port + "/" + n +
      " ANTHROPIC_API_KEY=scratch CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 ENABLE_TOOL_SEARCH=false; exec \"$0\" \"$@\"", claudeExe],
    env: { HOME: claudeHome(n), CLAUDE_CONFIG_DIR: join(claudeHome(n), ".claude") },
  });

  // ---- the scratch world ----
  const freePort = (): number => { const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); const p = s.port; s.stop(true); return p; };
  const ports = { b: freePort(), c: 0 };
  do ports.c = freePort(); while (ports.c === ports.b);
  for (const n of NAMES) for (const d of [homes[n], hh(n), ledgers[n], clone(n), xdg(n)]) mkdirSync(d, { recursive: true, mode: 0o700 });
  for (const n of ["b", "c"] as const) mkdirSync(join(claudeHome(n), ".claude"), { recursive: true, mode: 0o700 });
  mkdirSync(stub, { recursive: true });
  const logins = join(stub, "logins");
  writeFileSync(logins, "octo-user tok-octo\nghost\n");
  writeFileSync(join(stub, "gh"), ghStub(logins), { mode: 0o755 });
  // a made-up login in the HOMEs of home and b: a move must never bring it to c (the human's click does, not Mission)
  const LOGIN_MARK = "fake-login-" + crypto.randomUUID();
  for (const n of ["home", "b"] as const) {
    mkdirSync(join(hh(n), ".claude"), { recursive: true, mode: 0o700 });
    writeFileSync(join(hh(n), ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: LOGIN_MARK, refreshToken: LOGIN_MARK } }) + "\n", { mode: 0o600 });
  }
  // the origin: main with the handoff and a project rule that lets the lead call the mission tools
  const seed = join(base, "seed");
  mkdirSync(join(seed, "docs", "handoff"), { recursive: true });
  mkdirSync(join(seed, ".claude"), { recursive: true });
  git(base, "init", "-q", "--bare", origin);
  git(seed, "init", "-q");
  writeFileSync(join(seed, "README"), "migrate probe\n");
  writeFileSync(join(seed, "docs", "handoff", SLUG + ".md"), "# Handoff: " + SLUG + "\n\nA scratch mission that moves from host b to host c.\n");
  writeFileSync(join(seed, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["mcp__mission"] } }, null, 2) + "\n");
  git(seed, "add", "."); git(seed, "commit", "-q", "-m", "seed"); git(seed, "push", "-q", origin, "HEAD:main");
  for (const n of NAMES) if (git(base, "clone", "-q", origin, clone(n)).status !== 0) {
    print("FAIL: cannot clone the scratch origin");
    await model.stop(true);
    rmSync(base, { recursive: true, force: true });
    return 1;
  }
  const homeCfg = (account: string) => ({
    projects: { [PROJECT]: clone("home") }, ledgerDir: ledgers.home, daemon: "own", lead: "claude/sonnet",
    // Claude's auto mode asks the model for a safety check, which the offline endpoint cannot give: the default mode, with
    // the checkout's rule that allows the mission tools
    mode: "default",
    hosts: { b: { port: ports.b, projects: { [PROJECT]: clone("b") } }, c: { port: ports.c, projects: { [PROJECT]: clone("c") } } },
    workTools: { [PROJECT]: [{ name: "gh", account, check: GH_CHECK }] },
    logins: { claude: { use: "share", hosts: ["c"] } },
  });
  const writeHomeCfg = (account: string) => writeFileSync(cfgOf("home"), JSON.stringify(homeCfg(account), null, 2));
  for (const n of NAMES) {
    mkdirSync(join(xdg(n), "mission"), { recursive: true });
    if (n === "home") writeHomeCfg("wrong-user");
    else writeFileSync(cfgOf(n), JSON.stringify({ projects: {}, ledgerDir: ledgers[n], daemon: "own" }, null, 2));
    writeFileSync(join(homes[n], ".mission-daemon"), "This folder is the Paseo home of mission daemon.\n");
    writeFileSync(join(homes[n], "config.json"), JSON.stringify({
      version: 1,
      daemon: { listen: "unix://" + join(homes[n], "paseo.sock"), relay: { enabled: false } },
      features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } },
      agents: { skills: { selection: { mode: "custom", skills: [] } }, providers: n === "home" ? {} : { claude: claudeProvider(n) } },
      pluginsEnabled: true,
    }, null, 2), { mode: 0o600 });
  }

  const rows: { n: number; name: string; v: string }[] = [];
  const row = (n: number, name: string, fail: string) => { rows.push({ n, name, v: fail ? "FAIL " + short(fail, 400) : "pass" }); print(n + " " + name + ": " + (fail ? "FAIL " + short(fail, 400) : "pass")); };
  const opened: { close(): Promise<unknown> }[] = [];
  let broke = "";
  const leftRunning: string[] = [];
  const stopAll = () => {
    for (const n of NAMES) {
      let r = daemon(n, "stop");
      if (r.status !== 0) r = daemon(n, "stop");
      const pid = readJson(join(homes[n], "paseo.pid"))?.pid, lead = readJson(join(ledgers[n], ".lead-mcp.json"))?.pid;
      const alive = (p: unknown) => typeof p === "number" && spawnSync("kill", ["-0", String(p)]).status === 0;
      if (r.status !== 0 || alive(pid) || alive(lead)) leftRunning.push(n + " (stop exit " + r.status + ")");
    }
  };
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.on(sig, () => {
    print(sig + ": stopping the mission commands and the scratch daemons");
    for (const p of children) p.kill();
    stopAll();
    process.exit(code);
  });

  const openOf = async (home: string) => {
    const { createHostClient } = await import("@getpaseo/client/node");
    const { createPaseoApi } = await import("@getpaseo/client");
    const pid = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8"));
    const c: any = createHostClient(pid.ownerEndpoint || pid.listen, { clientId: "mission-ops-migrate", clientType: "cli", connectTimeoutMs: 10_000, reconnect: { enabled: false } });
    await c.connect();
    return { c, api: createPaseoApi(c) as any, listen: pid.listen as string };
  };
  // the lead's turn has ended (as cmdMigrate's firstTurn): idle, changed after its last prompt came, no error
  const turnOf = async (port: any, id: string, after: string, ms: number): Promise<{ ok: boolean; why: string; at: string }> => {
    let x: any;
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(1000)) {
      x = (await port.agents("all").catch(() => [])).find((a: any) => a.id === id);
      if (!x) return { ok: false, why: "its host does not list it", at: "" };
      // Claude asks before it runs a mission tool (the checkout's allow rule does not reach the SDK session): the human's click
      for (const ask of x.asks ?? []) if (ROAD_TOOL.test(ask.name)) {
        await port.raw((c: any) => c.respondToPermissionAndWait(id, ask.id, { behavior: "allow" })).catch((e: Error) => print("info the answer to " + ask.name + " failed: " + e.message));
        print("info allowed " + ask.name + " for " + id.slice(0, 7) + ", as the human clicks it");
      }
      const pending = x.status === "running" || x.status === "initializing" || x.busy === true;
      const fresh = x.lastUserMessageAt && (after === "" || Date.parse(x.lastUserMessageAt) > Date.parse(after));
      if (!pending && fresh && x.updatedAt && Date.parse(x.updatedAt) > Date.parse(x.lastUserMessageAt)) {
        return x.status === "idle" && !x.lastError ? { ok: true, why: "", at: x.lastUserMessageAt } : { ok: false, why: "status " + x.status + (x.lastError ? ": " + x.lastError : ""), at: x.lastUserMessageAt };
      }
    }
    return { ok: false, why: "no turn end in " + ms / 1000 + " s (status " + (x?.status ?? "?") + ")", at: "" };
  };
  const tokens = () => {
    const s = tokenStore(leadTokensFile(ledgers.home)), live: any[] = [];
    s.has((l: any) => { if (l.mission === KEY) live.push(l); return false; });
    return { live, parked: s.parked((l: any) => l.mission === KEY), held: s.held((l: any) => l.mission === KEY) };
  };
  // a lead's token, by the key the file keeps it under (the hash of the token; the file never has the token itself)
  const recordOf = (id: string): string => {
    const leads = readJson(leadTokensFile(ledgers.home))?.leads ?? {};
    const key = Object.keys(leads).find((k) => leads[k]?.agentId === id && leads[k]?.mission === KEY) ?? "";
    return key === "" || tokens().live.every((l) => l.agentId !== id) ? "" : digest(key);
  };
  const ledgerText = () => { try { return readFileSync(join(ledgers.home, PROJECT, SLUG + ".jsonl"), "utf8"); } catch { return ""; } };
  const planOf = async (port: any, match: (p: any) => boolean) => (await port.plans()).filter(match);

  run: try {
    for (const n of NAMES) {
      const r = daemon(n, "start");
      if (r.status !== 0) throw new Error("daemon " + n + " did not start: " + (r.stdout + r.stderr).trim().split("\n")[0]);
    }
    const H = await openOf(homes.home); opened.push(H.c);
    const sid: Record<string, string> = {};
    for (const n of ["b", "c"] as const) {
      const X = await openOf(homes[n]);
      sid[n] = (await X.api.hosts.list()).self.serverId;
      const added = await H.api.hosts.add({ connection: X.listen, label: n });
      let st = added;
      for (let i = 0; i < 60 && st.status !== "online"; i++) { await Bun.sleep(500); st = (await H.api.hosts.list()).hosts.find((h: any) => h.registrationId === added.registrationId) ?? st; }
      await X.c.close().catch(() => {});
      if (st.status !== "online") throw new Error("home's link to " + n + " is " + st.status);
    }
    if (o.managed) {
      // managed peers: the Mission plugin of this worktree on home, b and c, as a host gets it from git; home's mission
      // commands verify each peer (MISSION_MANAGED_PEERS=1) and a lead there uses the plugin link, not a broker
      const why = stagePlugin(o.root, join(base, "plugin"), print, short);
      if (why) throw new Error("the Mission plugin: " + why);
      const install = async (c: any, n: string) => {
        const p = await c.installDirectoryPlugin(join(base, "plugin")).catch(async (e: Error) => {
          // a busy daemon can finish the install after the client gave up: it is a fresh scratch daemon, so look again
          if (!String(e).includes("No response to plugin.directory.install.request")) throw e;
          for (let i = 0; i < 60; i++) { const row = (await c.listPlugins()).find((x: any) => x.id === "mission"); if (row?.status === "running") return row; await Bun.sleep(1000); }
          throw e;
        });
        if (p.status !== "running") throw new Error("the Mission plugin on " + n + " is " + p.status);
      };
      await install(H.c, "home");
      for (const n of ["b", "c"] as const) { const r = await routedClient(H.c, sid[n]); try { await install(r.c, n); } finally { await r.close().catch(() => {}); } }
      for (const n of ["b", "c"] as const) print("info managed peer " + n + ": " + await verifyPeers(H.c, sid[n]).then((id) => "verified (" + id + ")", (e: Error) => "refused: " + e.message));
      // home's controller lists Paseo's hosts and holds plugin links (its look runs each minute)
      let st: any = null;
      for (let i = 0; i < 360 && !(Array.isArray(st?.linked) && ["b", "c"].every((n) => (st?.paseo ?? []).some((h: any) => h.serverId === sid[n]))); i++) { await Bun.sleep(500); st = readLeadState(ledgers.home); }
      if (!Array.isArray(st?.linked)) throw new Error("home's controller holds no plugin links");
      print("info home's controller lists b and c and holds plugin links");
    } else {
      // home's controller keeps a broker on b and c (its look runs each minute)
      let up: any = null;
      for (let i = 0; i < 360 && !(up?.hosts?.b && up?.hosts?.c); i++) { await Bun.sleep(500); up = readLeadState(ledgers.home); }
      if (!up?.hosts?.b || !up?.hosts?.c) throw new Error("home's controller has no broker on b and c: " + JSON.stringify(up?.hosts ?? null));
      print("info home's controller holds brokers on b and c");
    }
    const linkedNow = (id: string): boolean => (readLeadState(ledgers.home)?.linked ?? []).includes(id);
    // each call on b or c through a route of its own: a route held for minutes can close under a command's own routes
    // (and home's client too: one held for minutes was closed once, code 1006)
    const via = async <T>(n: "b" | "c", f: (c: any) => Promise<T>): Promise<T> => {
      const h = await openOf(homes.home);
      try {
        const r = await routedClient(h.c, sid[n]);
        try { return await f(r.c); } finally { await r.close().catch(() => {}); }
      } finally { await h.c.close().catch(() => {}); }
    };
    const portOf = (n: "b" | "c") => ({
      agents: (v: "ls" | "all") => via(n, (c) => portOn(c).agents(v)),
      plans: () => via(n, (c) => portOn(c).plans!()),
      send: (id: string, text: string) => via(n, (c) => portOn(c).send(id, text, { from: "", steer: false } as any)),
      raw: <T>(f: (c: any) => Promise<T>) => via(n, f),
    });
    const B = portOf("b"), C = portOf("c");
    // the tail of a lead's timeline, one short word for each item (for a turn that did not end well)
    const timeline = async (n: "b" | "c", id: string): Promise<string> => {
      const page: any = await via(n, (c) => c.fetchAgentTimeline(id, { direction: "tail", limit: 16, projection: "projected" })).catch((e: Error) => ({ error: e.message }));
      return (page?.entries ?? []).map(({ item }: any) => item.type + ":" + short(String(item.text ?? item.name ?? item.toolName ?? item.status ?? ""), 80) + (item.error ? " ERR " + short(String(item.error), 160) : "")).join(" | ") || short(JSON.stringify(page), 200);
    };
    const roadText = "move the lead " + crypto.randomUUID().slice(0, 8);
    if ((await mission(["leg", KEY, "move", "now", roadText])).code !== 0) throw new Error("cannot seed home's road");

    // ---- 1 ----
    const started = await mission(["start", KEY, "--host", "b"], {}, 300_000);
    const bLead = started.stdout.trim().split("\n").pop() ?? "";
    let fail1 = started.code !== 0 ? "mission start exit " + started.code + ": " + short(started.stderr) : "";
    let bDir = "";
    if (!fail1) {
      const t = await turnOf(B, bLead, "", 180_000);
      const a = (await B.agents("all")).find((x: any) => x.id === bLead);
      bDir = a?.cwd ?? "";
      const br = git(bDir, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
      if (!t.ok) fail1 = "b's lead did not end its first turn: " + t.why;
      else if (!seen.b) fail1 = "the offline model got no request from b";
      else if (br !== BRANCH) fail1 = "b's lead works on " + br + ", not " + BRANCH;
      else if (git(bDir, "cat-file", "-e", "HEAD:docs/handoff/" + SLUG + ".md").status !== 0) fail1 = BRANCH + " has no docs/handoff/" + SLUG + ".md";
      else if (tokens().live.length !== 1 || tokens().live[0].serverId !== sid.b) fail1 = "home's tokens do not hold one lead on b";
      else if (o.managed && !linkedNow(bLead)) fail1 = "b's lead is not linked to home's controller (managed peer)";
      else if (o.managed && !(started.stdout + started.stderr).includes("Made worktree")) fail1 = "no worktree made on b";
    }
    row(1, "lead started on b and ended its first turn", fail1);
    if (fail1) break run;
    // the lead's work on b: one commit on its branch (a migrate pushes it)
    writeFileSync(join(bDir, "work.txt"), "work on b\n");
    git(bDir, "add", "work.txt"); git(bDir, "commit", "-q", "-m", "work on b");
    const bSha = git(bDir, "rev-parse", "HEAD").stdout.trim();
    if (git(bDir, "status", "--porcelain").stdout.trim() !== "") print("info b's worktree has changes: " + short(git(bDir, "status", "--porcelain").stdout));

    // ---- 2 ----
    const NAME = "m: " + SLUG + " · nightly";
    const made: any = await B.raw((c) => c.scheduleCreate({ prompt: "nightly check", name: NAME, cadence: { type: "every", everyMs: 86_400_000 }, target: { type: "agent", agentId: bLead } }));
    const bPlan = made?.schedule?.id ? String(made.schedule.id) : "";
    const active = async () => (await planOf(B, (p) => p.id === bPlan))[0]?.status ?? "gone";
    row(2, "schedule on b targets b's lead", !bPlan ? "scheduleCreate: " + short(String(made?.error ?? JSON.stringify(made))) : (await active()) !== "active" ? "its status is " + (await active()) : "");

    // ---- 3 ----
    // the lead must be idle for a migrate: wait for it, and say what keeps it busy when it does not get there
    // and a lead that flips between idle and busy: each state it showed in the last seconds, with the raw fields
    const idleNow = async (port: ReturnType<typeof portOf>, id: string, ms: number): Promise<string> => {
      let a: any, calm = 0;
      const states = new Map<string, number>();
      for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(1000)) {
        const r: any = await port.raw((c) => c.fetchAgents({ filter: { includeBackground: true } })).catch(() => null);
        const x = (r?.entries ?? []).map((e: any) => e.agent ?? e).find((e: any) => e.id === id);
        a = (await port.agents("all")).find((y: any) => y.id === id);
        const k = JSON.stringify({ status: x?.status, busy: a?.busy, activeTurn: x?.activeTurn ? "set" : null, nextTurnPending: x?.nextTurnPending, permissions: x?.pendingPermissions?.length ?? 0, waitingOn: x?.waitingOn, backgroundWork: x?.backgroundWork });
        states.set(k, (states.get(k) ?? 0) + 1);
        // idle for 5 looks in a row
        calm = a && a.status === "idle" && !a.busy ? calm + 1 : 0;
        if (calm >= 5) { if (states.size > 1) print("info b's lead showed: " + [...states].map(([s, n]) => n + "x " + s).join(" | ")); return ""; }
      }
      if (states.size > 0) return "not idle for 5 s; it showed: " + [...states].map(([s, n]) => n + "x " + s).join(" | ");
      const r: any = await port.raw((c) => c.fetchAgents({ filter: { includeBackground: true } })).catch(() => null);
      const x = (r?.entries ?? []).map((e: any) => e.agent ?? e).find((e: any) => e.id === id);
      return "not idle: " + short(JSON.stringify({ status: a?.status, activeTurn: x?.activeTurn ?? null, nextTurnPending: x?.nextTurnPending, pendingPermissions: x?.pendingPermissions, waitingOn: x?.waitingOn, backgroundWork: x?.backgroundWork }), 600);
    };
    const notIdle = await idleNow(B, bLead, 60_000);
    if (notIdle) print("info b's lead is " + notIdle);
    const before = { rec: recordOf(bLead), ledger: ledgerText() };
    const unchanged = async (): Promise<string> => {
      if (before.rec === "") return "home's tokens file had no token record of b's lead before the migrate";
      const t = tokens(), a = (await B.agents("all")).find((x: any) => x.id === bLead);
      if (recordOf(bLead) !== before.rec || t.live.length !== 1) return "b's lead token changed: " + t.live.map((l) => l.agentId.slice(0, 7) + "@" + l.name).join(", ");
      if (t.parked.length > 0 || t.held.length > 0) return "a token is parked or held: " + JSON.stringify({ parked: t.parked.length, held: t.held.length });
      if (!a) return "b no longer lists its lead";
      if ((await active()) !== "active") return "the schedule on b is " + (await active());
      return "";
    };
    // a login on c: a file named as one, or any file with the made-up login of home and b in it, in c's HOME or c's Claude home
    const credentials = (): string[] => {
      const out: string[] = [];
      const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, e.name);
          if (e.isDirectory()) walk(p);
          else if (e.isFile() && (/credential|oauth|auth\.json/i.test(e.name) || (Bun.file(p).size < 8_000_000 && readFileSync(p, "utf8").includes(LOGIN_MARK)))) out.push(p);
        }
      };
      for (const d of [hh("c"), claudeHome("c")]) if (existsSync(d)) walk(d);
      return out;
    };
    const noLogin = (): string => { const on = credentials(); return on.length > 0 ? "a login file is on c: " + on.join(", ") : ""; };
    if (o.recover) {
      // ---- recover 3: b is lost ----
      // the right gh account on c (a recover runs the same preflight rows as a migrate)
      writeHomeCfg("OcTo-User");
      git(bDir, "push", "-q", origin, "HEAD:refs/heads/" + BRANCH);
      const pushed = git(base, "--git-dir", origin, "rev-parse", "refs/heads/" + BRANCH).stdout.trim();
      writeFileSync(join(bDir, "lost.txt"), "never pushed\n");
      git(bDir, "add", "lost.txt"); git(bDir, "commit", "-q", "-m", "never pushed");
      const t0 = Date.now(), stopB = daemon("b", "stop");
      let downIn = -1;
      for (let i = 0; i < 300 && downIn < 0; i++) {
        const r = (readLeadState(ledgers.home)?.paseo ?? []).find((h) => h.serverId === sid.b);
        if (!r || !r.online) downIn = Math.round((Date.now() - t0) / 1000); else await Bun.sleep(1000);
      }
      let fail3 = stopB.status !== 0 ? "daemon b stop exit " + stopB.status : downIn < 0 ? "home's controller never saw b offline" : downIn > 120 ? "home's controller saw b offline after " + downIn + " s" : "";
      if (!fail3) print("info home's controller saw b offline after " + downIn + " s");
      if (!fail3) {
        const early = await mission(["start", KEY, "--host", "c"], { MISSION_MIGRATE_WAIT_S: "0" }, 300_000);
        const all = early.stdout + early.stderr;
        if (early.code === 0 || !/host b was seen \d+ s ago; if it is down, start again in \d+ s/.test(all)) fail3 = "a start at once was not refused: exit " + early.code + ": " + short(all, 300);
      }
      if (!fail3 && (tokens().live.length !== 1 || tokens().live[0].agentId !== bLead || tokens().parked.length > 0)) fail3 = "b's token changed";
      row(3, "b lost: home sees it offline within 2 min; a start at once is refused", fail3);
      if (fail3) break run;
      // ---- recover 4 ----
      for (let i = 0; i < 400; i++) {
        const at = readLeadState(ledgers.home)?.seen?.[sid.b] ?? 0;
        if (at > 0 && Date.now() - at > 125_000) break;
        await Bun.sleep(1000);
      }
      const rec = await mission(["start", KEY, "--host", "c"], { MISSION_MIGRATE_WAIT_S: "180" }, 400_000);
      const all4 = rec.stdout + rec.stderr, t4 = tokens(), cLead = t4.live[0]?.agentId ?? "";
      let fail4 = rec.code !== 0 ? "start exit " + rec.code + ": " + short(all4, 400) : "";
      if (!fail4 && !all4.includes("checkpoint: " + BRANCH + " at " + pushed + " from origin")) fail4 = "no checkpoint from origin at the pushed sha: " + short(all4, 300);
      if (!fail4 && (t4.live.length !== 1 || t4.live[0].serverId !== sid.c)) fail4 = "the tokens do not hold c's lead only";
      if (!fail4 && (t4.held.length > 0 || t4.parked.length !== 1 || t4.parked[0].agentId !== bLead)) fail4 = "b's lead is not parked with no token: " + JSON.stringify({ held: t4.held.length, parked: t4.parked.map((x: any) => x.agentId.slice(0, 7)) });
      if (!fail4 && o.managed && !linkedNow(cLead)) fail4 = "c's lead is not linked to home's controller (managed peer)";
      const led4 = ledgerText();
      if (!fail4) for (const want of ["host lost: host b -> host c; lead " + bLead + " parked, its token held", "host lost: lead " + bLead + " on host b stays parked after the first good turn of " + cLead.slice(0, 7)]) if (!led4.includes(want)) { fail4 = "home's ledger has no line: " + want; break; }
      if (!fail4) {
        const c = (await C.agents("all")).find((x: any) => x.id === cLead);
        const cHead = c ? git(c.cwd, "rev-parse", "HEAD").stdout.trim() : "";
        if (!c || cHead !== pushed) fail4 = "c's worktree is at " + cHead.slice(0, 12) + ", origin's branch at " + pushed.slice(0, 12);
        else if (existsSync(join(c.cwd, "lost.txt"))) fail4 = "the commit b never pushed is on c";
      }
      if (!fail4) {
        const c0 = (await C.agents("all")).find((x: any) => x.id === cLead);
        const asked = await C.send(cLead, ROAD_ASK + " " + crypto.randomUUID().slice(0, 8)).then(() => "", (e: Error) => e.message);
        const t = asked ? { ok: false, why: asked } : await turnOf(C, cLead, c0?.lastUserMessageAt ?? "", 180_000);
        const r = road.c;
        if (!t.ok) fail4 = "c's lead did not end the road turn: " + t.why;
        else if (r === undefined || typeof r === "string" || r.error || !r.text.includes(roadText)) fail4 = "c's road call: " + (r === undefined ? "none" : typeof r === "string" ? r : short(r.text));
      }
      if (!fail4) fail4 = noLogin();
      if (fail4 && cLead) print("info c's lead timeline: " + await timeline("c", cLead));
      row(4, "recover to c from origin; b's lead parked, its token gone", fail4);
      if (fail4) break run;
      // ---- recover 5 ----
      const board = await mission(["board", PROJECT]);
      let fail5 = !(board.stdout + board.stderr).includes("  " + KEY + " · host lost: b -> c · ") ? "the board has no host lost line: " + short(board.stdout, 400)
        : !(board.stdout + board.stderr).includes("the old lead stays parked until b answers: mission retire " + KEY) ? "the board does not say the old lead stays parked" : "";
      if (!fail5) {
        const early = await mission(["retire", KEY]);
        if (early.code === 0 || !(early.stdout + early.stderr).includes("host b does not answer yet: the old lead " + bLead.slice(0, 7) + " stays parked")) fail5 = "retire while b is down: exit " + early.code + ": " + short(early.stdout + early.stderr, 300);
        else if (tokens().live[0]?.agentId !== cLead || tokens().parked.length !== 1) fail5 = "retire while b is down changed the tokens";
      }
      row(5, "board says host lost; retire while b is down ends nothing", fail5);
      // ---- recover 6 ----
      const startB = daemon("b", "start");
      let fail6 = startB.status !== 0 ? "daemon b start exit " + startB.status : "";
      if (!fail6) {
        let st = "";
        for (let i = 0; i < 120 && st !== "online"; i++) { await Bun.sleep(1000); const H2 = await openOf(homes.home).catch(() => null); if (H2) { st = ((await H2.api.hosts.list()).hosts.find((h: any) => h.serverId === sid.b))?.status ?? ""; await H2.c.close().catch(() => {}); } }
        if (st !== "online") fail6 = "home's link to b is " + (st || "gone") + " after b started again";
      }
      if (!fail6) {
        const clean = await mission(["retire", KEY]);
        const all6 = clean.stdout + clean.stderr;
        if (clean.code !== 0 || !all6.includes("host b answers again: the old lead " + bLead.slice(0, 7) + " is archived there")) fail6 = "retire: exit " + clean.code + ": " + short(all6, 400);
        else if ((await B.agents("all")).some((x: any) => x.id === bLead)) fail6 = "b still lists its old lead";
        else if (tokens().live.length !== 1 || tokens().live[0].agentId !== cLead || tokens().parked.length > 0) fail6 = "the tokens are not c's lead only";
        else if (!ledgerText().includes("host lost: host b answers again; lead " + bLead + " archived there")) fail6 = "home's ledger has no line of the cleanup";
        else {
          const s6 = await active();
          if (s6 !== "paused" && s6 !== "completed") fail6 = "b's schedule is " + s6;
          else print("info b's schedule is " + s6 + "; retire said: " + short(all6.split("\n").find((l) => l.startsWith("host b answers again")) ?? "", 300));
        }
      }
      row(6, "b back: retire ends only the old lead; c's lead goes on", fail6);
      break run;
    }
    // "ghost" is a login with no token: real gh then falls back to the active login, so only the [ -n "$t" ] guard says missing
    writeHomeCfg("ghost");
    const ghost = await mission(["migrate", KEY, "--host", "c"], { MISSION_MIGRATE_WAIT_S: "0" }, 300_000);
    let fail3 = ghost.code !== 1 ? "migrate (ghost) exit " + ghost.code
      : !(ghost.stdout + ghost.stderr).includes("preflight FAIL tool gh, account ghost on host c: there: missing (exit 1)") ? "the empty token of ghost was not refused: " + short(ghost.stdout + ghost.stderr, 300) : "";
    if (!fail3) fail3 = await unchanged();
    writeHomeCfg("wrong-user");
    const refused = await mission(["migrate", KEY, "--host", "c"], { MISSION_MIGRATE_WAIT_S: "0" }, 300_000);
    const all3 = refused.stdout + refused.stderr;
    if (!fail3 && refused.code !== 1) fail3 = "migrate exit " + refused.code;
    if (!fail3 && !all3.includes("preflight FAIL tool gh, account wrong-user on host c: there: missing (exit 1)")) fail3 = "no gh row missing (exit 1): " + short(all3, 300);
    if (!fail3 && !all3.includes("carry over needs the human's click for claude on c")) fail3 = "no logins note for claude on c";
    if (!fail3 && !all3.includes("the preflight failed; the lead on host b is unchanged and goes on")) fail3 = "no preflight-failed line";
    if (!fail3) fail3 = await unchanged();
    if (!fail3 && ledgerText() !== before.ledger) fail3 = "home's ledger changed";
    if (!fail3) fail3 = noLogin();
    row(3, "refusal at the preflight leaves b as it was", fail3);

    // ---- 4 ----
    writeHomeCfg("OcTo-User");
    // c's start breaks after the cutover: a file stands where the folder of the mission command on c goes, so the start
    // cannot put the command there (a read-only folder does not stop it: the run's user namespace keeps its capabilities)
    // --managed: a managed lead gets no mission command there. Instead c stops being a managed peer in the move: a
    // post-checkout hook of c's clone (the checkpoint's checkout on c runs it, after the preflight and before the cutover)
    // turns on personal skills in c's daemon config, so the start's peer check refuses c ("Mission requires personal
    // skill sync off"). A Claude on c that exits at once is no start failure: Paseo makes the agent, its first turn fails
    const cBin = join(hh("c"), ".local", "share", "mission", "bin");
    const cCfg = join(homes.c, "config.json"), cCfg0 = readFileSync(cCfg, "utf8"), hook = join(clone("c"), ".git", "hooks", "post-checkout");
    if (o.managed) {
      const off = JSON.parse(cCfg0);
      off.agents.skills.selection.skills = ["scratch-personal-skill"];
      writeFileSync(join(base, "c-config-skills-on.json"), JSON.stringify(off, null, 2));
      writeFileSync(hook, "#!/bin/sh\n[ -e '" + join(base, "c-break") + "' ] || exit 0\nrm -f '" + join(base, "c-break") + "'\ncp '" + join(base, "c-config-skills-on.json") + "' '" + cCfg + "'\n", { mode: 0o755 });
      writeFileSync(join(base, "c-break"), "once\n");
    } else {
      mkdirSync(join(cBin, ".."), { recursive: true });
      writeFileSync(cBin, "not a folder\n");
    }
    const notIdle4 = await idleNow(B, bLead, 60_000);
    if (notIdle4) print("info b's lead is " + notIdle4);
    const back = await mission(["migrate", KEY, "--host", "c"], { MISSION_MIGRATE_WAIT_S: "0" }, 300_000);
    const all4 = back.stdout + back.stderr;
    let fail4 = back.code !== 1 ? "migrate exit " + back.code : "";
    if (!fail4 && !all4.includes("preflight pass tool gh, account OcTo-User on host c: there")) fail4 = "the mixed-case account did not pass: " + short(all4, 300);
    if (!fail4 && !all4.includes("cutover:")) fail4 = "no cutover: " + short(all4, 300);
    if (!fail4 && !ledgerText().includes("migrate failed; lead on host b resumed")) fail4 = "home's ledger has no rollback line";
    if (!fail4) fail4 = await unchanged();
    if (!fail4) fail4 = noLogin();
    if (!fail4) {
      const a = (await B.agents("all")).find((x: any) => x.id === bLead);
      const asked = await B.send(bLead, ROAD_ASK + " " + crypto.randomUUID().slice(0, 8)).then(() => "", (e: Error) => e.message);
      const t = asked ? { ok: false, why: asked } : await turnOf(B, bLead, a?.lastUserMessageAt ?? "", 180_000);
      const r = road.b;
      print("info b's road call: " + (r === undefined ? "none" : typeof r === "string" ? r : (r.error ? "error: " : "ok: ") + short(r.text, 300)));
      if (!t.ok) {
        print("info b's lead timeline: " + await timeline("b", bLead));
        const raw: any = await B.raw((c) => c.fetchAgents({ filter: { includeBackground: true } })).catch(() => null);
        const x = (raw?.entries ?? []).map((e: any) => e.agent ?? e).find((e: any) => e.id === bLead);
        print("info b's lead asks: " + short(JSON.stringify(x?.pendingPermissions ?? null), 600));
        const log = existsSync(join(ledgers.home, ".lead-mcp.log")) ? readFileSync(join(ledgers.home, ".lead-mcp.log"), "utf8").split("\n").slice(-12).join("\n") : "(no log)";
        print("info home's controller log, last lines:\n" + log.replace(/[A-Za-z0-9_-]{40,}/g, "<long>"));
      }
      if (!t.ok) fail4 = "b's lead did not end the road turn: " + t.why;
      else if (r === undefined) fail4 = "b's lead made no mission road call";
      else if (typeof r === "string") fail4 = r;
      else if (r.error || !r.text.includes(roadText)) fail4 = "its road call failed: " + short(r.text);
    }
    row(4, "rollback resumes b's lead with its same token", fail4);
    if (fail4) break run;

    // ---- 5 ----
    if (o.managed) {
      if (readFileSync(cCfg, "utf8") === cCfg0) print("info the hook did not change c's config");
      writeFileSync(cCfg, cCfg0);
      rmSync(hook, { force: true });
      rmSync(join(base, "c-break"), { force: true });
    } else rmSync(cBin);
    const notIdle5 = await idleNow(B, bLead, 60_000);
    if (notIdle5) print("info b's lead is " + notIdle5);
    // the command runs while c's lead is watched: each state it shows while the command waits for its first turn
    let done5 = false;
    const moving = mission(["migrate", KEY, "--host", "c"], { MISSION_MIGRATE_WAIT_S: "120" }, 300_000).finally(() => { done5 = true; });
    const cStates = new Map<string, number>();
    // in the cutover (home holds b's token; the command holds the mission lock): a send must be refused, and b's schedule
    // must be paused, so neither can start a turn of the lead that moves
    let cut: { send: string; plan: string } | null = null;
    for (let tick = 0; !done5; tick++) {
      await Bun.sleep(250);
      if (cut === null && tokens().held.length > 0) {
        const [sent, plan] = await Promise.all([mission(["send", KEY, "x"], { MISSION_SEND_LOCK_S: "1" }), active()]);
        cut = { send: sent.code !== 0 && (sent.stdout + sent.stderr).includes(KEY + " is being started or moved now: nothing was sent") ? "" : "send in the cutover exit " + sent.code + ": " + short(sent.stdout + sent.stderr), plan };
        print("info in the cutover: " + (cut.send || "the send was refused, nothing sent") + "; b's schedule " + plan);
      }
      if (tick % 8 !== 0) continue;
      const raw: any = await C.raw((c) => c.fetchAgents({ filter: { includeBackground: true } })).catch(() => null);
      const x = (raw?.entries ?? []).map((e: any) => e.agent ?? e).find((e: any) => e.labels?.mission === SLUG);
      if (!x) continue;
      const k0 = JSON.stringify({ status: x.status, activeTurn: x.activeTurn ? "set" : null, next: x.nextTurnPending, asks: (x.pendingPermissions ?? []).map((p: any) => p.name), waitingOn: x.waitingOn, bg: x.backgroundWork, lastError: x.lastError });
      cStates.set(k0, (cStates.get(k0) ?? 0) + 1);
    }
    const moved = await moving;
    print("info c's lead while the command waited: " + [...cStates].map(([s, n]) => n + "x " + s).join(" | "));
    const all5 = moved.stdout + moved.stderr;
    let fail5 = moved.code !== 0 ? "migrate exit " + moved.code + ": " + short(all5, 300) : "";
    if (!fail5) fail5 = noLogin();
    const t5 = tokens();
    const cLead = t5.live[0]?.agentId ?? "";
    if (!fail5 && o.managed && !linkedNow(cLead)) fail5 = "c's lead is not linked to home's controller (managed peer)";
    if (!fail5 && (t5.live.length !== 1 || t5.live[0].serverId !== sid.c)) fail5 = "the tokens do not hold c's lead only: " + t5.live.map((l) => l.agentId.slice(0, 7) + "@" + l.name).join(", ");
    if (!fail5 && (t5.parked.length > 0 || t5.held.length > 0)) fail5 = "a token is still parked or held";
    if (!fail5 && !all5.includes("archived the lead " + bLead.slice(0, 7) + " on host b")) fail5 = "b's lead was not archived: " + short(all5, 300);
    if (!fail5 && (await B.agents("all")).some((x: any) => x.id === bLead)) fail5 = "b still lists its lead";
    const led = ledgerText();
    if (!fail5) for (const want of ["migrate: host b -> host c (planned); lead " + bLead, "migrate: schedules made again on host c: " + NAME, "migrate: lead " + bLead + " on host b archived after the first good turn of " + cLead.slice(0, 7)]) if (!led.includes(want)) { fail5 = "home's ledger has no line: " + want; break; }
    if (!fail5) {
      // the schedule made again on c targets its lead: Paseo can start a heartbeat turn of it at once; wait for it to end
      const busy = await idleNow(C, cLead, 60_000);
      if (busy) print("info c's lead is " + busy);
      const c = (await C.agents("all")).find((x: any) => x.id === cLead);
      if (!c || c.status !== "idle" || c.lastError || !seen.c) fail5 = "c's lead is not well: " + short(JSON.stringify({ status: c?.status, error: c?.lastError, requests: seen.c }));
      else {
        const cHead = git(c.cwd, "rev-parse", "HEAD").stdout.trim(), at = git(base, "--git-dir", origin, "rev-parse", "refs/heads/" + BRANCH).stdout.trim();
        if (cHead !== bSha || at !== bSha) fail5 = "c's worktree is at " + cHead.slice(0, 12) + ", origin at " + at.slice(0, 12) + ", b pushed " + bSha.slice(0, 12);
      }
    }
    if (!fail5) {
      // c's lead reads home's road through its own mission tools
      const c0 = (await C.agents("all")).find((x: any) => x.id === cLead);
      const asked = await C.send(cLead, ROAD_ASK + " " + crypto.randomUUID().slice(0, 8)).then(() => "", (e: Error) => e.message);
      const t = asked ? { ok: false, why: asked } : await turnOf(C, cLead, c0?.lastUserMessageAt ?? "", 180_000);
      const r = road.c;
      if (!t.ok) fail5 = "c's lead did not end the road turn: " + t.why;
      else if (r === undefined || typeof r === "string" || r.error || !r.text.includes(roadText)) fail5 = "c's road call: " + (r === undefined ? "none" : typeof r === "string" ? r : short(r.text));
    }
    // paused at the cutover (the command's line above); Paseo marks a schedule of an archived agent completed
    const bState = await active();
    if (!fail5 && !all5.includes("schedules: paused on host b: " + NAME)) fail5 = "the command did not pause the schedule on b";
    if (!fail5 && bState !== "paused" && bState !== "completed") fail5 = "the schedule on b is " + bState;
    if (!fail5) print("info the schedule on b is " + bState + " (Paseo completes the schedules of an archived agent)");
    if (!fail5) {
      const there = await planOf(C, (p) => p.name === NAME);
      if (there.length !== 1 || there[0].status !== "active" || there[0].target?.type !== "agent" || there[0].target.agentId !== cLead) fail5 = "c's schedules: " + short(JSON.stringify(there.map((p: any) => ({ status: p.status, target: p.target }))));
    }
    if (fail5) {
      const raw: any = await C.raw((c) => c.fetchAgents({ filter: { includeBackground: true } })).catch(() => null);
      const x = (raw?.entries ?? []).map((e: any) => e.agent ?? e).find((e: any) => e.id === cLead);
      print("info c's lead: " + short(JSON.stringify({ requests: seen.c, status: x?.status, lastError: x?.lastError, lastUserMessageAt: x?.lastUserMessageAt, updatedAt: x?.updatedAt, activeTurn: x?.activeTurn ? "set" : null, nextTurnPending: x?.nextTurnPending, asks: x?.pendingPermissions, waitingOn: x?.waitingOn, backgroundWork: x?.backgroundWork }), 900));
      if (cLead) print("info c's lead timeline: " + await timeline("c", cLead));
      print("info model requests: " + asks.join(" ") + (oddPaths.length ? "; other paths: " + oddPaths.join(", ") : ""));
    }
    row(5, "good move to c", fail5);

    // ---- 6 ----
    const lockFile = join(ledgers.home, PROJECT, "." + SLUG + ".lock");
    const holder = spawn("flock", ["-x", lockFile, "sh", "-c", "echo held; read x"], { stdio: ["pipe", "pipe", "ignore"] });
    const held = await new Promise<boolean>((done) => { const t = setTimeout(() => done(false), 10_000); holder.stdout.on("data", (b) => { if (String(b).includes("held")) { clearTimeout(t); done(true); } }); });
    let fail6 = cut === null ? "the run never saw the cutover of row 5 (no held token)" : cut.send ? cut.send : cut.plan !== "paused" ? "b's schedule in the cutover is " + cut.plan : "";
    if (!fail6 && !held) fail6 = "the lock was not taken";
    const cBefore = (await C.agents("all")).find((x: any) => x.id === cLead)?.lastUserMessageAt;
    if (!fail6) {
      const sent = await mission(["send", KEY, "x"], { MISSION_SEND_LOCK_S: "1" });
      if (sent.code === 0 || !(sent.stdout + sent.stderr).includes(KEY + " is being started or moved now: nothing was sent")) fail6 = "send exit " + sent.code + ": " + short(sent.stdout + sent.stderr);
    }
    holder.stdin.end();
    await new Promise((done) => { if (holder.exitCode !== null) done(0); else holder.on("exit", done); });
    if (!fail6 && (await C.agents("all")).find((x: any) => x.id === cLead)?.lastUserMessageAt !== cBefore) fail6 = "c's lead got a message";
    row(6, "send refused in a real cutover and while the lock is held; b's schedule paused", fail6);
  } catch (e) {
    broke = (e as Error).message;
    print("broke: " + ((e as Error).stack ?? e));
  } finally {
    for (const x of opened) await x.close().catch(() => {});
    stopAll();
    await model.stop(true);
  }
  if (odd > 0) print("info the offline model refused " + odd + " request(s) to other paths");
  const names: Record<number, string> = o.recover
    ? { 1: "lead started on b and ended its first turn", 2: "schedule on b targets b's lead", 3: "b lost: home sees it offline within 2 min; a start at once is refused", 4: "recover to c from origin; b's lead parked, its token gone", 5: "board says host lost; retire while b is down ends nothing", 6: "b back: retire ends only the old lead; c's lead goes on" }
    : { 1: "lead started on b and ended its first turn", 2: "schedule on b targets b's lead", 3: "refusal at the preflight leaves b as it was", 4: "rollback resumes b's lead with its same token", 5: "good move to c", 6: "send refused in a real cutover and while the lock is held; b's schedule paused" };
  for (let n = 1; n <= 6; n++) if (!rows.some((r) => r.n === n)) { rows.push({ n, name: names[n], v: "FAIL not measured" + (broke ? " (the run broke: " + short(broke, 160) + ")" : "") }); }
  print(o.recover ? "--- recover rows" : "--- migrate rows");
  for (const r of rows.sort((a, b) => a.n - b.n)) print(r.n + " " + r.name + ": " + r.v);
  if (leftRunning.length > 0) print("FAIL a scratch daemon may still run: " + leftRunning.join(", "));
  else rmSync(base, { recursive: true, force: true });
  return rows.every((r) => r.v === "pass") && leftRunning.length === 0 ? 0 : 1;
}

/** The plugin as a host gets it from git (as scripts/ops-matrix.ts stagePlugin): the files git tracks in dir, then each
 *  build command of paseo-plugin.json there. "" when built, else why not. */
function stagePlugin(root: string, dir: string, print: (s: string) => void, short: (s: string, n?: number) => string): string {
  const ls = spawnSync("git", ["ls-files", "-z", "--cached"], { cwd: root, encoding: "utf8" });
  if (ls.status !== 0) return "git ls-files: " + short(ls.stderr);
  for (const f of ls.stdout.split("\0")) {
    if (f === "" || !existsSync(join(root, f))) continue;
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpSync(join(root, f), join(dir, f), { verbatimSymlinks: true });
  }
  for (const cmd of JSON.parse(readFileSync(join(dir, "paseo-plugin.json"), "utf8")).build ?? []) {
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: dir, encoding: "utf8", timeout: 300_000 });
    if (r.status !== 0) return cmd[0] + " " + cmd[1] + ": exit " + r.status + ": " + short(r.stderr || r.stdout);
  }
  print("info the Mission plugin is built from this worktree's tracked files");
  return "";
}
