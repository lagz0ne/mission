#!/usr/bin/env bun
// delegation: does a lead hand its build legs to workers? For a time window, per mission: the legs done in it, the
// build legs among them (a stream of the leg closed with a sha in its text), the Paseo agents its leads started in it
// (records whose paseo.parent-agent-id is a lead of the mission, or whose labels say role=worker for it), and the share
// of build legs that had a worker (a worker's leg or stream label names the leg, or a "worker <id>" step in its stream).
// It reads the ledgers and the agent records on disk, as src/mission/ctx.ts does; it makes no Paseo call.
// By a doer (mission/mediator-2 measure): a build leg whose closing stream line (the close with a sha) is by an actor that
// is not the mission's lead: paseo-<id7> of a role=doer agent here, or paseo-<id7>@<host> that is no lead of the mission
// (the leads: role=lead records here, the leads of the tokens file <ledger dir>/.lead-tokens.json, and "lead <id7>" in a
// step of its ledger). A far lead retired before now and named nowhere else counts as a doer: say so with the numbers.
// Usage: bun scripts/delegation.ts --since <iso> [--until <iso>] [--missions <p/s,...>] [--json] [--ledger-dir <dir>] [--home <paseo home>]...
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Agent { id: string; created: number; labels: Record<string, string> }
type Line = Record<string, unknown>;
export interface Ledger { key: string; lines: Line[] }
export interface Row { mission: string; legsDone: number; buildLegs: number; workers: number; buildWithWorker: number; share: number | null; buildByDoer: number; doerShare: number | null }
export interface MissionRow extends Row { legs: { done: string[]; build: string[]; withWorker: string[]; byDoer: string[] } }
/** farLeads: the agent ids of far leads by mission (the tokens file); all: a row for each ledger, done or not */
export interface Options { farLeads?: Map<string, Set<string>>; all?: boolean }
export interface Report { since: string; until: string; missions: MissionRow[]; total: Row }

/** The mediator's lines are no work of the mission (src/mission/ledger.ts MAIL_KINDS). */
const MAIL = new Set(["msg", "batch", "delivered", "void"]);
/** A sha: 7 to 40 hex digits with a letter and a digit (as scripts/notes-read.ts marks one). */
const SHA = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
/** Assignment logs use a short id (including forms like w2222222) or the full Paseo UUID. */
const ASSIGNMENT = /^worker (?:[a-f0-9]{7,8}|[a-z]\d{6,7}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?=\s|$)/;
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** The agent records under <home>/agents/<folder>/<name>.json of each home, no hidden folder or file, as ctx.agentFiles
 *  lists them. A record that is not JSON is skipped; one id in two homes counts once. */
export function readAgents(homes: string[]): Agent[] {
  const out = new Map<string, Agent>();
  for (const root of homes.map((h) => join(h, "agents"))) {
    let dirs: string[] = [];
    try { dirs = readdirSync(root).filter((d) => !d.startsWith(".")).sort(); } catch { continue; }
    for (const d of dirs) {
      let names: string[] = [];
      try { names = readdirSync(join(root, d)).filter((n) => !n.startsWith(".") && n.endsWith(".json")).sort(); } catch { continue; }
      for (const n of names) {
        try {
          const r: unknown = JSON.parse(readFileSync(join(root, d, n), "utf8"));
          if (r === null || typeof r !== "object") continue;
          const o = r as Record<string, unknown>, id = str(o.id), labels: Record<string, string> = {};
          if (id === "" || out.has(id)) continue;
          if (o.labels !== null && typeof o.labels === "object") for (const [k, v] of Object.entries(o.labels)) labels[k] = str(v);
          out.set(id, { id, created: Date.parse(str(o.createdAt)), labels });
        } catch { /* not JSON */ }
      }
    }
  }
  return [...out.values()];
}

/** The ledgers <dir>/<project>/<slug>.jsonl of the projects named. A line that is not JSON is skipped. */
export function readLedgers(dir: string, projects: string[]): Ledger[] {
  const out: Ledger[] = [];
  for (const p of projects) {
    let names: string[] = [];
    try { names = readdirSync(join(dir, p)).filter((n) => n.endsWith(".jsonl") && !n.startsWith(".")).sort(); } catch { continue; }
    for (const n of names) {
      const lines: Line[] = [];
      for (const l of readFileSync(join(dir, p, n), "utf8").split("\n")) {
        if (l.trim() === "") continue;
        try { const v: unknown = JSON.parse(l); if (v !== null && typeof v === "object" && !Array.isArray(v)) lines.push(v as Line); } catch { /* not JSON */ }
      }
      out.push({ key: `${p}/${n.slice(0, -6)}`, lines });
    }
  }
  return out;
}

const ratio = (a: number, b: number): number | null => (b === 0 ? null : a / b);

/** Replay from the start: an open or assignment before since can belong to a build finished in the window. */
function replay(lines: Line[], workers: Agent[], since: number, until: number, byDoer: (by: string) => boolean = () => false): MissionRow["legs"] {
  const history = lines.filter((l) => !MAIL.has(str(l.kind)))
    .map((line) => ({ at: Date.parse(str(line.t)), line })).filter(({ at }) => at < until);
  // Old ledgers may first name a leg when it finishes. Prefer a.b over a for a.b.1.
  const names = [...new Set(history.filter(({ line }) => line.kind === "leg").map(({ line }) => str(line.leg)))]
    .sort((a, b) => b.length - a.length);
  const bindings = new Map<string, string>();
  const legOf = (stream: string) => bindings.get(stream)
    || names.find((name) => stream === name || stream.startsWith(name + ".") || stream === "ask-" + name || stream.startsWith("ask." + name + "."));

  // A leg can finish more than once. Keep each build and its assignments together
  // until a cut or a new run, then count the leg name just once in the report.
  type Life = { built: boolean; assigned: boolean; done: boolean; doer?: boolean };
  const current = new Map<string, Life>(), finished = new Map<string, Life[]>();
  const life = (name: string): Life => {
    if (!current.has(name)) current.set(name, { built: false, assigned: false, done: false });
    return current.get(name)!;
  };
  // A stable sort keeps ledger order and applies same-time opens before worker labels.
  const events = [...history, ...workers.map((worker) => ({ at: worker.created, worker }))];
  for (const event of events.sort((a, b) => a.at - b.at)) {
    if ("worker" in event) {
      const { leg, stream } = event.worker.labels;
      const name = leg || (stream && legOf(stream));
      if (!name) continue;
      // a worker launched after the leg is done is for its next run: the finished run stays as it was
      if (current.get(name)?.done) current.delete(name);
      life(name).assigned = true;
      continue;
    }
    const l = event.line, stream = str(l.stream), name = str(l.leg);
    if (l.kind === "leg") {
      if (l.state === "done") {
        const run = life(name);
        run.done = true;
        if (event.at >= since) {
          if (!finished.has(name)) finished.set(name, []);
          finished.get(name)!.push(run);
        }
      } else if (l.state === "cut" || current.get(name)?.done) {
        current.delete(name);
      }
      continue;
    }
    if (!stream || stream === "-") continue;
    // the stream's last explicit leg, as ledger.lstate reads it: an open without --leg keeps it
    if (l.kind !== "result" && l.leg != null && l.leg !== false) bindings.set(stream, name);
    const owner = legOf(stream);
    if (!owner) continue;
    if (current.get(owner)?.done) {
      if (l.kind === "open") current.delete(owner);
      continue;
    }
    if (l.kind === "close" && SHA.test(str(l.text))) { const run = life(owner); run.built = true; if (byDoer(str(l.by))) run.doer = true; }
    if (l.kind === "step" && ASSIGNMENT.test(str(l.text))) life(owner).assigned = true;
  }
  const done = [...finished.keys()];
  const build = done.filter((name) => finished.get(name)!.some((run) => run.built));
  const withWorker = build.filter((name) => finished.get(name)!.some((run) => run.built && run.assigned));
  const doer = build.filter((name) => finished.get(name)!.some((run) => run.built && run.doer === true));
  return { done, build, withWorker, byDoer: doer };
}

/** "paseo-<id7>" or "paseo-<id7>@<host>" as src/mission/ctx.ts actor writes it; null for "mission", "human" and others */
export function actorOf(by: string): { id7: string; host: string } | null {
  const m = /^paseo-([A-Za-z0-9-]{1,7})(?:@(.+))?$/.exec(by);
  return m ? { id7: m[1] ?? "", host: m[2] ?? "" } : null;
}

/** The far leads of each mission in the tokens file (server/lead-tokens.ts: {leads: {<hash>: {mission, agentId, kind?}},
 *  parked: [...]}); none when there is no file. Throws when the file is there and does not read. */
export function readFarLeads(file: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  // no file: no far lead known. A file that does not read is an error: its leads would count as doers
  if (!existsSync(file)) return out;
  let v: unknown;
  try { v = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new Error(`the tokens file ${file} does not read: ${e instanceof Error ? e.message : String(e)}`); }
  const o0 = v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const list = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : raw !== null && typeof raw === "object" ? Object.values(raw) : []);
  // leads: by token hash (an object), or a list; parked: the leads a retire could not archive yet
  for (const x of [...list(o0.leads), ...list(o0.parked)]) {
    if (x === null || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (o.kind === "sender" || str(o.mission) === "" || str(o.agentId) === "") continue;
    out.set(str(o.mission), (out.get(str(o.mission)) ?? new Set()).add(str(o.agentId)));
  }
  return out;
}

export function delegation(ledgers: Ledger[], agents: Agent[], since: number, until: number, o: Options = {}): Report {
  const inWin = (t: number): boolean => t >= since && t < until;
  const known = agents.filter((a) => a.created < until);
  const leadsOf = new Map<string, Set<string>>();
  for (const a of known) if (a.labels.role === "lead" && a.labels.project && a.labels.mission) {
    const k = `${a.labels.project}/${a.labels.mission}`;
    leadsOf.set(k, (leadsOf.get(k) ?? new Set()).add(a.id));
  }
  const missions: MissionRow[] = [];
  for (const { key, lines } of ledgers) {
    const leads = leadsOf.get(key) ?? new Set<string>();
    const [p, s] = [key.slice(0, key.indexOf("/")), key.slice(key.indexOf("/") + 1)];
    const workers = known.filter((a) => a.labels.role !== "lead"
      && ((a.labels.role === "worker" && a.labels.project === p && a.labels.mission === s) || leads.has(a.labels["paseo.parent-agent-id"] ?? "")));
    // the mission's leads by their short id: here, in the tokens file, and named "lead <id7>" in a step of its ledger
    const lead7 = new Set([...leads, ...(o.farLeads?.get(key) ?? [])].map((id) => id.slice(0, 7)));
    for (const l of lines) if (l.kind === "step") for (const m of str(l.text).matchAll(/\blead ([0-9a-f]{7})\b/g)) lead7.add(m[1] ?? "");
    const doers7 = new Set(known.filter((a) => a.labels.role === "doer").map((a) => a.id.slice(0, 7)));
    const byDoer = (by: string): boolean => {
      const a = actorOf(by);
      if (a === null || lead7.has(a.id7)) return false;
      return a.host !== "" || doers7.has(a.id7);
    };
    const { done, build: b, withWorker: ww, byDoer: bd } = replay(lines, workers, since, until, byDoer);
    const started = workers.filter((w) => inWin(w.created)).length;
    if (done.length === 0 && started === 0 && !o.all) continue;
    missions.push({ mission: key, legsDone: done.length, buildLegs: b.length, workers: started, buildWithWorker: ww.length, share: ratio(ww.length, b.length), buildByDoer: bd.length, doerShare: ratio(bd.length, b.length), legs: { done, build: b, withWorker: ww, byDoer: bd } });
  }
  const sum = (k: "legsDone" | "buildLegs" | "workers" | "buildWithWorker" | "buildByDoer"): number => missions.reduce((n, m) => n + m[k], 0);
  const total: Row = { mission: "all", legsDone: sum("legsDone"), buildLegs: sum("buildLegs"), workers: sum("workers"), buildWithWorker: sum("buildWithWorker"), share: ratio(sum("buildWithWorker"), sum("buildLegs")), buildByDoer: sum("buildByDoer"), doerShare: ratio(sum("buildByDoer"), sum("buildLegs")) };
  return { since: new Date(since).toISOString(), until: Number.isFinite(until) ? new Date(until).toISOString() : "", missions, total };
}

export function table(r: Report): string {
  const head = ["mission", "legs done", "build legs", "workers", "build w/ worker", "share", "by doer", "doer share"];
  const pct = (x: number | null): string => (x === null ? "-" : `${Math.round(x * 100)}%`);
  const rows = [...r.missions, r.total].map((m) => [m.mission, String(m.legsDone), String(m.buildLegs), String(m.workers), String(m.buildWithWorker), pct(m.share), String(m.buildByDoer), pct(m.doerShare)]);
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((x) => (x[i] ?? "").length)));
  return [head, ...rows].map((x) => x.map((c, i) => (i === 0 ? c.padEnd(w[i] ?? 0) : c.padStart(w[i] ?? 0))).join("  ").trimEnd()).join("\n");
}

/** The config words this needs, read as cmds/mission.ts reads them: ledgerDir, the projects, and both Paseo homes. */
function config(env: Record<string, string | undefined>): { ledgerDir: string; projects: string[]; homes: string[] } {
  const home = env.HOME || homedir(), t = (x: string): string => x.replace(/^~(?=\/|$)/, home);
  const file = env.MISSION_CONFIG || join(env.XDG_CONFIG_HOME || join(home, ".config"), "mission", "config.json");
  let raw: Record<string, unknown> = {};
  try { const v: unknown = JSON.parse(readFileSync(file, "utf8")); if (v !== null && typeof v === "object") raw = v as Record<string, unknown>; } catch { /* the defaults */ }
  const word = (k: string): string => str(raw[k]);
  const own = t(env.MISSION_DAEMON_HOME || word("daemonHome") || join(env.XDG_DATA_HOME || join(home, ".local", "share"), "mission-daemon", "home"));
  const live = t(word("paseoHome") || "~/.paseo");
  const projects = raw.projects !== null && typeof raw.projects === "object" ? Object.keys(raw.projects as object) : [];
  return { ledgerDir: t(env.MISSION_LEDGER_DIR || word("ledgerDir") || "~/.local/share/mission"), projects, homes: [...new Set([own, live, ...(env.PASEO_HOME ? [env.PASEO_HOME] : [])])].filter((h) => existsSync(h)) };
}

if (import.meta.main) {
  const argv = process.argv.slice(2), val = (k: string): string | undefined => { const i = argv.indexOf(k); return i === -1 ? undefined : argv[i + 1]; };
  const since = Date.parse(val("--since") ?? ""), until = val("--until") ? Date.parse(val("--until") ?? "") : Infinity;
  const keys = [...new Set((val("--missions") ?? "").split(",").map((k) => k.trim()).filter((k) => k !== ""))];
  if (Number.isNaN(since) || Number.isNaN(until) || keys.some((k) => !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(k))) { console.error("usage: bun scripts/delegation.ts --since <iso> [--until <iso>] [--missions <p/s,...>] [--json] [--ledger-dir <dir>] [--home <paseo home>]..."); process.exit(2); }
  const c = config(process.env), homes = argv.flatMap((a, i) => (a === "--home" && argv[i + 1] ? [argv[i + 1] ?? ""] : []));
  const dir = val("--ledger-dir") ?? c.ledgerDir;
  // --missions: those ledgers only, in that order, each a row even with nothing done
  const all = readLedgers(dir, keys.length > 0 ? [...new Set(keys.map((k) => k.slice(0, k.indexOf("/"))))] : c.projects);
  const ledgers = keys.length > 0 ? keys.map((k) => all.find((l) => l.key === k) ?? { key: k, lines: [] }) : all;
  let farLeads: Map<string, Set<string>>;
  try { farLeads = readFarLeads(join(dir, ".lead-tokens.json")); } catch (e) { console.error(`delegation: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); }
  const r = delegation(ledgers, readAgents(homes.length > 0 ? homes : c.homes), since, until, { farLeads, all: keys.length > 0 });
  console.log(argv.includes("--json") ? JSON.stringify(r, null, 2) : table(r));
}
