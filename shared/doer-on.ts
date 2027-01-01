// Which provider for doers only (config "doerOnly", such as Pi) Mission started a doer on, by what it wrote before it asked Paseo for the agent:
// the place of the doer (shared/crew.ts), or the request of a first doer (shared/first-doer.ts). So it holds from the agent's first
// breath, before the ledger has the line of its start. The guard of such a provider opens for nobody else (server/pi-guard.ts).
import { pageIds } from "./doer-slots.ts";
import { crewBook } from "./crew.ts";
import { firstDoer } from "./first-doer.ts";
import type { LaunchStore } from "./home-launch.ts";

export interface StartedOn { id: string; on: string }
/** The doers of one mission that have a place now and a provider named with it. Throws when a file does not read. */
export function startedOn(store: LaunchStore, dir: string, m: { p: string; s: string }): StartedOn[] {
  const no = (line: string): never => { throw new Error(line); };
  const r = firstDoer(store, dir, m, no).read(), on = r?.model?.split("/")[0] ?? "";
  return [...crewBook(store, dir, m, no).read().flatMap((p) => (p.runs ? [{ id: p.agentId, on: p.runs }] : [])),
    ...(r === null || on === "" ? [] : r.attempts.filter((a) => a.requestId === r.requestId && (a.end === null || a.end === "confirmed")).map((a) => ({ id: a.agentId, on })))];
}

type Line = Record<string, unknown>;
type CheckMission = { p: string; s: string; dir: string; wt?: string };
export type CheckFolder = { checkDir: string; checkDoer?: string };

/** The folder that Paseo's record of an agent says it works in; "" where it says none. */
const cwdOf = (record: unknown): string =>
  (record && typeof record === "object" && "cwd" in record && typeof record.cwd === "string" ? record.cwd : "");

/** The real path of a folder on this disk; null where it cannot be told. This file takes no node module: the plugin's
 *  shared code may not, so each caller gives its own. */
export type RealPath = (path: string) => string | null;

/** One folder, by its real path. One that does not resolve is not known to be it. */
function sameFolder(real: RealPath, a: string, b: string): boolean {
  const at = real(a);
  return at !== null && at === real(b);
}

/** Before crew files the page named the first doer, and the ledger named the
 *  holders of sibling trees. A birth alone says nothing about slot order. */
function earlier(m: CheckMission, id: string, lines: readonly Line[], record: unknown, page: string): string {
  const ids = pageIds(page), slot = ids.findIndex(n => n && id.startsWith(n));
  const obj = (v: unknown): v is Line => !!v && typeof v === "object";
  const tag = obj(record) && obj(record.metadata) ? record.metadata.mission : null;
  const born = obj(tag) && tag.key === m.p + "/" + m.s && tag.role === "doer";
  if (!born && slot < 0) return "";
  const trees = new Map<string, string>();
  for (const l of lines) {
    if (l.kind !== "step" || l.stream !== "-" || typeof l.text !== "string") continue;
    const hit = /^doer worktree: (.+) on \S+ for (\S+)$/.exec(l.text), gone = /^doer worktree gone: (.+)$/.exec(l.text);
    if (hit) trees.set(hit[1] ?? "", hit[2] ?? "");
    if (gone) trees.delete(gone[1] ?? "");
  }
  const own = [...trees].filter(([, holder]) => holder === id);
  if (own.length) return own.length === 1 ? own[0]?.[0] ?? "" : "";
  const cwd = cwdOf(record);
  if (cwd && cwd !== m.dir) return cwd.startsWith("/") && !trees.has(cwd) ? cwd : "";
  return slot === 0 || (born && cwd === m.dir && slot < 0) ? m.dir : "";
}

/** Resolve a local doer's tree only from its own placement. An empty result
 *  allows a check in the mission folder but cannot attest to a revision. */
export function checkTree(store: LaunchStore, dir: string, m: CheckMission, id: string, lines: readonly Line[],
  record: () => unknown, page: () => string, real: RealPath): string {
  if (!id) return m.dir;
  try {
    const places = crewBook(store, dir, m, line => { throw new Error(line); }).read();
    const place = places.find(p => p.agentId === id);
    if (place?.serverId) return "";
    if (place?.dir) return place.dir;
    // A start with no branch is the first place, in the mission's workspace. That
    // is not always the mission folder (mission adopt takes the chat's own), so
    // the folder is given where Paseo's record says the doer works in it. With no
    // folder in the record only a first start, with no reason, is taken to. An
    // adoption records no directory even when the agent has its own worktree.
    const said = record(), cwd = cwdOf(said);
    if (place?.how === "start" && !place.branch && (cwd ? sameFolder(real, cwd, m.dir) : !place.reason)) return m.dir;
    if (place?.how === "start" && !place.branch && !cwd) return "";
    return earlier(m, id, lines, said, page());
  } catch { return ""; }
}

/** A stream, including a replacement check, keeps its opening folder. Before
 *  that field existed the command always ran in the mission directory. */
export function checkAt(m: CheckMission, lines: readonly Line[], stream: string, opening: CheckFolder | null | undefined,
  closer: () => string, resolve: (id: string) => string, isDir: (dir: string) => boolean, closedDw = false) {
  const saved = opening === undefined ? checkOpening(lines, stream) : opening;
  const stored = typeof saved?.checkDir === "string" ? saved.checkDir : undefined;
  // A closed Done-when check outlives its doer's worktree. Recheck in the
  // mission directory without attesting to a commit in the missing tree.
  const gone = stored && !isDir(stored) ? "its folder " + stored + " is gone" : "";
  const fallback = !!gone && closedDw && stored !== m.dir && isDir(m.dir);
  const dir = fallback ? m.dir : stored || m.dir;
  const id = stored === undefined ? closer() : typeof saved?.checkDoer === "string" ? saved.checkDoer : "";
  const tree = () => !gone && stored !== "" && resolve(id) === dir ? dir : "";
  return { dir, tree, gone, fallback };
}

/** Pass even a legacy opening explicitly so verify never picks up a later one. */
export function checkOpening(lines: readonly Line[], stream: string): CheckFolder | null {
  const row = lines.findLast(l => l.kind === "open" && l.stream === stream);
  if (typeof row?.checkDir !== "string") return null;
  return { checkDir: row.checkDir, ...(typeof row.checkDoer === "string" ? { checkDoer: row.checkDoer } : {}) };
}

/** The ledger only appends. Two identical openings can have the same timestamp. */
export function changedCheck(lines: readonly Line[], since: number, stream: string): string {
  const added = lines.slice(since).filter(l => l.stream === stream);
  if (added.some(l => l.kind === "open")) return stream + ": the stream was reopened. No result is written.";
  if (added.some(l => l.check)) return stream + ": the check changed. No result is written.";
  return "";
}
