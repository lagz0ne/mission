// A usage window that was read full stays full until its own reset, as long as no newer reading of its account comes: with no
// agent open on it Paseo reads nothing of an account, and "nothing read" is not room. Kept beside the limits in the
// controller's memory (server/account-memory.ts); used there and by the commands that start a lead (src/mission/accounts.ts).
import { AHEAD_MS, familyOf, accountWindow, readsUsed, windowCounts } from "./model-window.ts";

/** at: when it was read, when that is known to be before now (a reading of the app's). */
interface Read { id: string; status: string; at?: number; windows: readonly { id: string; usedPct: number | null; resetsAt: string }[] }
/** since: when a reading first gave it another reset time. */
interface Full { id: string; usedPct: number; until: number; since?: number }
/** The windows that the last reading of an account showed at from % or more, and when it was read. */
export interface LastRead { at: number; from: number; windows: Full[] }

/** Reset times this near are the same one: Paseo has them from two places, which round them differently. */
export const SAME_MS = 2 * 60_000;
/** A full window whose reset time is another one all at once may be another account's: right after an agent changed its account Paseo
 *  writes what it reads on the new one over the reading of the one it left. That is gone at Paseo's next fetch, 5 minutes at most; while the
 *  usage page refuses to answer Paseo goes on with it for up to 30 minutes more. A reading that still says so after both is right. */
export const MIXED_MS = 35 * 60_000;

/** What is kept of an account after a look that read u of it (nothing: undefined), and the windows that hold although this look
 *  does not show them. A reading counts when it says how much is used, also of one window only, and is not older than the kept one: what it
 *  shows is what holds then, room too. A window that it lists with no percentage is not read: that one stays as it was.
 *  One that it gives another reset time stays too, until readings have said so for MIXED_MS with none between that has the old time. */
export const afterLook = (was: LastRead | undefined, u: Read | undefined, from: number, now: number): { last?: LastRead; holds: Full[] } => {
  const old = (was?.windows ?? []).filter((w) => w.until > now), at = u?.at ?? now;
  const stays = (windows: Full[], x: Omit<LastRead, "windows">): LastRead | undefined => (windows.length > 0 ? { ...x, windows } : undefined);
  if (!u || !readsUsed([u], u.id, now) || at < (was?.at ?? 0)) return { last: was && stays(old, { at: was.at, from: was.from }), holds: old };
  // two keepers with a point of their own each read the same account: the lower one says what is kept
  const least = Math.min(from, was?.from ?? from);
  const holds = old.flatMap((w): Full[] => {
    const shown = u.windows.filter((x) => x.id === w.id), x = shown.find((y) => y.usedPct !== null), since = w.since ?? at;
    if (!x) return shown.length > 0 ? [w] : [];
    // with no reset time it is not the same one either
    return Math.abs(Date.parse(x.resetsAt) - w.until) <= SAME_MS || at - since >= MIXED_MS ? [] : [{ ...w, since }];
  });
  const full = u.windows.flatMap((w): Full[] => {
    const until = Date.parse(w.resetsAt);
    // with no reset time nobody knows how long it holds. A surface's window counts for no agent
    return w.usedPct !== null && w.usedPct >= least && until > now && windowCounts(w.id, "") && !holds.some((h) => h.id === w.id) ? [{ id: w.id, usedPct: w.usedPct, until }] : [];
  });
  return { last: stays([...full, ...holds], { at, from: least }), holds };
};

/** The windows of account id that hold at switchAt % or more, as limits: a model's own for agents on that model only. */
export const fullLimits = (id: string, holds: readonly Full[], switchAt: number): { id: string; until: number; model?: string; why: string; doubt?: true }[] =>
  holds.filter((w) => w.usedPct >= switchAt).map((w) => ({ id, until: w.until, ...(w.since === undefined ? { why: `${w.id} was at ${w.usedPct} % when it was last read` }
    : { why: `${w.id} was at ${w.usedPct} %, and a reading with another reset time counts from ${new Date(w.since + MIXED_MS).toISOString()} on`, doubt: true as const }),
    ...(accountWindow(w.id) || familyOf(w.id) === "" ? {} : { model: familyOf(w.id) }) }));

/** One entry of the memory's file (its "full"), by host and account; null: a damaged one, or one read ahead of now. */
export const keptRead = (o: unknown, now: number): { host: string; id: string; last: LastRead } | null => {
  if (!Array.isArray(o) || typeof o[0] !== "string" || typeof o[1] !== "object" || o[1] === null) return null;
  const [host = "", id = ""] = o[0].split("\n"), { at, from, windows }: Record<string, unknown> = { ...o[1] };
  if (id === "" || typeof at !== "number" || at > now + AHEAD_MS || typeof from !== "number" || !Array.isArray(windows)) return null;
  return { host, id, last: { at, from, windows: windows.flatMap((w: unknown): Full[] => {
    const x: Record<string, unknown> = typeof w === "object" && w !== null ? { ...w } : {};
    return typeof x.id === "string" && typeof x.usedPct === "number" && typeof x.until === "number"
      ? [{ id: x.id, usedPct: x.usedPct, until: x.until, ...(typeof x.since === "number" && x.since <= at ? { since: x.since } : {}) }] : [];
  }) } };
};
