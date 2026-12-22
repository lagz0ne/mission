// The test world: a folder with scrubbed ledgers, made-up projects, agents and cards. The bash CLI (when the golden
// files are recorded) and the new core (in the tests) both run in it, with the same fixed clock. Each test run has a
// world folder of its own (golden-tmp); the golden files hold GOLD_ROOT, read as this run's folder (readGold).
import { Database } from "bun:sqlite";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { drop, owned } from "../scripts/golden-world.ts";
import { type Config, loadConfig } from "../server/core/config.ts";
import { collate } from "../server/core/jq.ts";
import { legs, lstate, parseLedger } from "../server/core/ledger.ts";

/** The world's folder in the golden files: where the bash CLI ran when they were recorded. */
export const GOLD_ROOT = "/tmp/mission-golden";
/** This run's world: a folder of its own, so two test runs at once do not meet (they shared GOLD_ROOT, and one waited
 *  on the other's lock). /tmp/mgolden-XXXXXX has as many signs as GOLD_ROOT (padded columns and cut lines print the
 *  same) and only ASCII letters and digits (safe in JSON and in a replace). Under bun test the preload makes it for
 *  this process (scripts/test-tmp.preload.ts: MISSION_TEST_ROOT with MISSION_TEST_ROOT_PID) and removes it when the run
 *  ends (bun test fires no "exit"). A world given to another process (a nested run, a record script started by a test)
 *  is not this one's: it makes its own, with an owner file (scripts/golden-world.ts), and removes it at exit (own); a
 *  signal skips "exit", and the test preload's sweep takes that world later. */
let own = "";
export const ROOT = ((): string => {
  const given = process.env.MISSION_TEST_ROOT ?? "";
  if (process.env.MISSION_TEST_ROOT_PID === String(process.pid) && /^\/tmp\/mgolden-[A-Za-z0-9]{6}$/.test(given) && existsSync(given)) return given;
  own = mkdtempSync("/tmp/mgolden-");
  owned(own);
  if (own.length !== GOLD_ROOT.length) throw new Error(`the test world ${own} must have ${GOLD_ROOT.length} signs, as ${GOLD_ROOT}`);
  return own;
})();
/** A golden file's text as this run reads it: its world is this run's folder. */
export const fromGold = (text: string): string => text.replaceAll(GOLD_ROOT, ROOT);
/** This run's output as a golden file holds it (the record scripts). */
export const toGold = (text: string): string => text.replaceAll(ROOT, GOLD_ROOT);
/** A golden JSON file, read as this run's world. */
// biome-ignore lint/suspicious/noExplicitAny: recorded JSON
export const readGold = (file: string): any => JSON.parse(fromGold(readFileSync(file, "utf8")));
/** the state of the made-up Paseo */
export const STATE = ROOT + "/paseo.json";
export const NOW = Date.parse("2026-12-01T04:00:00Z");
const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(HERE, "fixtures");
export const GOLDEN = join(HERE, "golden");
export const PROJECTS = ["alpha", "beta", "gamma"];

export interface Fx {
  /** the missions with a ledger, for each project, in name order; no reporter */
  missions: Record<string, string[]>;
  ledger(p: string, s: string): ReturnType<typeof parseLedger>;
}
export function fixtures(): Fx {
  const missions: Record<string, string[]> = {};
  for (const p of readdirSync(join(FIXTURES, "ledgers")).sort(collate))
    missions[p] = readdirSync(join(FIXTURES, "ledgers", p)).filter((n) => n.endsWith(".jsonl")).map((n) => n.slice(0, -6)).filter((s) => s !== "reporter").sort(collate);
  return { missions, ledger: (p, s) => parseLedger(readFileSync(join(FIXTURES, "ledgers", p, s + ".jsonl"), "utf8")) };
}

/** The agents of the world. Ids are made up. */
export function agents(fx: Fx) {
  const [a0, a1, a2] = fx.missions.alpha, [b0, b1] = fx.missions.beta;
  const lead = (n: number | string, p: string, s: string, more: Record<string, unknown> = {}) => ({
    id: `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`,
    name: `m: ${p}/${s}`, status: "idle", labels: { project: p, mission: s, role: "lead", gen: "1" } as Record<string, string>,
    metadata: { mission: { key: `${p}/${s}`, project: p, slug: s } } as Record<string, unknown>, workspaceId: `wks_${String(n).repeat(16)}`, cwd: join(ROOT, "proj", p),
    createdAt: "2026-11-30T08:00:00.000Z", archivedAt: null as string | null, background: false, sessionId: `sess-${n}`, ctx: 100000 + parseInt(String(n), 16) * 30000, ...more,
  });
  const l0 = lead(1, "alpha", a0, { status: "running", ctx: 353000 }), l1 = lead(2, "alpha", a1, { labels: { project: "alpha", mission: a1, role: "lead", gen: "2", prev: "abcdef0" } });
  const rep = lead(3, "alpha", "reporter"), lb = lead(4, "beta", b0, { createdAt: "2026-11-29T01:30:00.000Z" });
  // a lead with no metadata, in a workspace it shares with a plain chat
  const l2 = lead(5, "alpha", a2, { metadata: {}, workspaceId: "wks_9999999999999999", labels: { project: "alpha", mission: a2, role: "lead" } });
  const child = { ...lead(6, "", ""), name: "worker", labels: { "paseo.parent-agent-id": l0.id }, metadata: {}, workspaceId: l0.workspaceId };
  const chat = { ...lead(7, "", ""), name: "a plain chat", labels: {}, metadata: {}, workspaceId: l2.workspaceId };
  const orphan = { ...lead(8, "", ""), name: "child of nobody", labels: { "paseo.parent-agent-id": "00000000-0000-4000-8000-000000000000" }, metadata: {}, workspaceId: l2.workspaceId };
  // an old lead that is archived, a lead that is closed, a lead in the background, a chat alone in its workspace, a chat with no name
  const gone = lead(9, "alpha", a1, { archivedAt: "2026-11-29T00:00:00.000Z", createdAt: "2026-11-28T08:00:00.000Z" });
  const closed = lead("a", "beta", b1, { status: "closed", createdAt: "2026-11-29T09:00:00.000Z" }), bg = lead("b", "gamma", "bgm", { background: true });
  const solo = { ...lead("c", "", ""), name: "a chat alone", labels: {}, metadata: {}, workspaceId: "wks_cccccccccccccccc" };
  const nameless = { ...lead("e", "", ""), name: null as string | null, labels: {}, metadata: {}, workspaceId: l0.workspaceId };
  return { l0, l1, l2, rep, lb, child, chat, orphan, gone, closed, bg, solo, nameless, all: [l0, l1, rep, lb, l2, child, chat, orphan, gone, closed, bg, solo, nameless] };
}
export function workspaces(fx: Fx) {
  const A = agents(fx);
  const ws = (a: { workspaceId: string; labels: Record<string, string>; name: string | null }, more: Record<string, unknown> = {}) => ({
    id: a.workspaceId, name: String(a.name), dir: join(ROOT, "proj", a.labels.project), createdAt: "2026-11-30T07:59:00.000Z",
    metadata: { mission: { key: `${a.labels.project}/${a.labels.mission}`, project: a.labels.project, slug: a.labels.mission } } as Record<string, unknown>, ...more,
  });
  return [ws(A.l0), ws(A.l1, { name: "an old name" }), ws(A.rep), ws(A.lb),
    { id: "wks_9999999999999999", name: "List the things", dir: join(ROOT, "proj", "alpha"), createdAt: "2026-11-28T07:00:00.000Z", metadata: {} },
    { id: "wks_8888888888888888", name: "m: alpha/gone", dir: join(ROOT, "proj", "alpha"), createdAt: "2026-11-28T07:00:00.000Z", metadata: {} },
    ws(A.closed), ws(A.bg), { id: "wks_cccccccccccccccc", name: "Some chat", dir: join(ROOT, "proj", "gamma"), createdAt: "2026-11-28T07:00:00.000Z", metadata: {} },
    // a second workspace with the key of a mission that has one already
    { ...ws(A.lb), id: "wks_dddddddddddddddd", createdAt: "2026-11-27T07:00:00.000Z" }];
}

export function schedules(fx: Fx) {
  const row = (n: number, name: string | null) => ({ id: `sch_000${n}`, name, cadence: "cron:0 3 * * *", target: "new-agent:claude/a-model", status: "active", nextRunAt: "2026-12-02T03:00:00.000Z" });
  return [row(1, `m: ${fx.missions.alpha[1]} · each night`), row(2, "not of a mission"), row(3, null), row(4, `m: ${fx.missions.alpha[1]} · each week`)];
}

const GOOD_CARD = (cid: string) => `### alpha/${cid}
**Decision:** Does the first leg ship before the second one is checked?
**Why now:** leg two waits on it
**If no answer:** the lead goes on with leg three; leg two stays blocked
**Facts**
- F1 the check of leg one passed twice [run bun test]
- F2 leg two has 3 open streams [ledger ${cid} 12:00]
**Not known**
- none
**Options**
| | A: ship now | B: wait |
|---|---|---|
| Does | ships leg one today | ships both in 2 days |
| Gain | 1 leg done | 1 ship less |
| Cost | 2 ships | 2 days |
| Risk | not known | not known |
| Undo | 1 revert | nothing to undo |
**Lead's pick:** A - "it is ready"
**Reporter's view:** A, confidence medium - F1 settles the state of leg one
**Against this view:** two ships cost more than one ship
**Answer with:** \`${cid} A\` or \`${cid} B\`
`;
const BAD_CARD = (cid: string) => `### alpha/${cid}
**Why now:** <what waits on it>
**Decision:** This is clearly a statement that goes on and on and on and on and on and on and on and on and on and on and on and on and on and on and on and on and on and on
**Facts**
- the lead should simply ship it
**Options**
| | A: one |
|---|---|
| Does | a thing |
| Gain | some |
| Cost | a few minutes | |
**Lead's pick:** maybe
**Reporter's view:** unsure
**Against this view:** no
**Answer with:** A or B
`;

// a card with letters that are not ASCII next to the words the lint looks for
const UNI_CARD = (cid: string) => GOOD_CARD(cid).replace("the check of leg one passed twice", "the check is résimply done").replace("**Lead's pick:** A -", "**Lead's pick:** Aé -");
/** An agent with two records on disk: the tools let it write nowhere. */
export const TWIN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

// A world is one folder; each run makes its own (ROOT), so the lock now only keeps out a process that shares this run's
// folder (MISSION_TEST_ROOT). A run takes the world for itself until its process ends; the next run waits.
// The lock is a folder. "pid" in it is the pid of the holder, a plain number (a run with older code reads only that);
// "holder" says more, so that a lock a run left behind is known as such (12-21: a run in a sandbox with a pid namespace
// of its own wrote pid 2 and was cut; on the host pid 2 lives forever, and each world test waited 10 minutes).
const LOCK = ROOT + ".lock";
/** Who holds a lock: its pid, when that process started (ticks since the boot, field 22 of /proc/<pid>/stat) and its
 *  pid namespace. start and ns are "" on a machine with no /proc. */
export interface Holder { pid: number; start: string; ns: string }
const startOf = (pid: number): string => { try { const s = readFileSync(`/proc/${pid}/stat`, "utf8"); return s.slice(s.lastIndexOf(")") + 2).split(" ")[19] ?? ""; } catch { return ""; } };
/** the command line of a process; null when it cannot be read (no such process, or no /proc) */
const cmdOf = (pid: number): string | null => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8"); } catch { return null; } };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; } };
export const selfHolder = (): Holder => ({ pid: process.pid, start: startOf(process.pid), ns: (() => { try { return readlinkSync("/proc/self/ns/pid"); } catch { return ""; } })() });
/** A lock that nothing touched for this long is stale, when its holder cannot be seen from here (another pid namespace,
 *  or a lock of the old form whose pid is no test run). The holder touches its lock (beat) far more often. */
export const FAR_MS = 180_000;
/**
 * Did the run that made this lock leave it behind?
 * - no pid in it yet: the holder writes it in a moment; after 5 seconds, yes;
 * - a holder in this pid namespace: yes when its pid is gone, or names a process that started at another time;
 * - a holder in another pid namespace: its pid means nothing here, so only the age of the lock counts (FAR_MS);
 * - the old form (a pid alone): yes when the pid is gone; a pid that lives and is no bun (such as a thread of the
 *   kernel, which a pid of a sandbox names on the host) holds the lock no longer than FAR_MS.
 */
export function lockIsStale(lock: string, now = Date.now()): boolean {
  let age = 0;
  try { age = now - statSync(lock).mtimeMs; } catch { return false; }
  let pid = NaN;
  try { const text = readFileSync(join(lock, "pid"), "utf8").trim(); if (text !== "") pid = Number(text); } catch { /* the holder writes it in a moment */ }
  if (!Number.isFinite(pid)) return age > 5000;
  let h: Partial<Holder> | null = null;
  try { const v: unknown = JSON.parse(readFileSync(join(lock, "holder"), "utf8")); if (v !== null && typeof v === "object") h = v; } catch { /* the old form, or not written yet */ }
  const me = selfHolder();
  if (h !== null && typeof h.ns === "string" && h.ns !== "" && me.ns !== "" && h.ns !== me.ns) return age > FAR_MS;
  if (!alive(pid)) return true;
  if (h !== null) { const start = startOf(pid); return typeof h.start === "string" && h.start !== "" && start !== "" && start !== h.start; }
  const cmd = cmdOf(pid);
  return cmd !== null && !cmd.includes("bun") && age > FAR_MS;
}
// Serialize the stale check and replacement, and each ownership check and its writes. A rename alone
// could move a successor's lock. SQLite's file lock dies with the process; the empty guard file stays.
function guarded<T>(lock: string, run: () => T, wait = true): T {
  const db = new Database(lock + ".guard");
  try {
    if (wait) db.run("PRAGMA busy_timeout = 5000");
    db.run("BEGIN IMMEDIATE");
    return run();
  } finally { db.close(); }
}

/** Takes a lock: waits while a run that lives holds it, clears a lock that was left behind. Fails after waitMs. */
export function takeLock(lock: string, waitMs = 600_000) {
  const token = crypto.randomUUID(), file = join(lock, "token");
  for (const until = Date.now() + waitMs; ;) {
    try {
      if (guarded(lock, () => {
        if (lockIsStale(lock)) rmSync(lock, { recursive: true });
        try { mkdirSync(lock); } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
          throw e;
        }
        writeFileSync(join(lock, "pid"), String(process.pid));
        writeFileSync(join(lock, "holder"), JSON.stringify(selfHolder()));
        writeFileSync(file, token);
        return true;
      }, false)) break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "SQLITE_BUSY") throw e;
    }
    if (Date.now() > until) {
      let pid = "";
      try { pid = readFileSync(join(lock, "pid"), "utf8").trim(); } catch { /* none */ }
      throw new Error(`the test world ${lock.replace(/\.lock$/, "")} is held by process ${pid} for ${waitMs === 600_000 ? "10 minutes" : `${waitMs} ms`}`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
  function owns(): boolean {
    try { return readFileSync(file, "utf8") === token; } catch { return false; }
  }
  function use<T>(run: () => T): T {
    return guarded(lock, () => {
      if (!owns()) throw new Error(`lost the test world lock ${lock}`);
      const t = new Date();
      utimesSync(lock, t, t);
      return run();
    });
  }
  const beat = () => use(() => {});
  const release = () => guarded(lock, () => { if (owns()) rmSync(lock, { recursive: true }); });
  return { use, beat, release };
}

let mine: ReturnType<typeof takeLock> | undefined;
// at exit, a world this process made (a record script; bun test fires no "exit", and the preload removes its world):
// the lock goes first, while its guard is there, then the world, its lock and guard
process.on("exit", () => {
  if (own === "") return;
  try { mine?.release(); } catch { /* the lock is gone already */ }
  drop(own);
});
/** Makes the world new, from the fixtures. Gives its config. */
let beating: ReturnType<typeof setInterval> | undefined;
export function buildWorld(): Config {
  // the preload's afterAll removes the world and its lock after each pass of --rerun-each: this run takes them again
  // (a lock that is there but holds another token stays "lost", in use)
  if (mine && !existsSync(LOCK)) { clearInterval(beating); mine = undefined; }
  if (!mine) {
    mine = takeLock(LOCK);
    if (!existsSync(ROOT + ".owner")) owned(ROOT);
    beating = setInterval(mine.beat, 20_000);
    const beat: unknown = beating;
    if (typeof beat === "object" && beat !== null && "unref" in beat && typeof beat.unref === "function") beat.unref();
    // scripts/two-test-runs.sh: each run says which world it took, so the check sees two worlds, not one
    const report = process.env.MISSION_TEST_ROOT_REPORT ?? "";
    if (report !== "") appendFileSync(report, ROOT + "\n");
  }
  return mine.use(rebuildWorld);
}

function rebuildWorld(): Config {
  const fx = fixtures(), A = agents(fx);
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  cpSync(join(FIXTURES, "ledgers"), join(ROOT, "ledgers"), { recursive: true });
  const put = (f: string, text: string, mtime?: number) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); if (mtime) utimesSync(f, mtime / 1000, mtime / 1000); };
  for (const p of PROJECTS) mkdirSync(join(ROOT, "proj", p, "docs", "handoff"), { recursive: true });
  // handoff files: the first mission of each project names its mission page, the last one has no handoff file
  for (const p of Object.keys(fx.missions)) fx.missions[p].forEach((s, i, all) => {
    if (i === all.length - 1 && all.length > 1) return;
    put(join(ROOT, "proj", p, "docs", "handoff", s + ".md"), `# Handoff: ${s}\n\nWritten 2026-11-30 by a lead. Repo: this repo. ${i === 0 ? `Mission page: \`docs/missions/${s}.md\`.` : "No page yet."}\n`);
  });
  put(join(ROOT, "proj", "alpha", "docs", "handoff", "README.md"), "# Handoff files\n");
  put(join(ROOT, "proj", "gamma", "docs", "handoff", "solo.md"), "# Handoff: solo\n\nMission page: `docs/missions/solo.md`.\n");
  put(join(ROOT, "proj", "alpha", "docs", "e.txt"), "evidence of a run\n");
  put(join(ROOT, "ledgers", "_reporter", "alpha", "docs", "handoff", "reporter.md"), "# Reporter start notes\n");
  const ask = askLegs(fx, "alpha", fx.missions.alpha[0]);
  put(join(ROOT, "ledgers", "_reporter", "alpha", "decisions", `${fx.missions.alpha[0]}.${ask[0] ?? "x"}.md`), GOOD_CARD(`${fx.missions.alpha[0]}.${ask[0] ?? "x"}`), NOW - 3600_000);
  put(join(ROOT, "ledgers", "_reporter", "alpha", "decisions", `${fx.missions.alpha[1]}.bad.md`), BAD_CARD(`${fx.missions.alpha[1]}.bad`), NOW - 7200_000);
  put(join(ROOT, "ledgers", "_reporter", "alpha", "decisions", `${fx.missions.alpha[1]}.uni.md`), UNI_CARD(`${fx.missions.alpha[1]}.uni`), NOW - 7200_000);
  for (const d of ["d1", "d2"]) put(join(ROOT, "home", ".paseo", "agents", d, TWIN + ".json"), JSON.stringify({ id: TWIN, labels: { project: "alpha", mission: fx.missions.alpha[0], role: "lead" } }));
  // cards of the two questions of the third mission: one open card; one decided, in two files
  const m2 = fx.missions.alpha[2], q = askLegs(fx, "alpha", m2);
  if (q.length < 2) throw new Error("the fixtures changed: the third mission of alpha needs two legs in state ask");
  put(join(ROOT, "ledgers", "_reporter", "alpha", "decisions", `${m2}.${q[0]}.md`), GOOD_CARD(`${m2}.${q[0]}`), NOW - 600_000);
  for (const [v, t] of [["v1", NOW - 7200_000], ["v2", NOW - 3600_000]] as const)
    put(join(ROOT, "ledgers", "_reporter", "alpha", "decisions", `${m2}.${q[1]}.${v}.md`), GOOD_CARD(`${m2}.${q[1]}`) + "**Decided:** A, by the human\n", t);
  for (const a of A.all) {
    put(join(ROOT, "home", ".paseo", "agents", "d1", a.id + ".json"), JSON.stringify({ id: a.id, labels: a.labels, metadata: a.metadata, persistence: { sessionId: a.sessionId } }));
    put(join(ROOT, "home", ".claude", "projects", "p1", a.sessionId + ".jsonl"),
      JSON.stringify({ type: "user", message: { content: "hello" } }) + "\n"
      + JSON.stringify({ type: "assistant", timestamp: "2026-12-01T03:00:00.000Z", message: { id: "m1", model: "a-model", usage: { input_tokens: 1000, cache_read_input_tokens: a.ctx - 3000, cache_creation_input_tokens: 2000 }, content: [{ type: "text", text: "WAITING: jobs - none" }] } }) + "\n");
  }
  // the made-up Paseo: its agents, workspaces and schedules
  put(STATE, JSON.stringify({
    agents: A.all.map((a) => ({ id: a.id, title: a.name, status: a.status, labels: a.labels, metadata: a.metadata, workspaceId: a.workspaceId, cwd: a.cwd, createdAt: a.createdAt, background: a.background, archivedAt: a.archivedAt })),
    workspaces: workspaces(fx).map((w) => ({ background: false, archivedAt: null, ...w })), schedules: schedules(fx), seq: 0, calls: [],
  }, null, 1));
  // ledgers of a folder that is no project: one with a line in the last 48 hours, one older (the board lists the first)
  put(join(ROOT, "ledgers", "delta", "recent.jsonl"), '{"t":"2026-12-01T03:00:00Z","by":"human","stream":"-","kind":"step","text":"a note"}\n');
  put(join(ROOT, "ledgers", "delta", "old.jsonl"), '{"t":"2026-11-20T03:00:00Z","by":"human","stream":"-","kind":"step","text":"an old note"}\n', NOW - 3 * 86400_000);
  put(join(ROOT, "config.json"), JSON.stringify({ projects: Object.fromEntries(PROJECTS.map((p) => [p, join(ROOT, "proj", p)])), ledgerDir: join(ROOT, "ledgers") }, null, 2));
  return worldConfig();
}
export const worldConfig = (env: Record<string, string> = {}): Config => loadConfig({ HOME: join(ROOT, "home"), MISSION_CONFIG: join(ROOT, "config.json"), ...env });

export const askLegs = (fx: Fx, p: string, s: string): string[] => legs(fx.ledger(p, s)).filter((l) => l.state === "ask").map((l) => l.leg);
export const streams = (fx: Fx, p: string, s: string) => lstate(fx.ledger(p, s));

/** A card file that a command wrote gets a fixed time, so "card" prints the same time in every run. */
export function settle(): void {
  const root = join(ROOT, "ledgers", "_reporter");
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (f.includes("/decisions/") && ![NOW - 600_000, NOW - 3600_000, NOW - 7200_000].includes(statSync(f).mtimeMs)) utimesSync(f, (NOW - 60_000) / 1000, (NOW - 60_000) / 1000);
    }
  };
  if (!mine) throw new Error("test world lock not taken");
  mine.use(() => { try { walk(root); } catch { /* no reporter folder */ } });
}

/** Every file under a folder with its text: to see what a command wrote. */
export function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
      if (e.name.endsWith(".lock")) continue;
      if (e.isDirectory()) walk(join(d, e.name), rel + e.name + "/"); else out[rel + e.name] = readFileSync(join(d, e.name), "utf8");
    }
  };
  walk(dir, "");
  return out;
}
/** What changed between two snapshots: the text added to a file, or a new file. */
export function changes(before: Record<string, string>, after: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(after)) {
    if (!(k in before)) out[k] = v;
    else if (v !== before[k]) out[k] = v.startsWith(before[k]) ? "+" + v.slice(before[k].length) : "CHANGED " + v;
  }
  for (const k of Object.keys(before)) if (!(k in after)) out[k] = "GONE";
  return out;
}
