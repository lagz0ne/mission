import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

// The sweep's own old output dirs in the temp dir (scripts/sweep.ts): each run makes mission-sweep-<ms>/ there, with
// its screens and report.json, and they piled up (mission/bugee h-soak-space). At its start a run removes its old ones:
// no side effects here, so a test loads it.

/** A file the sweep writes in its own output dir first, so a run that stops before its report is known as one too. */
export const MARKER = ".mission-sweep";
/** How many of the newest stay. */
export const KEEP = 5;
/** A dir changed this recently may be a run in progress: it stays. */
export const BUSY_MS = 3_600_000;

/** A candidate as found: its name, owner, whether it is a real dir (not a link), its sweep files and last change. */
export interface SweepDir {
  name: string;
  uid: number;
  dir: boolean;
  marked: boolean;
  mtimeMs: number;
}

/** The sweep's start time in a dir's name (mission-sweep-<ms>), or null for any other name. */
const startOf = (name: string): number | null => {
  const m = /^mission-sweep-(\d+)$/.exec(name);
  return m ? Number(m[1]) : null;
};

/** The dirs to remove: the sweep's own (by name, a real dir of this user's that holds a report.json or the marker),
 *  past the newest `keep` and not changed in the last BUSY_MS. Every other dir stays. */
export function oldSweeps(
  dirs: readonly SweepDir[],
  uid: number,
  now: number,
  keep = KEEP,
): string[] {
  const ours = dirs
    .filter((d) => startOf(d.name) !== null && d.dir && d.marked && d.uid === uid)
    .sort((a, b) => (startOf(b.name) ?? 0) - (startOf(a.name) ?? 0));
  return ours
    .slice(keep)
    .filter((d) => now - d.mtimeMs > BUSY_MS)
    .map((d) => d.name);
}

/** The bytes under a path, by lstat (a link counts as itself; nothing is followed). */
const bytesOf = (path: string): number => {
  const s = lstatSync(path);
  if (!s.isDirectory()) return s.size;
  return readdirSync(path).reduce((n, e) => n + bytesOf(join(path, e)), s.size);
};

/** A path's lstat time, or 0 when it is gone. */
const timeOf = (path: string): number => {
  try {
    return lstatSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/** Is there a plain file at this path (no link)? */
const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/** One candidate in `root`, as found; null when it is gone. Its last change: the dir's, or a direct child's (a soak
 *  writes into heap/, which leaves the dir's own time). */
const candidate = (root: string, name: string): SweepDir | null => {
  const path = join(root, name);
  try {
    const s = lstatSync(path);
    const dir = s.isDirectory();
    const children = dir ? readdirSync(path).map((e) => timeOf(join(path, e))) : [];
    return {
      name,
      uid: s.uid,
      dir,
      marked: dir && (isFile(join(path, "report.json")) || isFile(join(path, MARKER))),
      mtimeMs: Math.max(s.mtimeMs, ...children),
    };
  } catch {
    return null;
  }
};

/** Removes the old sweep dirs in `root` (the temp dir); how many and their bytes. A dir it cannot read stays. */
export function pruneSweeps(
  root: string,
  uid: number,
  now: number,
  keep = KEEP,
): { removed: number; bytes: number } {
  const found = readdirSync(root)
    .filter((name) => startOf(name) !== null)
    .map((name) => candidate(root, name))
    .filter((d): d is SweepDir => d !== null);
  let removed = 0,
    bytes = 0;
  for (const name of oldSweeps(found, uid, now, keep)) {
    try {
      const size = bytesOf(join(root, name));
      rmSync(join(root, name), { recursive: true });
      removed++;
      bytes += size;
    } catch {
      /* it stays */
    }
  }
  return { removed, bytes };
}
