// The limits of one model. Paseo's reading of a Claude account has, beside "five_hour" and "weekly", a weekly window for each
// model with a limit of its own ("weekly_model_fable"), or for a surface ("weekly_surface_…"); a turn's error can name a model
// too. Neither says a thing of the account's other models. Used by src/mission and server.

/** The model families whose limits are told apart. */
export const FAMILIES = ["opus", "sonnet", "haiku", "fable"] as const;

const NAMES = FAMILIES.join("|"), NUMBER = "(?: \\d[\\d.]*)?\\b", FEW = "(?:(?!limit\\b)[\\w'’-]+ ){0,4}", MODEL = "(?:claude )?(?:" + NAMES + ")" + NUMBER;
/** What Codex puts there is a model's name, never a word on the time or on all of them. */
const OTHER = "(?!(?:this|the|your|today|now|all|every|a|an)\\b)";
const named = (as: string): string => "(?:claude )?(?" + as + NAMES + ")" + NUMBER;
/** The limit of one model, as the text of a turn's error starts, as the source of a pattern. */
export const ONE_MODEL = "(?:Error: )?(?:You(?:['’]ve| have) (?:hit|reached) your (?:" + FEW + MODEL + " " + FEW + "limit\\b|(?:[\\w-]+ ){0,2}limit for (?:" + MODEL + "|" + OTHER + "[^\\n]{1,60}?\\. Switch to another model\\b))|"
  + FEW + MODEL + " " + FEW + "limit (?:has been )?reached\\b)";
const WHICH = new RegExp("^\\s*(?:Error: )?(?:You(?:['’]ve| have) (?:hit|reached) your (?:" + FEW + named("<a>") + " " + FEW + "limit\\b|(?:[\\w-]+ ){0,2}limit for (?:" + named("<b>") + "|" + OTHER + "(?<c>[^\\n]{1,60}?)\\. Switch to another model\\b))|"
  + FEW + named("<d>") + " " + FEW + "limit (?:has been )?reached\\b)", "i");

/** The family a model's name (or a window's id) says, "" when none. */
export const familyOf = (name: string | null | undefined): string => FAMILIES.find((f) => (name ?? "").toLowerCase().includes(f)) ?? "";
/** The model whose limit an error says was hit: a family ("fable"), or the name Codex gives, in small letters; "" when it is
 *  no such error. */
export const limitModel = (error: string | null | undefined): string => {
  const g = WHICH.exec(error ?? "")?.groups;
  return (g?.a ?? g?.b ?? g?.c ?? g?.d ?? "").trim().toLowerCase();
};
const bare = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Whether an agent on model is on the one that is limited. A model that is not known: no. */
export const sameModel = (limited: string, model: string | null | undefined): boolean => {
  const f = familyOf(limited);
  return f !== "" ? f === familyOf(model) : bare(limited) !== "" && bare(limited) === bare(model ?? "");
};
/** The model an agent's limits are judged by: the one its last error says it hit, else the one it is set to. */
export const modelNow = (a: { model?: string | null; lastError?: string | null }): string | null => limitModel(a.lastError) || (a.model ?? null);

/** Whether a limit of limited is counted for an agent on model. One whose model is not known ("", "default", an account
 *  only) may be on it: every limit counts for it. */
export const limitCounts = (limited: string, model: string | null | undefined): boolean => sameModel(limited, model)
  || (familyOf(limited) !== "" ? familyOf(model) === "" : ["", "default"].includes(bare(model ?? "")));

/** The longest usage window there is: a limit read from the memory's file holds no longer than this after it was found. */
export const LONGEST_MS = 7 * 24 * 3_600_000;
/** How long a window of five hours ("five_hour", "5h") lasts. */
export const FIVE_HOURS_MS = 5 * 3_600_000;
/** A time in that file may be this far ahead of now; one further was written before the clock was set back. */
export const AHEAD_MS = 2 * 60_000;
/** One limit of a model as that file holds it (its "models"), for the controller and for the commands. null: a damaged one,
 *  one with no model (it would count for every agent whose model is not known), or one found ahead of now. */
export const keptLimit = (o: unknown, now: number): { host: string; id: string; model: string; until: number; at: number; stated?: number } | null => {
  if (typeof o !== "object" || o === null) return null;
  const { host, id, model, until, at, stated }: Record<string, unknown> = { ...o };
  if (typeof host !== "string" || typeof id !== "string" || typeof model !== "string" || model === "" || typeof until !== "number" || typeof at !== "number" || at > now + AHEAD_MS) return null;
  return { host, id, model, until: Math.min(until, at + LONGEST_MS), at, ...(typeof stated === "number" ? { stated } : {}) };
};

interface Read { id: string; status: string; windows: readonly { usedPct: number | null; resetsAt: string }[] }
/** A percentage of a window that still runs. One whose reset has passed says nothing of now; one with no reset time runs. */
const usedNow = (u: Read, now: number): boolean => u.status === "available"
  && u.windows.some((w) => w.usedPct !== null && Number.isFinite(w.usedPct) && w.usedPct >= 0 && !(Date.parse(w.resetsAt) <= now));
/** Whether a reading says how much of an account is used now: its daemon can use its sign-in then. */
export const readsUsed = (usage: readonly Read[] | null | undefined, id: string, now: number): boolean => usage?.some((u) => u.id === id && usedNow(u, now)) === true;

/** Whether a reading says a thing of its account: how much is used now, or why it is out. "available" with nothing used said is as
 *  no reading: a heartbeat asks that account. */
export const tells = (u: Read, now: number): boolean => u.status !== "available" || usedNow(u, now);

/** One name for a window of an account: the app's probes say "7d" and "5h" where Paseo says "weekly" and "five_hour". */
export const windowName = (id: string): string => (id === "7d" ? "weekly" : id === "5h" ? "five_hour" : id);

/** Whether a reading of the app's (it has a time) does not say how much of the account's week is used: its probe went half. How much
 *  room the account has is not known then, whatever its five hours say. */
export const halfRead = (u: { at?: number; windows: readonly { id: string; usedPct: number | null }[] }): boolean =>
  u.at !== undefined && !u.windows.some((w) => windowName(w.id) === "weekly" && w.usedPct !== null);

const SCOPED = /^weekly_(?:model|surface)_/;
/** Whether the window is the account's own, not one model's or one surface's. */
export const accountWindow = (id: string): boolean => !SCOPED.test(id);
/** Whether the window counts for an agent on model: the account's own, and its model's. A model's window whose name says no
 *  family we know ("weekly_model_omelette") counts for every agent, and every model's window for an agent whose family is not
 *  known: it may be the one. A surface's counts for none. */
export const windowCounts = (id: string, model: string | null | undefined): boolean =>
  accountWindow(id) || (id.startsWith("weekly_model_") && (familyOf(id) === "" || familyOf(model) === "" || familyOf(id) === familyOf(model)));
