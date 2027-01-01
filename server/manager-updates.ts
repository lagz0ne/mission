// Project chat wakes share keepMail's incremental reader. Only counts and timestamps
// reach the file. Neither ledger prose nor file/leg/stream names enter a prompt.
// An ordinary change (a leg now or done, a failed check, a close) waits: one wake for a project in QUIET_MS carries all that
// came. A question to the human (a leg that becomes ask, or asks with other words), a doer's stop and a mission's stop wake at once
// and carry what waited. An install writes no line of its own in a ledger, so there is no wake at once for it.
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Line, PortAgent } from "mission-core/types.ts";
import { managerUpdate } from "../shared/manager-send.ts";
import { projectOwner } from "../shared/project-chat.ts";
import { tryFlock } from "./core/lock.ts";
import type { MailPort } from "./mediator.ts";

/** At most one ordinary wake for a project in this time. */
export const QUIET_MS = 30 * 60_000;
/** The least time between a wake that nobody read yet and one at once. */
const BURST_MS = 60_000;

/** The changes of one ledger: how many, and the time of the last. urgent, urgentTime: those that wake at once; stopped: the number of the
 *  last stop among them, 0 for none. asking: the legs that wait on the human and their words, in memory only. */
export interface Changes { count: number; time: number; urgent: number; urgentTime: number; stopped: number; asking: Map<string, string> }
export const noChanges = (): Changes => ({ count: 0, time: 0, urgent: 0, urgentTime: 0, stopped: 0, asking: new Map() });
/** What mission doer stop (of a doer, not of the reviewer) and mission retire write (src/mission/doer-cmds.ts, lead-cmds.ts), whole: a step in
 *  someone's own words is not one. */
const STOPPED = /^(?:decided: doer [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} stop: |retired: \d+ open streams parked; claims freed: )/;
/** The lines of a ledger that may be a change, told from their text before they are parsed: a stop is a step, and most steps are not one. */
export const CHANGE = /"kind"\s*:\s*"(?:leg|close|result|seen)"|"text"\s*:\s*"(?:decided: doer|retired:) /;
export function observe(changes: Changes, reporter: boolean, line: Line): void {
  if (reporter) {
    if (line.kind !== "seen" || !Number.isFinite(Date.parse(String(line.upto)))) return;
    changes.time = Date.parse(String(line.upto));
  } else {
    const at = Date.parse(String(line.t)) || 0, leg = String(line.leg), words = String(line.text ?? "");
    const asks = line.kind === "leg" && line.state === "ask" && changes.asking.get(leg) !== words;
    if (line.kind === "leg") { if (line.state === "ask") changes.asking.set(leg, words); else changes.asking.delete(leg); }
    // a stop is not in count: a state file from before it was watched would take the old ones for new
    const stop = line.kind === "step" && line.stream === "-" && STOPPED.test(words);
    if (asks || stop) {
      changes.urgent++;
      changes.urgentTime = Math.max(changes.urgentTime, at);
      if (stop) changes.stopped = changes.urgent;
    }
    const road = line.kind === "leg" && ["ask", "now", "done"].includes(String(line.state));
    const failure = line.kind === "result" && (line.when === "verify" || line.when === "close")
      && (line.res === "fail" || line.res === "timeout" || line.landed === false);
    if (!road && !failure && line.kind !== "close") return;
    changes.time = Math.max(changes.time, at);
  }
  changes.count++;
}

const PROJECT = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;

type Project = {
  seen: number;
  /** when the last wake went, until the news is read */
  unreadSince?: number;
  /** when the last wake went */
  woke?: number;
  /** the id of a wake that is due, until it is sent */
  pending?: string;
  /** the newest change that waits. An event after a wake can race the reporter's news --mark. */
  later?: number;
  /** when the first change that waits was read */
  since?: number;
  /** the newest change that waits and wakes at once */
  urgent?: number;
};
/** urgents: a file from before the 30 minutes has none */
type Snapshot = { counts: Record<string, number>; urgents?: Record<string, number>; projects: Record<string, Project> };
const empty = (): Snapshot => ({ counts: {}, urgents: {}, projects: {} });

/** Whether what waits for a project goes now. The first change after a quiet half hour starts the wait. */
function due(s: Project, now: number): boolean {
  if (s.later === undefined) return false;
  if (s.urgent !== undefined) return s.unreadSince === undefined || now - s.unreadSince >= BURST_MS;
  const since = s.since ?? now, woke = s.woke ?? -QUIET_MS;
  return now >= (since < woke + QUIET_MS ? woke : since) + QUIET_MS;
}

function manager(rows: PortAgent[], p: string, able: readonly string[] = ["idle", "running"]): string {
  const refuse = (): never => { throw Error("missing or ambiguous Project chat"); };
  const id = projectOwner(rows, { p, s: "reporter" }, refuse);
  const found = rows.filter(a => a.id === id);
  const a = found[0], tag = a?.metadata?.mission as Record<string, unknown> | undefined;
  if (!id || !a || found.length !== 1 || !able.includes(a.status)
    || tag?.key !== p + "/reporter" || (tag.role != null && tag.role !== "lead")
    || (tag.project != null && tag.project !== p) || (tag.slug != null && tag.slug !== "reporter")
    || (tag.workspace != null && tag.workspace !== a.workspaceId)) return refuse();
  return id;
}

/** One message to a project's manager, under the lock that a start or a move of it holds. "busy": that lock is taken now. It throws when the lock fails, when the manager is not one agent
 *  that its own daemon lists, or when the send fails; step says how far it came, and to which agent. get: the port and its list of agents, asked for only under the lock. able: the states in which it takes the manager. */
export async function tellManager(dir: string, p: string, get: () => Promise<{ port: MailPort; roster: PortAgent[] }>, text: string, messageId: string, able?: readonly string[], step: (at: "locked" | "asked", id: string) => void = () => {}): Promise<"busy" | "sent"> {
  const release = await tryFlock(join(dir, p, ".reporter.lock"), 0, true);
  if (release === "busy") return "busy";
  step("locked", "");
  try {
    const { port, roster } = await get();
    const id = manager(roster, p, able), owner = port.owner(id), daemon = owner && port.at(owner);
    if (!daemon || manager(await daemon.agents("all"), p, able) !== id) throw Error("cannot verify the manager on its daemon");
    step("asked", id);
    // "mission": no agent sends it, and without a name Paseo shows it as the human's word. A controller from before the name can have
    // sent this very news and stopped before it wrote that down: Paseo then has it, and refuses the same id with another sender
    await daemon.send(id, text, { steer: false, from: "mission", messageId })
      .catch((e: unknown) => { if (!String(e).includes("agent_request_key_conflict")) throw e; });
    return "sent";
  } finally { await release(); }
}

export function managerUpdates(dir: string, now: () => number, say?: (line: string) => void) {
  const file = join(dir, ".manager-updates.json");
  let saved: Snapshot | undefined, disabled = false;
  const retry = new Map<string, number>();
  const lockFailures = new Set<string>();
  function save(state: Snapshot) {
    const tmp = file + "." + process.pid + ".tmp";
    try {
      writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
      renameSync(tmp, file);
    } catch (e) {
      // Never deliver using a cursor that exists only in memory.
      saved = undefined;
      throw e;
    }
  }

  return async (enabled: boolean, changes: Map<string, Changes>, open: () => Promise<MailPort>, stood: ReadonlySet<string> = new Set()): Promise<number> => {
    if (!enabled) {
      if (!disabled) {
        try { unlinkSync(file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
        saved = undefined; disabled = true; retry.clear(); lockFailures.clear();
      }
      return 0;
    }
    if (!saved && !disabled) {
      try {
        const raw = JSON.parse(readFileSync(file, "utf8"));
        if (raw?.counts && raw?.projects) saved = raw;
      } catch (e) {
        if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    const first = !saved;
    const state = saved ?? empty();
    let dirty = first;
    // an old file does not say which changes were an ask: one that came since then goes at once, as it did before
    const known = state.urgents;
    const urgents = state.urgents ??= {};
    if (!known) dirty = true;
    const fresh = new Map<string, { time: number; urgent?: number; stop: boolean }>();
    for (const [key, change] of changes) {
      const [p, slug] = key.split("/");
      if (!p || !slug || !PROJECT.test(p)) continue;
      const previous = state.counts[key] ?? 0, before = known?.[key] ?? 0;
      const more = change.count !== previous, now0 = known ? change.urgent > before : more && change.urgent > 0;
      if (!more && urgents[key] === change.urgent) continue;
      if (!more && !change.urgent && !before) continue;
      dirty = true;
      state.counts[key] = change.count;
      urgents[key] = change.urgent;
      if (first || previous > change.count || before > change.urgent || slug === "reporter" || (!more && !now0)) continue;
      const f = fresh.get(p);
      fresh.set(p, { stop: f?.stop === true || (known !== undefined && change.stopped > before), time: Math.max(f?.time ?? 0, more ? change.time : 0, now0 ? change.urgentTime : 0),
        ...(now0 || f?.urgent !== undefined ? { urgent: Math.max(f?.urgent ?? 0, now0 ? change.urgentTime : 0) } : {}) });
    }
    for (const p of new Set([...Object.keys(state.projects), ...fresh.keys()])) {
      const seen = changes.get(p + "/reporter");
      const s = Object.hasOwn(state.projects, p) ? state.projects[p]! : { seen: 0 };
      state.projects[p] = s;
      // the clock went back: a time later than now would hold the news for as long as the step
      for (const k of ["woke", "since", "unreadSince"] as const) if ((s[k] ?? 0) > now()) { s[k] = now(); dirty = true; }
      if (seen && seen.count !== s.seen) {
        s.seen = seen.count;
        delete s.unreadSince;
        if (s.urgent !== undefined && s.urgent <= seen.time) delete s.urgent;
        if (s.later !== undefined && s.later <= seen.time) {
          delete s.later; delete s.since; delete s.urgent;
        }
        // what is left came after the mark, so it has waited since then at most: it goes 30 minutes after that, or after the last wake (due)
        if (s.since !== undefined) s.since = Math.max(s.since, seen.time);
        // it gets an id of its own when it goes: Paseo may have the wake that could not go, its reply lost, and gives no second one with that id
        delete s.pending;
        dirty = true;
      }
      const f = fresh.get(p), unread = (t: number): boolean => !seen?.count || !t || t > seen.time;
      // a stop counts also with a time from before the last mark: mission retire takes the time first and writes its line at the end
      if (f && (f.stop || unread(f.time))) {
        s.later = Math.max(s.later ?? 0, f.time);
        s.since ??= now();
        if (f.urgent !== undefined && (f.stop || unread(f.urgent))) s.urgent = Math.max(s.urgent ?? 0, f.urgent);
      }
      // a change that waited in an old file waits on from here
      if (s.later !== undefined && s.since === undefined) { s.since = now(); dirty = true; }
      // "Work stands still" went to it in this very look (server/goal-loop.ts): what waits comes after that wake, not beside it
      if (stood.has(p) && !s.pending) { s.woke = now(); s.unreadSince = now(); dirty = true; }
      // Time alone sends what waits, also when the last wake was not read. With nothing that waits it sends no reminder.
      if (!s.pending && due(s, now())) {
        s.pending = crypto.randomUUID();
        dirty = true;
      }
    }
    // Persist the id before delivery. A lost reply or crash retries the same Paseo request.
    if (dirty) save(state);
    saved = state; disabled = false;
    let sent = 0, roster: Promise<PortAgent[]> | undefined;
    for (const [p,s] of Object.entries(state.projects)) {
      const again = retry.get(p) ?? 0;
      if (!s.pending || !PROJECT.test(p) || (again > now() && again <= now() + 60000)) continue;
      let locked = false, attempted = false;
      try {
        const got = await tellManager(dir, p, async () => { const port = await open(); return { port, roster: await (roster ??= port.port.agents("all")) }; }, managerUpdate(p), s.pending, undefined,
          (at) => { if (at === "asked") attempted = true; else { locked = true; lockFailures.delete(p); } });
        if (got === "busy") { lockFailures.delete(p); continue; }
        s.unreadSince = s.woke = now(); delete s.pending; delete s.later; delete s.since; delete s.urgent;
        retry.delete(p);
        sent++;
        save(state);
      } catch (e) {
        // Leave pending on disk. Avoid opening Paseo on every tick for a missing manager.
        if (!attempted) retry.set(p, now() + 60000);
        if (locked || !lockFailures.has(p)) say?.(`manager update for ${p} waits: ${e instanceof Error ? e.message : String(e)}`);
        if (!locked) lockFailures.add(p);
      }
    }
    return sent;
  };
}
