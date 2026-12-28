// A usage window that was read full stays full until its own reset, as long as no newer reading of its account comes: with no
// agent open on it Paseo reads nothing of an account, and "nothing read" is not room. Kept beside the limits in the
// controller's memory (server/account-memory.ts); used there and by the commands that start a lead (src/mission/accounts.ts).
import { familyOf, accountWindow, FIVE_HOURS_MS, LONGEST_MS, readsUsed, windowCounts, windowName } from "./model-window.ts";

/** at: when it was read, when that is known to be before now (a reading of the app's). */
interface Read { id: string; status: string; at?: number; windows: readonly { id: string; usedPct: number | null; resetsAt: string }[] }
/** since: when a reading first gave it another reset time, or did not list it: it is in doubt from then. */
interface Full { id: string; usedPct: number; until: number; since?: number }
/** The windows that the last reading of an account showed at from % or more (none: it had room), and when it was read. One in doubt stands before the one that
 *  was read full in its place. filed: at is the file's, which can be FILE_MS too early; seen: the newest reading in that time. */
export interface LastRead { at: number; from: number; windows: Full[]; filed?: true; seen?: number }

/** The file takes the time of a reading that says the same as the last one in it only so long after that one. */
export const FILE_MS = 10 * 60_000;
/** Reset times this near are the same one: Paseo has them from two places, which round them differently. */
export const SAME_MS = 2 * 60_000;
/** A full window whose reset time is another one all at once may be another account's: right after an agent changed its account Paseo
 *  writes what it reads on the new one over the reading of the one it left. That is gone at Paseo's next fetch, which for Claude comes 15 minutes after the
 *  last (5 for the others); while the usage page refuses to answer Paseo goes on with it for 30 minutes more. A reading that still says so
 *  after both, and some minutes for the looks between, is right. */
export const MIXED_MS = 50 * 60_000;

/** Whether the window id that ends at until is w, by its name and its own reset time. */
const same = (id: string, until: number, w: Full): boolean => windowName(id) === windowName(w.id) && Math.abs(until - w.until) <= SAME_MS;

/** What is kept of an account after a look that read u of it (nothing: undefined), and the windows that hold although this look
 *  does not show them. A reading counts when it says how much is used, also of one window only, and is not older than the kept one, or may be: what it
 *  shows is what holds then, room too. A window that it lists with no percentage is not read: that one stays as it was, and with its own
 *  reset time it is in doubt no more. read: when u was read, when it has no time of its own.
 *  One that it gives another reset time, or does not list (Paseo's reading; the app's lists only what its probe was told), is in doubt: it stays until readings have said so for MIXED_MS with none between that
 *  has the old time. What such a reading shows full is kept beside it, and is not its own when the old time comes back.
 *  An older reading says nothing. One that may be older, as the file's time can be too early, ends no window and puts none in doubt; what it shows full is kept too,
 *  and one shown full with its own reset time is in doubt no more. */
export const afterLook = (was: LastRead | undefined, u: Read | undefined, from: number, now: number, read = now): { last?: LastRead; holds: Full[] } => {
  const old = (was?.windows ?? []).filter((w) => w.until > now), at = u?.at ?? read;
  const older = was !== undefined && at < Math.min(now, was.seen ?? was.at);
  if (!u || older) return { last: was && { ...was, windows: old }, holds: old };
  // the old window's own time is back, though nothing is said of its use, nor of any other
  if (!readsUsed([u], u.id, now)) return { last: was && { ...was, windows: old.map((w) => (u.windows.some((x) => same(x.id, Date.parse(x.resetsAt), w)) ? { id: w.id, usedPct: w.usedPct, until: w.until } : w)) }, holds: old };
  // two keepers with a point of their own each read the same account: the lower one says what is kept
  const least = Math.min(from, was?.from ?? from);
  const full = u.windows.flatMap((w): Full[] => {
    const until = Date.parse(w.resetsAt);
    // with no reset time nobody knows how long it holds. A surface's window counts for no agent
    return w.usedPct !== null && w.usedPct >= least && until > now && windowCounts(w.id, "") ? [{ id: w.id, usedPct: w.usedPct, until }] : [];
  });
  // what a look reads itself is newer than what the file has, whatever its time is
  if (at > now || (was?.filed && u.at !== undefined && at <= was.at + FILE_MS)) {
    // raised in its place: which one came after which says whose window goes when the old time is back. Shown full with its own time it is in doubt no more
    const kept = old.map((o) => { const f = full.filter((x) => same(x.id, x.until, o)); return f.length === 0 ? o : { id: o.id, usedPct: Math.max(o.usedPct, ...f.map((x) => x.usedPct)), until: o.until }; });
    const windows = [...kept, ...full.filter((f) => !old.some((o) => same(f.id, f.until, o)))];
    // A reading from before a rollback may add a full window, never clear one.
    if (at > now) return { last: { at: now, filed: true, from: least, windows }, holds: windows };
    return { last: { at, ...was, seen: at, from: least, windows }, holds: old };
  }
  const holds = old.flatMap((w, i): Full[] => {
    const shown = u.windows.filter((y) => windowName(y.id) === windowName(w.id)), x = shown.find((y) => y.usedPct !== null) ?? shown[0];
    // with no reset time it is not the same one either
    // the app's reading (it has a time) says nothing of what it does not list: its probe asks for two windows only, and can go half
    if (x === undefined && u.at !== undefined) return [w];
    const own = (o: Full): boolean => x !== undefined && same(x.id, Date.parse(x.resetsAt), o);
    // read after one whose own time is back
    if (old.slice(0, i).some(own)) return [];
    if (x?.usedPct === null) return [own(w) ? { id: w.id, usedPct: w.usedPct, until: w.until } : w];
    if (own(w)) return [];
    const since = w.since ?? at;
    return at - since >= MIXED_MS ? [] : [{ ...w, since }];
  });
  return { last: { at, from: least, windows: [...holds, ...full] }, holds };
};

/** The windows of account id that hold at switchAt % or more, as limits: a model's own for agents on that model only. */
export const fullLimits = (id: string, holds: readonly Full[], switchAt: number): { id: string; until: number; model?: string; why: string; doubt?: true }[] =>
  holds.filter((w) => w.usedPct >= switchAt).map((w) => ({ id, until: w.until, ...(w.since === undefined ? { why: `${w.id} was at ${w.usedPct} % when it was last read` }
    : { why: `${w.id} was at ${w.usedPct} %, and a reading that says otherwise counts from ${new Date(Math.min(w.since + MIXED_MS, w.until)).toISOString()} on`, doubt: true as const }),
    ...(accountWindow(w.id) || familyOf(w.id) === "" ? {} : { model: familyOf(w.id) }) }));

/** A number that is a time: any other makes toISOString throw. */
const isTime = (x: unknown): x is number => typeof x === "number" && Math.abs(x) <= 8.64e15;
/** One entry of the memory's file (its "full"), by host and account; null: a damaged one. A window with a since
 *  that cannot be (after the last reading, or before the window began) is not in doubt: the next reading that says otherwise starts it. */
export const keptRead = (o: unknown, now: number): { host: string; id: string; last: LastRead } | null => {
  if (!Array.isArray(o) || typeof o[0] !== "string" || typeof o[1] !== "object" || o[1] === null) return null;
  const [host = "", id = ""] = o[0].split("\n"), { at, from, windows }: Record<string, unknown> = { ...o[1] };
  if (id === "" || !isTime(at) || typeof from !== "number" || !Array.isArray(windows)) return null;
  return { host, id, last: { at: Math.min(at, now), from, filed: true, windows: windows.flatMap((w: unknown): Full[] => {
    const x: Record<string, unknown> = typeof w === "object" && w !== null ? { ...w } : {};
    return typeof x.id === "string" && typeof x.usedPct === "number" && isTime(x.until)
      ? [{ id: x.id, usedPct: x.usedPct, until: x.until, ...(isTime(x.since) && x.since <= at && x.since >= x.until - (windowName(x.id) === "five_hour" ? FIVE_HOURS_MS : LONGEST_MS) - SAME_MS ? { since: Math.min(x.since, now) } : {}) }] : [];
  }) } };
};
