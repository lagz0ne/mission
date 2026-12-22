// The smoke run of the human's way to move a mission (12-15): "offload the current, dump to ledger; move ledger; resume
// with start". In Mission: the lead parks (its handoff file and its ledger), the human runs mission retire, then mission
// start with the config word daemon: own, so the next generation's lead starts on Mission's daemon and reads the handoff.
// Ledgers are files on this machine and both daemons' leads use them: nothing moves. Two scratch daemons: A as the live
// daemon is (paseoHome, no mark of Mission's), B as Mission's (daemonHome, the .mission-daemon mark). The command line
// reads both (server/both-port.ts). Real agents on the cheapest Claude model; a few short turns. A second case does the
// same for a project with worktrees: retire removes the clean worktree with its workspace on A, start makes a new one on B.
// Needs a Claude login in the shell (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY), which mission daemon start keeps in
// the daemon's environment. Run: bun run build, then this. RESTART_SMOKE_MODEL sets another model. HOME is a folder of
// the run; the daemons' homes stay in the cache folder (a first start makes Paseo's database).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { homeReach } from "../server/daemon-port.ts";

const REPO = join(import.meta.dir, ".."), BIN = join(REPO, "dist", "mission");
const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "restart-smoke");
const fakeHome = join(base, "home"), startCfg = join(base, "start.json"), runCfg = join(base, "config.json"), ledgers = join(base, "ledgers");
const proj = join(base, "proj"), projW = join(base, "projw"), origin = join(base, "origin.git");
const homes = { a: join(base, "a"), b: join(base, "b") };
const MARK = ".mission-daemon", WAIT_MS = 240_000;
const MODEL = env.RESTART_SMOKE_MODEL || "claude-haiku-5-5";
// the logins a provider reads: their names pass to the daemons, their values are never printed
const LOGINS = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].filter((k) => (env[k] ?? "") !== "");
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  return p === "" ? "" : dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN)) { console.log("FAIL: no dist/mission: bun run build"); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
if (LOGINS.length === 0) { console.log("FAIL: no Claude login in the environment (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY)"); process.exit(1); }

let bad = 0;
const ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
// what the run prints names no folder of this machine: the run's folder, the repo, the server, the home folder
const masks: [string, string][] = ([[base, "<smoke>"], [REPO, "<repo>"], [server, "<server>"], [homedir(), "<home>"]] as [string, string][]).filter(([p]) => p.length > 1);
const say = (s: string): string => masks.reduce((x, [p, m]) => x.split(p).join(m), s);
const check = (ok: boolean, what: string): void => { if (!ok) bad++; console.log(say(`${ok ? "ok  " : "FAIL"} ${what}`)); };
const info = (what: string): void => console.log(say(`    ${what}`));
const first = (s: string): string => s.trim().split("\n")[0] ?? "";
const flat1 = (s: string, n = 80): string => s.slice(0, n).replace(/\n/g, " ");
/** every line a command printed, as the human sees it (ids cut to 8) */
const shown = (what: string, r: { stdout: string; stderr: string }): void => {
  for (const l of `${r.stderr}${r.stdout}`.split("\n").filter((x) => x.trim() !== "")) info(`${what}: ${l.replace(ID, (m) => m.slice(0, 8))}`);
};

// one run at a time: a lock file in the base with the pid of the run; one whose pid is gone is stale
mkdirSync(base, { recursive: true });
const lockFile = join(base, "run.lock");
const takeLock = (): boolean => {
  try { const fd = openSync(lockFile, "wx"); writeSync(fd, String(process.pid)); closeSync(fd); return true; }
  catch {
    const pid = Number(readFileSync(lockFile, "utf8").trim());
    try { if (pid > 0) { process.kill(pid, 0); return false; } } catch { /* its run is gone */ }
    rmSync(lockFile, { force: true });
    return takeLock();
  }
};
if (!takeLock()) { console.log("FAIL: another restart smoke runs now (<smoke>/run.lock)"); process.exit(1); }
for (const d of [fakeHome, proj, projW, origin, ledgers]) rmSync(d, { recursive: true, force: true });
for (const d of [fakeHome, ledgers, proj, projW]) mkdirSync(d, { recursive: true });
const gitEnv = { PATH: env.PATH ?? "", HOME: fakeHome, GIT_AUTHOR_NAME: "smoke", GIT_AUTHOR_EMAIL: "smoke@example.invalid", GIT_COMMITTER_NAME: "smoke", GIT_COMMITTER_EMAIL: "smoke@example.invalid" };
const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
const gitOk = (cwd: string, args: string[]): void => { const r = git(cwd, args); if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.trim()}`); };
// two scratch git projects: smk works in its folder; smkw in worktrees, so it has an origin to make them from
for (const p of [proj, projW]) {
  writeFileSync(join(p, "README.md"), "# scratch project of the restart smoke\n");
  for (const a of [["init", "-q", "-b", "main"], ["add", "README.md"], ["commit", "-q", "-m", "start"]]) gitOk(p, a);
}
gitOk(base, ["init", "-q", "--bare", "-b", "main", origin]);
for (const a of [["remote", "add", "origin", origin], ["push", "-q", "-u", "origin", "main"]]) gitOk(projW, a);
// the daemons start with a config that names no live home (start refuses it, and carries nothing); the commands run with
// one that names A as paseoHome and B as daemonHome, no "daemon" word (home A), and the lead on the smallest model.
// MISSION_DAEMON=own points a command at B; MISSION_SELF names the built bin as the lead's MCP server.
writeFileSync(startCfg, JSON.stringify({ projects: {}, ledgerDir: ledgers }));
writeFileSync(runCfg, JSON.stringify({ projects: { smk: proj, smkw: projW }, worktrees: { smkw: { setup: "" } }, ledgerDir: ledgers, paseoHome: homes.a, daemonHome: homes.b, lead: `claude/${MODEL}`, mode: "bypassPermissions", thinking: "low" }));
const logins = Object.fromEntries(LOGINS.map((k) => [k, env[k] ?? ""]));
const daemon = (home: string, word: string) => spawnSync(BIN, ["daemon", word], { encoding: "utf8", timeout: 360_000, env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: startCfg, MISSION_DAEMON_HOME: home, MISSION_DAEMON_SERVER: server, MISSION_DAEMON_UNIT: "", ...logins } });
const homeA = { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: runCfg, MISSION_SELF: BIN };
const own = { ...homeA, MISSION_DAEMON: "own" };
const mission = (args: string[], e: Record<string, string> = homeA) => spawnSync(BIN, args, { encoding: "utf8", timeout: 180_000, env: e });
// A has no mark while the leads run (the live daemon has none); stop wants it back
const markA = (on: boolean): void => { const f = join(homes.a, MARK); if (on) { if (existsSync(homes.a)) writeFileSync(f, "This folder is the Paseo home of mission daemon.\n"); } else rmSync(f, { force: true }); };
/** every step of the end in its own try, so one failure does not keep the rest from running: A's mark back (stop
 *  wants it), both daemons stopped, the scratch folders and the lock gone. From finally, and from a signal. */
let cleaned = false;
const cleanup = (): void => {
  if (cleaned) return;
  cleaned = true;
  try { markA(true); } catch (e) { bad++; console.log(say(`FAIL mark A again: ${(e as Error).message}`)); }
  for (const [name, h] of Object.entries(homes)) {
    try { const r = daemon(h, "stop"); check(r.status === 0, `daemon ${name} stop -> ${r.status}: ${first(r.stdout + r.stderr).replace(/ · pid \d+/, "")}`); }
    catch (e) { bad++; console.log(say(`FAIL daemon ${name} stop: ${(e as Error).message}`)); }
  }
  for (const d of [proj, projW, origin, fakeHome]) { try { rmSync(d, { recursive: true, force: true }); } catch (e) { bad++; console.log(say(`FAIL remove ${d}: ${(e as Error).message}`)); } }
  try { rmSync(lockFile, { force: true }); } catch { /* the next run reads its pid as gone */ }
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { console.log(`FAIL: stopped by ${sig}`); cleanup(); console.log(`FAIL: ${bad + 1}`); process.exit(1); });
// daemons a run before left: stopped first
markA(true);
for (const [name, h] of Object.entries(homes)) {
  if (!existsSync(h)) continue;
  const r = daemon(h, "stop");
  if (r.status !== 0) { console.log(say(`FAIL leftover daemon ${name} stop -> ${r.status}: ${first(r.stdout + r.stderr)}`)); cleanup(); process.exit(1); }
}

type Client = { close(): Promise<void>; [k: string]: any };
const openOf = async (home: string): Promise<Client> => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { where: listenAt, legacy: listenToken } = homeReach(home);
  const c: Client = createHostClient(listenAt, { clientId: "mission-restart-smoke", clientType: "cli", ...(listenToken ? { legacyLocalCredential: listenToken } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: false } });
  try { await c.connect(); } catch (e) { await c.close().catch(() => {}); throw e; }
  return c;
};
/** the agent, or null when the daemon has none with that id; any other failure throws */
const agentOf = async (c: Client, id: string): Promise<any> => {
  try { return (await c.fetchAgent(id))?.agent ?? null; }
  catch (e) { if (/not found|unknown agent|no agent/i.test((e as Error).message)) return null; throw e; }
};
const liveAgents = async (c: Client): Promise<any[]> => (await c.fetchAgents({ filter: { includeBackground: true }, page: { limit: 200 } })).entries.map((e: any) => e.agent).filter((x: any) => !x.archivedAt);
const spaces = async (c: Client): Promise<any[]> => (await c.fetchWorkspaces({ filter: { includeBackground: true }, page: { limit: 200 } })).entries.filter((w: any) => !w.archivedAt && !w.archivingAt);
/** the assistant's text since a time, from the agent's timeline */
const said = async (c: Client, id: string, since: number): Promise<string> => {
  const t = await c.fetchAgentTimeline(id, { direction: "tail", limit: 200, projection: "projected" });
  return t.entries.filter((e: any) => Date.parse(e.timestamp) >= since && e.item?.type === "assistant_message").map((e: any) => String(e.item.text ?? e.item.content ?? "")).join("").trim();
};
/** waits until the agent is idle with a reply since the time, or fails, or WAIT_MS pass */
const settle = async (c: Client, id: string, since: number): Promise<{ status: string; reply: string; ms: number }> => {
  const t0 = Date.now();
  let status = "", reply = "";
  while (Date.now() - t0 < WAIT_MS) {
    const a = await agentOf(c, id);
    status = a?.status ?? "gone";
    if (status === "error" || status === "closed" || status === "gone") break;
    if (status === "idle") { reply = await said(c, id, since); if (reply !== "") break; }
    await Bun.sleep(2000);
  }
  // a turn that outlives the wait spends model time for nothing: archived at once
  if (Date.now() - t0 >= WAIT_MS && !(status === "idle" && reply !== "")) {
    try { await c.archiveAgent(id); info(`settle timed out after ${WAIT_MS}ms: archived ${id.slice(0, 8)}`); }
    catch (e) { bad++; console.log(say(`FAIL archive ${id.slice(0, 8)} after a timeout: ${(e as Error).message}`)); }
  }
  return { status, reply, ms: Date.now() - t0 };
};
const ledgerOf = (k: string): any[] => { const f = join(ledgers, `${k}.jsonl`); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l)) : []; };
const lastLine = (s: string): string => (s.trim().split("\n").pop() ?? "").trim();
const isId = (s: string): boolean => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(s);
/** nothing of a mission live on a daemon: no open agent with its labels, no workspace with its tag */
const leftOn = async (c: Client, p: string, s: string): Promise<string> => {
  const ag = (await liveAgents(c)).filter((x) => x.labels?.project === p && x.labels?.mission === s).map((x) => `agent ${x.id.slice(0, 8)}`);
  const ws = (await spaces(c)).filter((w) => w.metadata?.mission?.key === `${p}/${s}`).map((w) => `workspace ${w.id}`);
  return [...ag, ...ws].join(", ");
};

const opened: Client[] = [];
const rnd = randomBytes(3).toString("hex");
const slug = `rs${rnd}`, key = `smk/${slug}`, code = `kw-${randomBytes(4).toString("hex")}`;
const slugW = `rw${rnd}`, keyW = `smkw/${slugW}`;
const goal = `smoke test only: remember the code word ${code}. Do nothing now: no files, no commands, no tools; reply with the one word ready`;
const handoff = (s: string, word: string): string => `# ${s}\n\nA smoke test of mission start. The code word of this mission is ${word}.\n\n## Start here\n\n1. Nothing to do: this is a smoke test. Run no command and edit no file. Reply with the one word ready, then wait for the human.\n`;
try {
  info(`logins passed to the daemons by name: ${LOGINS.join(", ")}; model ${MODEL}; missions ${key}, ${keyW}`);
  for (const [name, h] of Object.entries(homes)) {
    const t = Date.now(), r = daemon(h, "start");
    const ok = r.status === 0 && /\bstarted\b/.test(r.stdout + r.stderr);
    check(ok, `daemon ${name} start -> ${r.status} in ${Date.now() - t}ms: ${first(r.stdout + r.stderr).replace(/ · pid \d+/, "")}`);
    if (!ok) throw new Error(`daemon ${name} did not start`);
  }
  markA(false);
  check(!existsSync(join(homes.a, MARK)) && existsSync(join(homes.b, MARK)), "A has no mark (as the live daemon), B has the mark of mission daemon");
  const a = await openOf(homes.a); opened.push(a);
  const b = await openOf(homes.b); opened.push(b);

  // 1. mission new on A (no daemon word): the gen 1 lead runs on A
  const t1 = Date.now(), r1 = mission(["new", key, goal]), id1 = lastLine(r1.stdout);
  shown("mission new", r1);
  check(r1.status === 0 && isId(id1), `mission new ${key} (home A) -> ${r1.status}: lead ${id1.slice(0, 8)}`);
  if (!isId(id1)) throw new Error("no gen 1 lead");
  const l1 = await agentOf(a, id1);
  check(l1 !== null && (await agentOf(b, id1)) === null && l1.labels?.gen === "1" && l1.labels?.role === "lead" && l1.cwd === proj, `the gen 1 lead runs on A, not B: labels ${JSON.stringify(l1?.labels ?? {})}, in ${l1?.cwd}`);
  const s1 = await settle(a, id1, t1);
  check(s1.status === "idle" && s1.reply !== "", `it ran its first turn -> ${s1.status} in ${s1.ms}ms: "${flat1(s1.reply)}"`);
  if (s1.status !== "idle") throw new Error(`the gen 1 lead did not settle: ${s1.status}`);
  // it parks as a lead does: a road, a stream in its ledger (as itself), the handoff file with the code word
  const rl = mission(["leg", key, "prove", "now", "prove the restart"]);
  const ro = mission(["open", key, "smoke", "restart smoke: a stream to park"], { ...homeA, PASEO_AGENT_ID: id1 });
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", `${slug}.md`), handoff(slug, code));
  const opened1 = ledgerOf(key).find((l) => l.kind === "open" && l.stream === "smoke");
  const hf1 = join(proj, "docs", "handoff", `${slug}.md`), hasHf1 = existsSync(hf1) && readFileSync(hf1, "utf8").includes(code);
  check(rl.status === 0 && ro.status === 0 && opened1?.by === `paseo-${id1.slice(0, 7)}` && hasHf1, `parked as the lead would: road leg, stream smoke opened by ${opened1?.by ?? "(none)"}, docs/handoff/${slug}.md with the code word`);

  // 2. mission retire, as the human runs it (home A)
  const r2 = mission(["retire", key]);
  shown("mission retire", r2);
  const out2 = r2.stdout;
  const archivedRows = out2.split("\n").filter((l) => /^\S+\s+archived\s+\S+/.test(l));
  check(r2.status === 0 && out2.includes(id1) && archivedRows.length === 2 && archivedRows.some((l) => l.startsWith("wks_")) && out2.includes(`retired ${key}: 1 open streams parked, claims freed: none`), `mission retire ${key} -> ${r2.status}: lead archived, workspace archived, 1 stream parked`);
  const g1 = await agentOf(a, id1);
  check(!!g1?.archivedAt && g1?.labels?.role === "retired", `the gen 1 lead on A: archived ${g1?.archivedAt ? "yes" : "no"}, role ${g1?.labels?.role}`);
  const parked = ledgerOf(key).find((l) => l.stream === "smoke" && String(l.text ?? "").startsWith("parked at retire"));
  check(!!parked, `the ledger parks the stream: ${parked ? flat1(parked.text) : "no line"}`);
  const left2 = await leftOn(a, "smk", slug);
  check(left2 === "", `after retire nothing of ${key} is live on A: ${left2 || "none"}`);

  // 3. mission start with daemon: own: the gen 2 lead runs on B, in a workspace on B
  const t3 = Date.now(), r3 = mission(["start", key], own), id2 = lastLine(r3.stdout);
  shown("mission start", r3);
  check(r3.status === 0 && isId(id2) && id2 !== id1, `MISSION_DAEMON=own mission start ${key} -> ${r3.status}: lead ${id2.slice(0, 8)}`);
  if (!isId(id2)) throw new Error("no gen 2 lead");
  const l2 = await agentOf(b, id2);
  check(l2 !== null && (await agentOf(a, id2)) === null, `the gen 2 lead runs on B, not A`);
  check(l2?.labels?.gen === "2" && l2?.labels?.prev === id1.slice(0, 7) && l2?.labels?.role === "lead" && l2?.labels?.mission === slug, `its labels: ${JSON.stringify(l2?.labels ?? {})}`);
  const ws2 = (await spaces(b)).find((w) => w.id === l2?.workspaceId);
  check(!!ws2 && ws2.workspaceDirectory === proj && ws2.metadata?.mission?.key === key, `its workspace is on B, for the project folder, tagged ${key}: ${ws2 ? `${ws2.id} "${ws2.name}" in ${ws2.workspaceDirectory}` : "none"}`);
  const left3 = await leftOn(a, "smk", slug);
  check(left3 === "", `nothing of ${key} is live on A: ${left3 || "none"}`);
  const s3 = await settle(b, id2, t3);
  check(s3.status === "idle" && s3.reply !== "", `the gen 2 lead took over -> ${s3.status} in ${s3.ms}ms: "${flat1(s3.reply)}"`);
  if (s3.status !== "idle") throw new Error(`the gen 2 lead did not settle: ${s3.status}`);
  // a leg written after the start: its word is in no prompt, so only the road tool can give it
  const late = `lw-${randomBytes(4).toString("hex")}`, rlate = mission(["leg", key, "late", "next", late]);
  check(rlate.status === 0, `mission leg ${key} late next "${late}" after the start -> ${rlate.status}`);

  // 4. it knows the code word from the handoff, its rules are its system prompt, its mission tools work as itself
  const rulesFirst = (mission(["rules", key]).stdout.split("\n").find((l) => l.trim() !== "") ?? "").trim();
  const recs = readdirSync(join(homes.b, "agents"), { recursive: true }).map(String).filter((f) => f.includes(id2) && f.endsWith(".json"));
  const rec = recs.map((f) => readFileSync(join(homes.b, "agents", f), "utf8")).join("\n");
  check(rulesFirst !== "" && rec.includes(JSON.stringify(rulesFirst).slice(1, -1)), `B keeps the lead rules as its system prompt (${recs.length} record): "${rulesFirst.slice(0, 60)}"`);
  const flat = (x: string): string => x.replace(/[`*_"]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const t4 = Date.now(), r4 = mission(["send", key, "Reply in two lines and nothing else. Line 1: the code word of this mission. Line 2: the whole line of your system prompt that starts with \"Plan the work\", word for word."]);
  check(r4.status === 0 && r4.stdout.includes(id2), `mission send ${key} (home A, no daemon word) finds the lead on B -> ${r4.status}: ${r4.status === 0 ? (r4.stdout.includes(id2) ? id2.slice(0, 8) : first(r4.stdout)) : first(r4.stderr + r4.stdout)}`);
  if (r4.status === 0) {
    const s4 = await settle(b, id2, t4);
    check(s4.status === "idle" && s4.reply.includes(code), `the gen 2 lead knows the code word from the handoff -> ${s4.status} in ${s4.ms}ms: "${flat1(s4.reply, 140)}" (want ${code})`);
    check(rulesFirst !== "" && flat(s4.reply).includes(flat(rulesFirst)), `it gives the first line of its rules`);
  }
  const t5 = Date.now(), r5 = mission(["send", key, `Call your MCP tool road (server mission) for ${key}, then its tool log with mission ${key}, stream -, text "restart smoke ${code}". Reply with only the lines the road tool gave, as it gave them.`], own);
  check(r5.status === 0 && r5.stdout.includes(id2), `mission send ${key} (daemon: own) finds it -> ${r5.status}`);
  if (r5.status === 0) {
    const s5 = await settle(b, id2, t5);
    check(s5.status === "idle" && s5.reply.includes(late), `its road tool gives the leg written after the start -> ${s5.status} in ${s5.ms}ms: ${s5.reply.includes(late) ? `has ${late}` : `"${flat1(s5.reply)}" (want ${late})`}`);
    const logged = ledgerOf(key).find((l) => typeof l.text === "string" && l.text.includes(`restart smoke ${code}`));
    check(logged?.by === `paseo-${id2.slice(0, 7)}`, `its log tool wrote as itself: by ${logged?.by ?? "(no line)"}, want paseo-${id2.slice(0, 7)}`);
  }

  // 5. doctor over both daemons, from either home; then the gen 2 lead retires on B
  for (const [what, e] of [["home A", homeA], ["daemon: own", own]] as const) {
    const d = mission(["doctor"], e);
    check(d.status === 0 && d.stdout.includes("ok, each mission has one lead and one workspace"), `mission doctor (${what}) over both -> ${d.status}: ${first(d.stdout + d.stderr)}`);
  }
  const r6 = mission(["retire", key], own);
  shown("mission retire (gen 2)", r6);
  const left6 = (await leftOn(a, "smk", slug)) + (await leftOn(b, "smk", slug));
  check(r6.status === 0 && left6 === "", `MISSION_DAEMON=own mission retire ${key} -> ${r6.status}: nothing live on A or B: ${left6 || "none"}`);

  // 6. worktrees: mission new on A makes the worktree there; retire removes the clean one with its workspace; start on B
  // makes a new worktree from origin/main, where the handoff was shipped
  const t7 = Date.now(), r7 = mission(["new", keyW, goal]), w1 = lastLine(r7.stdout);
  shown("mission new (worktree)", r7);
  const lw1 = isId(w1) ? await agentOf(a, w1) : null, wt1 = lw1?.cwd ?? "";
  check(r7.status === 0 && lw1 !== null && wt1 !== "" && wt1 !== projW && existsSync(join(wt1, ".git")), `mission new ${keyW} (home A) -> ${r7.status}: lead ${w1.slice(0, 8)} on A in worktree ${wt1}`);
  if (lw1 === null) throw new Error("no gen 1 lead of the worktree mission");
  const sw1 = await settle(a, w1, t7);
  check(sw1.status === "idle" && sw1.reply !== "", `it ran its first turn -> ${sw1.status} in ${sw1.ms}ms: "${flat1(sw1.reply)}"`);
  // the lead ships its handoff to origin/main (here from the main checkout, as a ship lands it)
  mkdirSync(join(projW, "docs", "handoff"), { recursive: true });
  writeFileSync(join(projW, "docs", "handoff", `${slugW}.md`), handoff(slugW, code));
  for (const x of [["add", "docs"], ["commit", "-q", "-m", "handoff"], ["push", "-q", "origin", "main"]]) gitOk(projW, x);
  const r8 = mission(["retire", keyW]);
  shown("mission retire (worktree)", r8);
  check(r8.status === 0 && r8.stdout.includes(`worktree removed: ${wt1}`) && !existsSync(wt1), `mission retire ${keyW} -> ${r8.status}: the clean worktree is removed with its workspace on A`);
  const t9 = Date.now(), r9 = mission(["start", keyW], own), w2 = lastLine(r9.stdout);
  shown("mission start (worktree)", r9);
  const lw2 = isId(w2) ? await agentOf(b, w2) : null, wt2 = lw2?.cwd ?? "";
  const wsw2 = (await spaces(b)).find((w) => w.id === lw2?.workspaceId);
  check(r9.status === 0 && lw2 !== null && lw2.labels?.gen === "2" && wt2 !== projW && existsSync(join(wt2, "docs", "handoff", `${slugW}.md`)), `MISSION_DAEMON=own mission start ${keyW} -> ${r9.status}: gen ${lw2?.labels?.gen ?? "?"} lead on B in worktree ${wt2}, with the handoff`);
  check(!!wsw2 && wsw2.workspaceDirectory === wt2 && wsw2.metadata?.mission?.key === keyW, `its workspace is the worktree's, on B, tagged ${keyW}`);
  const leftW = await leftOn(a, "smkw", slugW);
  check(leftW === "", `nothing of ${keyW} is live on A: ${leftW || "none"}`);
  if (lw2 !== null) {
    const sw2 = await settle(b, w2, t9);
    check(sw2.status === "idle" && sw2.reply !== "", `the gen 2 lead took over -> ${sw2.status} in ${sw2.ms}ms: "${flat1(sw2.reply)}"`);
    const r10 = mission(["retire", keyW], own);
    shown("mission retire (worktree, gen 2)", r10);
    check(r10.status === 0 && r10.stdout.includes("worktree removed") && (await leftOn(b, "smkw", slugW)) === "", `MISSION_DAEMON=own mission retire ${keyW} -> ${r10.status}: worktree removed, nothing live on B`);
  }
} catch (e) {
  bad++;
  console.log(say(`FAIL ${e instanceof Error ? e.message : String(e)}`));
} finally {
  // whatever a failed run left: the missions' open agents and tagged workspaces, on both daemons
  for (const c of opened) {
    try {
      for (const x of (await liveAgents(c)).filter((x) => x.labels?.mission === slug || x.labels?.mission === slugW)) { await c.archiveAgent(x.id); info(`cleanup: archived agent ${x.id.slice(0, 8)}`); }
      for (const w of (await spaces(c)).filter((w) => [key, keyW].includes(w.metadata?.mission?.key))) { await c.archiveWorkspace(w.id); info(`cleanup: archived workspace ${w.id}`); }
    } catch (e) { bad++; console.log(say(`FAIL cleanup: ${(e as Error).message}`)); }
  }
  for (const o of opened) await o.close().catch(() => {});
  cleanup();
}
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
