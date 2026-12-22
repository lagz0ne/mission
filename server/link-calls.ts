// b-cut: home keeps each linked call by its id. A call that comes again (the link was cut, the host sent it once
// more) gets the kept result, or waits for the same run: it never runs twice. A call that was running when home's
// plugin stopped gets "may have run" and is not run again. One append-only JSONL file, private to the daemon user;
// the dot name keeps it out of every ledger reader.
import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type Kept = { text: string; isError: boolean; run?: { out: string; err: string; exit: number | null } };
type Row = { key: string; at: number; result?: Kept };
export type CallStore = {
  run(agent: string, id: string, call: () => Promise<Kept>): Promise<Kept>;
  /** this call id is running or kept: a second reply to it may be refused */
  has(agent: string, id: string): boolean;
};

export const STOPPED: Kept = { isError: true, text: "mission: home stopped during this call; it may have run. Read the ledger before retrying.\n" };
const DAY = 24 * 3_600_000;
// a host holds a call for its timeout (120 s) and may send it again: compaction keeps every row this young
const HOLD_MS = 10 * 60_000;

export function callStore(file: string | null, now: () => number = Date.now, keepMs = DAY, max = 500): CallStore {
  // key: agent and call id; a row with no result was running when it was written. The map's order is the order of
  // last write, so compaction drops the oldest rows, never a result just written.
  const rows = new Map<string, Row>(), running = new Map<string, Promise<Kept>>();
  // compaction runs when the file holds twice the rows it kept last time, and at least 2 × max
  let lines = 0, broken = "", limit = 2 * max;
  if (file && existsSync(file)) try {
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      if (!line) continue;
      lines++;
      try {
        const r = JSON.parse(line) as Row;
        if (typeof r.key === "string" && typeof r.at === "number") { rows.delete(r.key); rows.set(r.key, r); }
      } catch { /* a cut last line */ }
    }
    chmodSync(file, 0o600);
    // end a cut last line, so the next row is a line of its own
    if (text && !text.endsWith("\n")) durable(file, "\n", "a");
    // a directory entry a stopped home did not flush
    syncDir(file);
  } catch (e) { broken = e instanceof Error ? e.message : String(e); }
  // the rows compaction keeps; the map changes only once they are on disk
  const pruned = (row: Row): Map<string, Row> => {
    const old = now() - keepMs, next = new Map<string, Row>();
    for (const [k, r] of rows) if (k !== row.key && (r.at >= old || running.has(k))) next.set(k, r);
    next.set(row.key, row);
    const young = now() - Math.min(HOLD_MS, keepMs);
    for (const k of [...next.keys()].slice(0, Math.max(0, next.size - max))) if (!running.has(k) && next.get(k)!.at < young) next.delete(k);
    return next;
  };
  // throws when the row is not on disk
  // after a failed write the file may end in a cut row or a directory entry not on disk: run no new call until
  // home starts again and repairs it
  const write = (row: Row) => {
    if (broken) throw new Error(broken);
    try { put(row); } catch (e) { broken = e instanceof Error ? e.message : String(e); throw e; }
  };
  const put = (row: Row) => {
    if (file && lines + 1 > limit) {
      const next = pruned(row);
      const temp = file + "." + process.pid + ".tmp";
      try { durable(temp, [...next.values()].map((r) => JSON.stringify(r) + "\n").join(""), "w"); renameSync(temp, file); syncDir(file); }
      catch (e) { rmSync(temp, { force: true }); throw e; }
      rows.clear();
      for (const [k, r] of next) rows.set(k, r);
      lines = rows.size;
      limit = Math.max(2 * max, 2 * rows.size);
      return;
    }
    if (file) {
      const fresh = !existsSync(file);
      durable(file, JSON.stringify(row) + "\n", "a");
      if (fresh) syncDir(file);
      lines++;
    }
    rows.delete(row.key);
    rows.set(row.key, row);
  };
  const kept = (key: string) => { const had = rows.get(key); return had && had.at >= now() - keepMs ? had : undefined; };
  return {
    has: (agent, id) => { const key = JSON.stringify([agent, id]); return running.has(key) || !!kept(key); },
    run(agent, id, call) {
      const key = JSON.stringify([agent, id]);
      const live = running.get(key);
      if (live) return live;
      // a call older than keepMs is forgotten: the same id then runs as a new call
      const had = kept(key);
      if (had) return Promise.resolve(had.result ?? STOPPED);
      try { write({ key, at: now() }); }
      catch (e) {
        // not recorded, not run: a run home could not record could run twice after a restart
        rows.delete(key);
        return Promise.resolve({ isError: true, text: "mission: home could not record this call, so it did not run it: " + (e instanceof Error ? e.message : String(e)) + "\n" });
      }
      const done = call().catch((e): Kept => ({ text: String(e) + "\n", isError: true })).then((result) => {
        running.delete(key);
        // the call ran: a lost result row only means a retry after a restart gets "may have run"
        try { write({ key, at: now(), result }); }
        catch (e) { rows.set(key, { key, at: now(), result }); console.error("mission: the linked call store did not write: " + (e instanceof Error ? e.message : String(e))); }
        return result;
      });
      running.set(key, done);
      return done;
    },
  };
}

// write and flush to the disk before the call runs: a crash must not lose the row of a call that ran
function durable(path: string, text: string, flag: "a" | "w") {
  const fd = openSync(path, flag, 0o600);
  try {
    const bytes = Buffer.from(text);
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

// a new file or a rename is on the disk only once its directory is
function syncDir(path: string) {
  const fd = openSync(dirname(path), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
