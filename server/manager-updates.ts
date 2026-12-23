// Project chat wakes share keepMail's incremental reader. Only counts and timestamps
// survive parsing. Neither ledger prose nor file/leg/stream names enter a prompt.
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Line, PortAgent } from "mission-core/types.ts";
import { projectOwner } from "../shared/project-chat.ts";
import { tryFlock } from "./core/lock.ts";
import type { MailPort } from "./mediator.ts";

export interface Changes { count: number; time: number }
export function observe(changes: Changes, reporter: boolean, line: Line): void {
  if (reporter) {
    if (line.kind !== "seen" || !Number.isFinite(Date.parse(String(line.upto)))) return;
    changes.time = Date.parse(String(line.upto));
  } else {
    const road = line.kind === "leg" && ["ask", "now", "done"].includes(String(line.state));
    const failure = line.kind === "result" && (line.when === "verify" || line.when === "close")
      && (line.res === "fail" || line.res === "timeout" || line.landed === false);
    if (!road && !failure && line.kind !== "close") return;
    changes.time = Math.max(changes.time, Date.parse(String(line.t)) || 0);
  }
  changes.count++;
}

const PROJECT = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;

type Project = {
  seen: number;
  unreadSince?: number;
  pending?: string;
  // An event after a wake can race the reporter's news --mark.
  later?: number;
};
type Snapshot = { counts: Record<string, number>; projects: Record<string, Project> };
const empty = (): Snapshot => ({ counts: {}, projects: {} });

function manager(rows: PortAgent[], p: string): string {
  const refuse = (): never => { throw Error("missing or ambiguous Project chat"); };
  const id = projectOwner(rows, { p, s: "reporter" }, refuse);
  const found = rows.filter(a => a.id === id);
  const a = found[0], tag = a?.metadata?.mission as Record<string, unknown> | undefined;
  if (!id || !a || found.length !== 1 || !["idle", "running"].includes(a.status)
    || tag?.key !== p + "/reporter" || (tag.role != null && tag.role !== "lead")
    || (tag.project != null && tag.project !== p) || (tag.slug != null && tag.slug !== "reporter")
    || (tag.workspace != null && tag.workspace !== a.workspaceId)) return refuse();
  return id;
}

export function managerUpdates(dir: string, now: () => number, say?: (line: string) => void) {
  const file = join(dir, ".manager-updates.json");
  let saved: Snapshot | undefined, disabled = false;
  const retry = new Map<string, number>();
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

  return async (enabled: boolean, changes: Map<string, Changes>, open: () => Promise<MailPort>): Promise<number> => {
    if (!enabled) {
      if (!disabled) {
        try { unlinkSync(file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
        saved = undefined; disabled = true; retry.clear();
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
    const fresh = new Map<string, number>();
    for (const [key, change] of changes) {
      const [p, slug] = key.split("/");
      if (!p || !slug || !PROJECT.test(p)) continue;
      const previous = state.counts[key] ?? 0;
      if (previous === change.count) continue;
      dirty = true;
      state.counts[key] = change.count;
      if (first || previous > change.count || slug === "reporter") continue;
      fresh.set(p, Math.max(fresh.get(p) ?? 0, change.time));
    }
    for (const p of new Set([...Object.keys(state.projects), ...fresh.keys()])) {
      const seen = changes.get(p + "/reporter");
      const s = Object.hasOwn(state.projects, p) ? state.projects[p]! : { seen: 0 };
      state.projects[p] = s;
      if (seen && seen.count !== s.seen) {
        s.seen = seen.count;
        delete s.unreadSince;
        if (s.later !== undefined && s.later <= seen.time) {
          delete s.later; delete s.pending;
        }
        dirty = true;
      }
      const t = fresh.get(p);
      if (t !== undefined && (!seen?.count || !t || t > seen.time)) {
        s.later = Math.max(s.later ?? 0, t);
        // A missed news marker must not mute a project forever. Only a NEW event
        // after the burst window can reopen it. Time alone never sends a reminder.
        if (s.unreadSince !== undefined && now() - s.unreadSince >= 60_000) delete s.unreadSince;
      }
      if (s.unreadSince === undefined && s.later !== undefined && !s.pending) {
        s.pending = crypto.randomUUID();
        dirty = true;
      }
    }
    // Persist the id before delivery. A lost reply or crash retries the same Paseo request.
    if (dirty) save(state);
    saved = state; disabled = false;
    let sent = 0, roster: Promise<PortAgent[]> | undefined;
    for (const [p,s] of Object.entries(state.projects)) {
      if (!s.pending || !PROJECT.test(p) || (retry.get(p) ?? 0) > now()) continue;
      const release = await tryFlock(join(dir,p,".reporter.lock"),0,true);
      if (release === "busy") continue;
      let attempted = false;
      try {
        const port = await open();
        roster ??= port.port.agents("all");
        const id = manager(await roster, p);
        const owner = port.owner(id);
        const daemon = owner && port.at(owner);
        if (!daemon || manager(await daemon.agents("all"), p) !== id) throw Error("cannot verify the manager on its daemon");
        const text = `Project coordination only. Lead activity changed. Refresh mission board ${p} and mission news ${p} --mark. Verify current evidence before acting. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.`;
        attempted = true;
        await daemon.send(id, text, { steer: false, from: "", messageId: s.pending });
        s.unreadSince = now(); delete s.pending; delete s.later;
        retry.delete(p);
        sent++;
        save(state);
      } catch (e) {
        // Leave pending on disk. Avoid opening Paseo on every tick for a missing manager.
        if (!attempted) retry.set(p, now() + 60000);
        say?.(`manager update for ${p} waits: ${e instanceof Error ? e.message : String(e)}`);
      } finally { await release(); }
    }
    return sent;
  };
}
