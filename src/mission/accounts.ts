// Which account a lead runs on (mission/account-auto-rotation; the human, 12-16: "auto rotation expired account is
// needed ... via expiry and reset (that would support for both subs and tokens"). An account is a Paseo provider: claude,
// or a profile built on it with its own sign-in. "rotation" in the config names them. A new lead goes to the account with
// the most room; an account is out while a window is at switchAt % or more (until that window resets), or while the daemon
// says it cannot be used (a token that expired: until a human signs it in again). A window whose reset time has passed
// counts as empty: the usage the daemon kept is from before the reset. A sign-in by token shows no usage in Paseo
// (the human, 12-17: "with that type of account, don't worry about it. Just make sure we observe the out of token and
// progressively switch and reset agents", like work token guard on vibea): an account is out too while a turn on it
// stopped on Claude's usage limit ("You've hit your session limit · resets 3pm (UTC)"), until the reset that text says.
import { BEAT_DAY_MS, beatOutMs, REFUSED_WEEK_MS } from "../../shared/beat-pace.ts";
import { accountWindow, AHEAD_MS, halfRead, keptLimit, limitCounts, limitModel, modelNow, ONE_MODEL, windowCounts } from "../../shared/model-window.ts";
import { afterLook, fullLimits, keptRead } from "../../shared/full-window.ts";
import { knownHarness, narrower, onClaude, onCodex, providerFamily, rootOf, unproven, unprovenSays } from "../../shared/provider-mode.ts";
import { chatElsewhere, leadStart } from "../../shared/role-defaults.ts";
import { type Operation, operation } from "@tinkered/core";

import { cfg, host } from "./deps.ts";
import type { PortAgent, PortUsage } from "./types.ts";

/** An account a turn found out: it stopped on the usage limit, which resets at until (ms). why: another reason (a failed
 *  heartbeat). stated: the error said that time; else it is a guess. refused: not a limit, its login was refused, then
 *  (ms): it is out until a later turn on it works, and until is only how long that is believed. asked: when the prompt of
 *  that turn came. agent: whose turn it was; beat: a heartbeat's. model: it holds for agents on that model only.
 *  changed: the failed agent's last change by its host clock. An identical failure can leave no new timeline row.
 *  doubt: a newer reading says otherwise, but may be another account's (shared/full-window.ts). */
export interface Limit { id: string; until: number; model?: string; why?: string; stated?: true; changed?: number; refused?: number; asked?: number; agent?: string; beat?: true; said?: string; doubt?: true }

/** The limit of one model, as the text of a turn's error starts: Claude's ("You've reached your Fable limit for this week",
 *  "Opus weekly limit reached") and Codex's ("You've hit your usage limit for <its name>. Switch to another model now"). The
 *  account is out for agents on that model until the reset, and for no other. A new family of models: its name in
 *  shared/model-window.ts, and its sentences in test/fixtures/limit-words.txt. */
export const MODEL_LIMIT = new RegExp("^\\s*" + ONE_MODEL, "i");
/** OpenCode Go's usage limit, as Pi gives it ("429: {…GoUsageLimitError… (weekly, resets in 4d 14h)…}"). It counts only with an end that
 *  reads whole: days, hours, minutes, seconds, each a number and its letter. That is a time from the stop on, not a time of day. */
export const GO_LIMIT = /^\s*429: \{"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached \([^()"]*\bresets in (?=\d)(?:(\d{1,2})d)?(?: ?(\d{1,2})h)?(?: ?(\d{1,2})m)?(?: ?(\d{1,2})s)?\)/i;
/** The time that such a text states, from the stop on, and its smallest unit: it drops what is less than one of those. */
export function goTime(text: string): { ms: number; unit: number } | null {
  const go = GO_LIMIT.exec(text);
  if (!go) return null;
  const shown = [DAY_MS, 3600_000, 60_000, 1000].flatMap((unit, i) => (go[i + 1] === undefined ? [] : [{ unit, n: Number(go[i + 1]) }]));
  return { ms: shown.reduce((sum, x) => sum + x.n * x.unit, 0), unit: Math.min(...shown.map((x) => x.unit)) };
}
/** An account's usage limit, as the text of a turn's error starts: Claude's ("You've hit your weekly limit · resets …", "Claude AI
 *  usage limit reached|…") and Codex's ("You've hit your usage limit. …", "The usage limit has been reached"), also after "Error: "; and OpenCode Go's.
 *  Not the API's "(not your usage limit)", another service's rate limit, nor the limit of one model. */
export const LIMIT = new RegExp("^\\s*(?!" + ONE_MODEL + ")(?:Error: )?(?:You(?:['’]ve| have) (?:hit|reached) your (?!rate\\b|fast\\b)[^\\n.]{0,60}\\blimit\\b|(?:[\\w ]{1,30} )?usage limit (?:has been )?reached\\b)|" + GO_LIMIT.source, "i");
/** A login that was refused, as the text of a turn's error starts (Paseo's lastError is the turn's own last words, never a
 *  tool's). Claude Code's own sentences, as 2.1.358 says them to a refused request (test/fixtures/claude-login-words.txt); "API
 *  Error: 403" alone is also a proxy's or a model's, so it needs the login's words. Codex's: the last two, from the source of
 *  its 0.180.0 (test/fixtures/codex-login-words.txt). */
export const REFUSED = new RegExp("^\\s*(?:" + [
  "Claude Code can(?:no|['’])t use your Claude subscription",
  "Failed to authenticate(?:\\. API Error: 40[13]\\b|: (?:OAuth (?:token revoked|session expired)|your claude\\.ai login expired|this login reached its time limit))",
  "(?:OAuth token revoked|Login expired|Login reached its time limit|Not logged in|Invalid API key) ·",
  "Authentication required · Sign in again\\b",
  "(?:Session expired|Your session has expired)\\. Please run /login\\b",
  "(?:Session paused: )?your login expired[.,]",
  "This organization has been disabled\\. If you think this is a mistake",
  "(?:Please run /login · )?API Error: 401\\b",
  "Please run /login · API Error: 403\\b",
  "API Error: 40[03] (?:\\{\"type\":\\s*\"error\",\\s*\"error\":\\s*\\{\"type\":\\s*\"\\w+\",\\s*\"message\":\\s*\")?(?:OAuth (?:token|authentication)\\b|This organization has been disabled|Your account does not have access to Claude Code)",
  "Your organization has disabled (?:Claude subscription access|API key authentication)\\b",
  "Your ANTHROPIC_API_KEY belongs to a disabled organization\\b",
  "Your access token could not be refreshed(?: because (?:your refresh token (?:has expired|was already used|was revoked)|you have since logged out or signed in to another account))?\\. Please (?:log out and )?sign in again\\.",
  "unexpected status 401 Unauthorized:",
].join("|") + ")", "i");
/** A limit error whose reset reads the same whenever it is read: a time in seconds, or a day. */
const DATED = /\|\d{9,11}\b|resets [A-Z][a-z]{2} \d/;
/** The limit's own name has "weekly" in it: not a word on the week later in the text. */
const WEEKLY = /^(?:(?!\blimit\b)[^\n])*\bweekly\b/i;
/** A limit error that says when it resets (limitReset reads the time). */
const STATED = new RegExp(/\|\d{9,11}\b|resets (?:[A-Z][a-z]{2} \d{1,2}, (?:\d{4}, )?)?\d{1,2}(?::\d{2})?\s*(?:am|pm)/.source + "|" + GO_LIMIT.source);
/** How long a refused login is believed on its error's word alone; the keepers' memory holds it until a turn there works. */
export const REFUSED_MS = REFUSED_WEEK_MS;
/** An error whose prompt is older than this starts no refusal: its agent only stands there, and the login may work since. */
export const REFUSED_NEW_MS = 24 * 3600_000;
export const SESSION_MS = 5 * 3600_000;
const DAY_MS = 24 * 3600_000;
/** How long after its turn stopped an agent's last change may come, for a limit whose reset may be a day ahead. */
const LATE_MS = 5 * 60_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number };

/** The wall clock of ms in a time zone, as numbers (month from 0). A zone Intl does not know: UTC. */
export const wallClock = operation({
  label: "account.wall",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ ms: number; tz: string }>): Wall => {
    const opts = { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" } as const;
    let f: Intl.DateTimeFormat;
    try { f = new Intl.DateTimeFormat("en-US", { ...opts, timeZone: input.tz }); } catch { f = new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }); }
    const p = new Map(f.formatToParts(input.ms).map((x) => [x.type, Number(x.value)]));
    return { y: p.get("year") ?? 1970, mo: (p.get("month") ?? 1) - 1, d: p.get("day") ?? 1, h: p.get("hour") ?? 0, mi: p.get("minute") ?? 0, s: p.get("second") ?? 0 };
  },
});

/** The ms of a wall clock time in a time zone (a day past the month's end rolls over). */
export const zoneTime = operation({
  label: "account.zone-time",
  depends: { wallClock },
  run: (d, { input }: Operation.Ctx<{ y: number; mo: number; d: number; h: number; mi: number; tz: string }>): number => {
    // how far the zone's clock is ahead of UTC at ms
    const ahead = (ms: number): number => {
      const w = d.wallClock.run({ input: { ms, tz: input.tz } });
      return Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
    };
    const guess = Date.UTC(input.y, input.mo, input.d, input.h, input.mi);
    return guess - ahead(guess - ahead(guess));
  },
});

/**
 * When the usage limit in an error text resets (ms; it may have passed). at: about when the turn stopped (the agent's
 * last change). "resets 3pm (UTC)" (a session limit) is the first 3pm after at - 19 h: the session window is 5 h, so
 * the reset is in the 24 h around at, also when at came up to 19 h after the error. A limit of the week or of one model may be
 * up to 24 h ahead with no day said: the first 3pm after at, less the few minutes at may be late. "resets Nov 21, 12am (UTC)" (a
 * weekly limit) is the first Nov 21 after at - 358 days, or in the year it says ("resets Jan 1, 2027, 12am"). "usage limit reached|<epoch s>": that time. No reset in the text: at + 5 h.
 * OpenCode Go's "resets in 4d 14h" is that long after at. It shows two units and drops the rest, so one more of the smallest one is
 * added: a turn that goes on before the reset fails again (on 12-30 the text was 3 minutes short of the Monday 00:00 UTC it meant).
 */
export const limitReset = operation({
  label: "account.limit-reset",
  depends: { wallClock, zoneTime },
  run: (d, { input }: Operation.Ctx<{ text: string; at: number }>): number => {
    const go = goTime(input.text);
    if (go) return input.at + go.ms + go.unit;
    const epoch = /\|(\d{9,11})\b/.exec(input.text);
    if (epoch) return Number(epoch[1]) * 1000;
    const m = /resets (?:([A-Z][a-z]{2}) (\d{1,2}), (?:(\d{4}), )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?: \(([^)]+)\))?/.exec(input.text);
    if (!m) return input.at + SESSION_MS;

    const tz = m[7] ?? "UTC", h = (Number(m[4]) % 12) + (m[6] === "pm" ? 12 : 0), mi = Number(m[5] ?? 0);
    // a wall time on a day (y, mo, day) in the zone
    const on = (y: number, mo: number, day: number): number => d.zoneTime.run({ input: { y, mo, d: day, h, mi, tz } });
    const mon = MONTHS.indexOf(m[1] ?? "");
    // a weekly reset is at most 7 days after the error, and at is the error or later: the first such day after
    // at - 358 days (so an at that came late does not push a passed reset to the next year)
    if (mon >= 0) {
      if (m[3]) return on(Number(m[3]), mon, Number(m[2]));
      const y = d.wallClock.run({ input: { ms: input.at, tz } }).y;
      return [y - 1, y, y + 1].map((n) => on(n, mon, Number(m[2]))).find((r) => r > input.at - 358 * DAY_MS) ?? input.at + SESSION_MS;
    }
    const from = input.at - (WEEKLY.test(input.text) || limitModel(input.text) !== "" ? LATE_MS : DAY_MS - SESSION_MS), w = d.wallClock.run({ input: { ms: from, tz } }), r = on(w.y, w.mo, w.d);
    return r > from ? r : on(w.y, w.mo, w.d + 1);
  },
});

/** The agents whose last turn ended with no error, with their account, when that turn's prompt came, and their last change. runs: its turn still
 *  runs, with no error so far: only an answer in it shows that the account works. */
export const cleanTurns = operation({
  label: "account.clean-turns",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ agents: PortAgent[] }>): { agent: string; id: string; at: number; last: number; runs?: true }[] =>
    input.agents.flatMap((a) => {
      const at = Date.parse(a.lastUserMessageAt ?? ""), last = Date.parse(a.updatedAt ?? "");
      if (!a.provider || a.lastError || !(last > at)) return [];
      if (a.status === "running") return [{ agent: a.id, id: a.provider, at, last, runs: true as const }];
      return a.status === "idle" && !a.busy ? [{ agent: a.id, id: a.provider, at, last }] : [];
    }),
});

/**
 * The accounts the agents' last turns found out: an agent whose last turn stopped on Claude's usage limit, with the
 * reset its text says (limitReset; it may have passed), or whose login was refused, with no clean turn there since (all:
 * also with one, for a caller that reads itself whether that turn worked, and when its error came). A refusal whose prompt
 * is older than REFUSED_NEW_MS is none; with all, one whose agent changed since is given: a long turn may have failed now. at: the agent's last change; none: now.
 * said (with all): the error text for dating a stated limit or its guessed reset by the timeline. The agent's
 * last change may be a later one (a title, a label), so the keepers' memory reads it again from the time of the error.
 */
export const turnLimits = operation({
  label: "account.limits",
  depends: { limitReset, cleanTurns },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; now: number; all?: boolean }>): Limit[] => {
    const clean = input.all ? [] : d.cleanTurns.run({ input: { agents: input.agents } }).filter((c) => !c.runs);
    return input.agents.flatMap((a): Limit[] => {
      const id = a.provider, text = a.lastError ?? "", changed = Date.parse(a.updatedAt ?? "") || undefined, at = changed ?? input.now;
      if (!id) return [];
      if (REFUSED.test(text)) {
        const asked = Date.parse(a.lastUserMessageAt ?? "") || 0;
        if ((input.all ? at : asked || at) + REFUSED_NEW_MS <= input.now || clean.some((c) => c.id === id && c.at > at)) return [];
        return [{ id, until: at + REFUSED_MS, why: "login refused", refused: at, ...(a.lastUserMessageAt ? { asked } : {}), ...(input.all ? { agent: a.id, ...(a.labels.role === "heartbeat" ? { beat: true as const } : {}) } : {}) }];
      }
      const model = limitModel(text), asked = Date.parse(a.lastUserMessageAt ?? ""), stated = STATED.test(text);
      if (model === "" && !LIMIT.test(text)) return [];
      return [{ id, ...(model === "" ? {} : { model }), until: d.limitReset.run({ input: { text, at } }), ...(stated ? { stated: true as const } : {}),
        ...(input.all && asked > 0 && (stated || !DATED.test(text)) ? { agent: a.id, asked, said: text, changed } : {}) }];
    });
  },
});

/** The controller's file of account checks, in the ledger folder (server/probe.ts, server/lead-mcp.ts). */
export const PROBE_FILE = ".account-probes.json";

/**
 * The accounts the controller's heartbeats found out on one host ("home": Mission's daemon; else the host's serverId),
 * each out for a while from that beat (shared/beat-pace.ts), as the rotation keeper judges them. No file, or one that does not read: none.
 */
export const heartbeatOuts = operation({
  label: "account.heartbeatOuts",
  depends: { cfg, host: host.required },
  run: (d, { input }: Operation.Ctx<{ host: string; now: number }>): Limit[] => {
    if (input.host === "") return [];
    let said: unknown = null;
    try { said = JSON.parse(d.host.get().read(`${d.cfg.ledgerDir}/${PROBE_FILE}`) ?? "null"); } catch { return []; }
    const one: unknown = typeof said === "object" && said !== null ? Object.entries(said).find(([k]) => k === input.host)?.[1] : null;
    const shown: unknown = typeof one === "object" && one !== null ? Object.entries(one).find(([k]) => k === "shown")?.[1] : null;
    // each check the file shows that reads as a failed heartbeat, still in its time out
    return (Array.isArray(shown) ? shown : []).flatMap((p: unknown) => {
      if (typeof p !== "object" || p === null) return [];
      const o: Record<string, unknown> = { ...p };
      if (o.by !== "heartbeat" || o.ok !== false || typeof o.id !== "string" || typeof o.at !== "number") return [];
      const why = typeof o.why === "string" ? o.why : "";
      // the controller's own word on how long, for one that is asked once a day only
      const until = typeof o.until === "number" ? o.until : o.at + beatOutMs(REFUSED.test(why));
      return until > input.now ? [{ id: o.id, until, why: `heartbeat failed: ${why}` }] : [];
    });
  },
});

/** The accounts where a heartbeat of the controller was answered on one host in the last day (host as in heartbeatOuts). */
export const heartbeatAnswers = operation({
  label: "account.heartbeatAnswers",
  depends: { cfg, host: host.required },
  run: (d, { input }: Operation.Ctx<{ host: string; now: number }>): string[] => {
    let said: unknown = null;
    try { said = input.host === "" ? null : JSON.parse(d.host.get().read(`${d.cfg.ledgerDir}/${PROBE_FILE}`) ?? "null"); } catch { return []; }
    const one: unknown = typeof said === "object" && said !== null ? Object.entries(said).find(([k]) => k === input.host)?.[1] : null;
    const shown: unknown = typeof one === "object" && one !== null ? Object.entries(one).find(([k]) => k === "shown")?.[1] : null;
    return (Array.isArray(shown) ? shown : []).flatMap((p: unknown) => {
      if (typeof p !== "object" || p === null) return [];
      const o: Record<string, unknown> = { ...p };
      return o.by === "heartbeat" && o.ok === true && typeof o.id === "string" && typeof o.at === "number" && o.at + REFUSED_NEW_MS > input.now ? [o.id] : [];
    });
  },
});

/** What the controller's keepers know together of accounts and agents, in the ledger folder (server/account-memory.ts). */
export const MEMORY_FILE = ".account-memory.json";

/**
 * The limits of one model that the controller's memory holds on one host ("home": Mission's daemon; else the host's
 * serverId): the agent that hit one may have moved away, and its error went with it. No file, or one that does not read: none.
 */
export const modelOuts = operation({
  label: "account.modelOuts",
  depends: { cfg, host: host.required },
  run: (d, { input }: Operation.Ctx<{ host: string; now: number }>): Limit[] => {
    if (input.host === "") return [];
    let said: unknown = null;
    try { said = JSON.parse(d.host.get().read(`${d.cfg.ledgerDir}/${MEMORY_FILE}`) ?? "null"); } catch { return []; }
    const all: unknown = typeof said === "object" && said !== null ? Reflect.get(said, "models") : null;
    return (Array.isArray(all) ? all : []).flatMap((x: unknown) => {
      const l = keptLimit(x, input.now);
      return l && l.host === input.host && l.until > input.now ? [{ id: l.id, model: l.model, until: l.until }] : [];
    });
  },
});

/** The refused logins that the controller's memory holds on one host (host as in modelOuts): the agent that was refused may have
 *  moved away, and its error went with it. Each holds until the controller takes it out of there. */
export const refusalOuts = operation({
  label: "account.refusalOuts",
  depends: { cfg, host: host.required },
  run: (d, { input }: Operation.Ctx<{ host: string; now: number }>): Limit[] => {
    if (input.host === "") return [];
    let said: unknown = null;
    try { said = JSON.parse(d.host.get().read(`${d.cfg.ledgerDir}/${MEMORY_FILE}`) ?? "null"); } catch { return []; }
    const all: unknown = typeof said === "object" && said !== null ? Reflect.get(said, "refused") : null;
    return (Array.isArray(all) ? all : []).flatMap((x: unknown) => {
      if (!Array.isArray(x) || typeof x[0] !== "string" || typeof x[1] !== "object" || x[1] === null) return [];
      const [on, id] = x[0].split("\n"), o: Record<string, unknown> = { ...x[1] };
      // one kept ahead of now was written before the clock was set back, as the memory reads it
      if (on !== input.host || !id || typeof o.at !== "number" || typeof o.here !== "number" || o.here > input.now + AHEAD_MS) return [];
      return [{ id, until: Math.max(o.at + REFUSED_MS, input.now + BEAT_DAY_MS), why: "login refused", refused: o.at }];
    });
  },
});

/** The windows that the controller's memory holds full on one host (host as in modelOuts) and that usage, read now, says nothing
 *  newer of: with no agent open there an account reads nothing, which is not room. Personal moves use 95 without rotation. */
export const fullOuts = operation({
  label: "account.fullOuts",
  depends: { cfg, host: host.required },
  run: (d, { input }: Operation.Ctx<{ host: string; now: number; usage: PortUsage[] | null }>): Limit[] => {
    const switchAt = d.cfg.rotation?.switchAt ?? 95;
    if (input.host === "") return [];
    let said: unknown = null;
    try { said = JSON.parse(d.host.get().read(`${d.cfg.ledgerDir}/${MEMORY_FILE}`) ?? "null"); } catch { return []; }
    const all: unknown = typeof said === "object" && said !== null ? Reflect.get(said, "full") : null;
    return (Array.isArray(all) ? all : []).flatMap((x: unknown) => {
      const r = keptRead(x, input.now);
      return r && r.host === input.host ? fullLimits(r.id, afterLook(r.last, input.usage?.find((u) => u.id === r.id), switchAt, input.now).holds, switchAt) : [];
    });
  },
});

/** How one account stands: its room (100 - its fullest live window; null when the daemon said nothing), and when it is
 *  back if it is out ("" for an account that waits on a human). */
export interface AccountRoom { id: string; out: boolean; room: number | null; back: string; why: string }

/** How each of ids stands now, in their order; out: a live window is at switchAt % or more. model: for an agent on that
 *  model, whose own weekly window and limits count too; not known: every model's do. */
export const roomsAt = operation({
  label: "account.rooms-at",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ usage: PortUsage[] | null; now: number; limits?: Limit[]; have?: string[] | null; ids: string[]; switchAt: number; model?: string | null }>): AccountRoom[] => {
    const room = (id: string): AccountRoom => {
      const said = input.usage?.find((u) => u.id === id);
      if (!said) return { id, out: false, room: null, back: "", why: "" };

      if (said.status !== "available") return { id, out: true, room: 0, back: "", why: said.error || said.status };

      // a reset time that is not said, or not a date, keeps its window live: only a reset that has passed empties it
      const windows = said.windows.filter((w) => windowCounts(w.id, input.model));
      const live = windows.filter((w) => !Number.isFinite(Date.parse(w.resetsAt)) || Date.parse(w.resetsAt) > input.now);
      // a window whose reset has passed is known empty; a live one with no used % is not known
      const known = windows.flatMap((w) => (!live.includes(w) ? [0] : w.usedPct === null ? [] : [w.usedPct]));
      const full = live.filter((w) => (w.usedPct ?? 0) >= input.switchAt);
      const back = full.map((w) => w.resetsAt).filter((t) => Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? "";
      return { id, out: full.length > 0, room: known.length === 0 || halfRead(said) ? null : 100 - Math.max(...known), back, why: full.length > 0 ? `${full.map((w) => w.id).join(", ")} full` : "" };
    };
    // a turn that stopped on the usage limit: out until its reset, also when the daemon says nothing of the account
    // have: the accounts the daemon has (a host has only some of them); none said: all
    return input.ids.filter((id) => !input.have || input.have.includes(id)).map((id) => {
      const r = room(id);
      const mine = (input.limits ?? []).filter((l) => l.id === id && l.until > input.now && (l.model === undefined || limitCounts(l.model, input.model)));
      const hit = Math.max(0, ...mine.map((l) => l.until));
      if (hit === 0) return r;
      // a refused login comes back with a sign-in, not at a time
      if (mine.some((l) => l.refused !== undefined)) return { id, out: true, room: 0, back: "", why: r.out && r.why ? `${r.why}, login refused` : "login refused" };
      const back = r.out && r.back && Date.parse(r.back) > hit ? r.back : new Date(hit).toISOString();
      const last = mine.find((l) => l.until === hit), said = last?.why || (last?.model ? `${last.model} limit` : "usage limit");
      return { id, out: true, room: 0, back, why: r.out && r.why ? `${r.why}, ${said}` : said };
    });
  },
});

/** The accounts a usage reading shows with room: every window of theirs is known and under switchAt. */
export const roomyAccounts = operation({
  label: "account.roomy",
  depends: { roomsAt },
  run: (d, { input }: Operation.Ctx<{ usage: PortUsage[] | null; now: number; switchAt: number }>): string[] => {
    const read = (input.usage ?? []).map((u) => ({ ...u, windows: u.windows.filter((w) => accountWindow(w.id)) })).filter((u) => u.status === "available" && u.windows.length > 0 && u.windows.every((w) => w.usedPct !== null));
    return d.roomsAt.run({ input: { usage: read, now: input.now, ids: read.map((u) => u.id), switchAt: input.switchAt } }).filter((r) => !r.out && r.room !== null).map((r) => r.id);
  },
});

/** How each account of the rotation stands now, in the config's order. ids: other accounts to judge the same way (the
 *  fallback); none: the rotation's. */
export const accountRooms = operation({
  label: "account.rooms",
  depends: { roomsAt, cfg },
  run: (d, { input }: Operation.Ctx<{ usage: PortUsage[] | null; now: number; limits?: Limit[]; have?: string[] | null; ids?: string[]; model?: string | null }>): AccountRoom[] => {
    const rot = d.cfg.rotation;
    return rot ? d.roomsAt.run({ input: { ...input, ids: input.ids ?? rot.accounts, switchAt: rot.switchAt } }) : [];
  },
});

/**
 * The provider a new lead runs on: `lead` with its provider swapped for the account with the most room (its model
 * stays). model: the lead's model, when `lead` is a provider only. bases: what each profile is built on, for a strategy that asks for the same harness. Of the rolling accounts, those the daemon says nothing of, or not how full their week is, come after those with room; out ones last, the first back first. The
 * fallbacks are looked at only when every rolling one is out, in the config's order, whatever is known of their room. No
 * rotation: `lead` as it is. why: what the human should know ("" when nothing).
 * A fallback of another kind is taken only when it is known to work (unproven). answered: the accounts where a heartbeat or a
 * turn was answered in the last day, when the caller knows it; any: the caller asks that itself.
 */
export const pickAccount = operation({
  label: "account.pick",
  depends: { accountRooms, cfg },
  run: (d, { input }: Operation.Ctx<{ lead: string; model?: string | null; usage: PortUsage[] | null; now: number; limits?: Limit[]; have?: string[] | null; bases?: Record<string, string>; answered?: readonly string[]; any?: true; keep?: true }>): { provider: string; why: string; fallback?: true; other?: true; no?: string } => {
    const model = input.model ?? input.lead.split("/").slice(1).join("/");
    const strategy = d.cfg.rotationStrategy?.fallback ?? "configured", rot = d.cfg.rotation;
    if (rot && strategy !== "configured") {
      // bases undefined: they do not read. Only an account that is plainly the same (claude, codex) is known then
      const kind = providerFamily(input.lead, input.bases), slash = input.lead.indexOf("/");
      const free = (ids: string[]): AccountRoom[] => d.accountRooms.run({ input: { model, usage: input.usage, now: input.now, limits: input.limits, have: input.have, ids: ids.filter((id) => kind !== null && providerFamily(id, input.bases) === kind) } }).filter((r) => !r.out);
      // the same harness: the most room first, one that is not known last; then the fallback's, in its order
      const [best] = free(rot.accounts).sort((p, q) => (q.room ?? -1) - (p.room ?? -1));
      if (best) return { provider: best.id + (slash === -1 ? "" : input.lead.slice(slash)), why: "" };

      const [next] = free(rot.fallback ?? []);
      if (next) return { provider: next.id, why: "", fallback: true };

      // the lead's own login is not here: it can not wait on it
      const own = input.lead.split("/")[0] ?? "";
      if ((!input.bases || strategy === "same-family-only") && input.have && !input.have.includes(own)) {
        const no = `no account of the same kind is here, and neither is ${own}: not started. Name another model or login with the start: MISSION_LEAD=<login>/<model>`;
        return { provider: input.lead, why: no, no };
      }
      // never to the other kind by accident: the caller hears why
      if (!input.bases) return { provider: input.lead, why: `what the accounts are built on does not read, so none of the same kind as ${input.lead.split("/")[0] ?? ""} is known: the lead stays on it` };

      if (strategy === "same-family-only") return { provider: input.lead, why: kind ? `no ${kind === "claude" ? "Claude" : "Codex"} account has room, and the config allows no other kind: the lead waits` : `the kind of account ${input.lead.split("/")[0] ?? ""} is not known, and the config allows no other kind: the lead waits` };
    }

    const own = input.lead.split("/")[0] ?? "", slash = input.lead.indexOf("/");
    // what each account does with the lead word: a model is its own kind's. other: it takes the lead on its own model.
    // "": not taken, for a kind that does not read takes no model of another account. keep: this start changes to no other kind
    const fit = (id: string): "same" | "other" | "" => {
      if (id === own || rootOf(input.lead, input.bases) === rootOf(id, input.bases)) return "same";
      if (providerFamily(input.lead, input.bases) !== null && providerFamily(id, input.bases) !== null) return input.keep ? "" : "other";
      return slash === -1 ? "same" : "";
    };
    const all = d.accountRooms.run({ input: { model, usage: input.usage, now: input.now, limits: input.limits, have: input.have } });
    const rooms = all.filter((r) => fit(r.id) !== ""), skipped = all.filter((r) => fit(r.id) === "").map((r) => r.id);
    // the first fallback that is not out (the lead's model is another account's: it runs on its own defaults)
    const fallback = d.cfg.rotation?.fallback ?? [];
    // a lead that keeps its kind takes no fallback of another: a wait names those too
    const left = [...new Set([...skipped, ...(input.keep ? fallback.filter((id) => fit(id) !== "same") : [])])];
    const not = left.length === 0 ? "" : `not taken for ${input.lead}, as not known to be of its kind: ${left.join(", ")}`;
    const passed: string[] = [];
    const spare = (): AccountRoom | undefined => (fallback.length === 0 ? undefined
      : d.accountRooms.run({ input: { usage: input.usage, now: input.now, limits: input.limits, have: input.have, ids: fallback } })
        // a start that keeps its kind takes a fallback of that kind only
        .filter((r) => !input.keep || fit(r.id) === "same")
        // one whose kind does not read comes after those that do, each group in the config's order
        .sort((p, q) => Number(!knownHarness(p.id, input.bases)) - Number(!knownHarness(q.id, input.bases)))
        .find((r) => { const no = !r.out && !input.any && unproven(input.lead, r.id, input); if (no) passed.push(r.id); return !r.out && !no; }));
    const noStart = (): string => (passed.length === 0 ? "" : `${unprovenSays(passed)}: the lead does not start there`);
    // a host with none of the rolling accounts: a fallback it has, else the lead as it is
    if (rooms.length === 0) {
      const one = spare();
      if (one) return { provider: one.id, why: skipped.length === 0 ? "" : not, fallback: true };

      // the lead's own account is not here either: no start, and the words say the way on
      if (rot && (input.keep || not !== "") && input.have && !input.have.includes(own)) {
        const no = `${not === "" ? "" : `${not}; and `}${own} is not here: not started. Name another model or login with the start: MISSION_LEAD=<login>/<model>`;
        return { provider: input.lead, why: no, no };
      }
      return { provider: input.lead, why: [noStart(), not].filter((x) => x !== "").join("; ") };
    }

    // rank: with room (most first), then not known, then out (the first back first; one that waits on a human last)
    const best = rooms
      .map((r, i) => ({ r, i, rank: r.out ? 2 : r.room === null ? 1 : 0 }))
      .sort((p, q) => {
        if (p.rank !== q.rank) return p.rank - q.rank;
        // out: the first back first (one with no time, which waits on a human, last); else the most room first
        if (p.rank === 2) return (Date.parse(p.r.back) || Infinity) - (Date.parse(q.r.back) || Infinity) || p.i - q.i;
        return (q.r.room ?? 0) - (p.r.room ?? 0) || p.i - q.i;
      })[0];
    if (!best) return { provider: input.lead, why: "" };

    const other = fit(best.r.id) === "other" ? { other: true as const } : {};
    const provider = best.r.id + (slash === -1 || "other" in other ? "" : input.lead.slice(slash));
    if (!best.r.out) return { provider, why: "", ...other };

    // every account out: a fallback
    const one = spare();
    if (one) return { provider: one.id, why: skipped.length === 0 ? "" : not, fallback: true };

    return {
      provider,
      ...other,
      why: `every account ${not === "" ? "" : `that takes ${input.lead} `}is out; ` + (best.r.back
        ? `${best.r.id} is back first, at ${best.r.back}: the lead waits until then`
        : `${best.r.id} waits on a sign-in (${best.r.why})`) + (passed.length > 0 ? "; " + noStart() : "") + (not === "" ? "" : "; " + not),
    };
  },
});

/** What a new lead starts on, or with the slug reporter the project chat: its words of the config, on the account picked for
 *  them. A fallback keeps its own defaults (no thinking). The chat's own words are for its own kind of account: when
 *  another kind is picked for them it starts by the lead's, on the account picked for those, and said names both. lead: the provider those words name. */
export const startAccount = operation({
  label: "account.start",
  depends: { pickAccount, cfg },
  run: (d, { input: { slug, ...look } }: Operation.Ctx<{ slug: string; usage: PortUsage[] | null; now: number; limits?: Limit[]; have?: string[] | null; bases?: Record<string, string>; answered?: readonly string[] }>): { provider: string; why: string; fallback?: true; other?: true; no?: string; lead: string; mode: string; thinking?: string; said: string } => {
    const c = d.cfg, own = leadStart(c, slug), narrow = narrower(c.mode, own.mode);
    // a lead keeps its kind when the environment names it, and when its mode has no equal on Codex
    const pick = (lead: string, mode: string) => {
      const byMode = providerFamily(lead, look.bases) === "claude" && !onCodex(mode);
      const named = c.leadNamed === true && lead === c.lead;
      const got = d.pickAccount.run({ input: { ...look, lead, ...(byMode || named ? { keep: true as const } : {}) } });
      // a lead that waits with accounts passed over hears how to start on one of them
      const model = "name its model too: MISSION_LEAD=<login>/<model>";
      const way = byMode ? `mode ${mode} has no equal on Codex: to start there, give a mode it has (MISSION_MODE, or "reporterMode" for a project chat)${named ? `, and ${model}` : ""}`
        : named ? `to start there, ${model}` : "";
      return { ...got, lead, why: way !== "" && got.why.includes("not taken") ? `${got.why}; ${way}` : got.why };
    };
    const first = pick(own.provider, own.mode), not = first.fallback ? "" : chatElsewhere(own, first.provider, look.bases), got = not === "" ? first : pick(c.lead, narrow);
    // on another account's words, or a fallback, the chat gets no more rights than its own mode
    const mode = not !== "" || got.fallback ? narrow : own.mode, defaults = got.fallback || got.other;
    const said = [not && not + (got.provider.split("/")[0] ?? ""), got.other ? `${got.provider} is picked for ${got.lead} and is of another kind: it starts on its own model` : ""].filter((x) => x !== "").join("\nmission: ");
    // the chat's effort does not go with it to another kind, unless every kind knows it
    const effort = not !== "" && !["low", "medium", "high"].includes(own.thinking) ? undefined : own.thinking;
    // a chat's mode word can go with it to Claude: there it is said in Claude's words
    return { ...got, said, mode: not !== "" && providerFamily(got.provider, look.bases) === "claude" ? onClaude(mode) : mode, ...(defaults || effort === undefined ? {} : { thinking: effort }) };
  },
});

/** A lead to move: from its out account to the one picked, after its turn (queue) or now (its turn failed). */
export interface Move { id: string; from: string; to: string; model: string | null; mode: string | null; thinking: string | null; text: string }

/**
 * The leads to move now: a lead whose account is out, that runs a turn (it moves when the turn ends) or whose last turn
 * failed or stopped on the usage limit (it moves now, and the move's prompt starts it again). An idle lead stays: its next turn fails if the account
 * is still out, and the next look moves it then. Every account out: no move, the lead waits. A lead is never moved back
 * when its first account resets: each move costs a cold cache. A lead on a fallback that is out moves too: back to a
 * rolling account with room, or to another fallback. not: accounts a lead (by its id) does not go to now.
 * To the other kind of account a lead goes only with a mode that is known there, and only when that account is known to work:
 * a usage reading with a used %, or an answer there (answered: the accounts where a heartbeat or a turn was answered lately);
 * the next account is tried in place of one that is not. Else it stays for this look, and held says why.
 */
export const planMoves = operation({
  label: "account.moves",
  depends: { accountRooms, pickAccount, cfg },
  run: (d, { input }: Operation.Ctx<{ leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits?: Limit[]; bases?: Record<string, string>; modes?: Record<string, string[]> | null; not?: Record<string, string[]>; answered?: readonly string[]; held?: (lead: string, why: string) => void }>): Move[] => {
    const fallback = d.cfg.rotation?.fallback ?? [];
    // every account a lead can be on: the rotation's, then the fallback's
    const ids = d.cfg.rotation ? [...d.cfg.rotation.accounts, ...(d.cfg.rotation.fallback ?? [])] : [];
    return input.leads.flatMap((lead) => {
      const from = d.accountRooms.run({ input: { model: modelNow(lead), usage: input.usage, now: input.now, limits: input.limits, ids } }).find((r) => r.out && r.id === lead.provider);
      if (!from || (lead.status !== "running" && lead.status !== "error" && ![LIMIT, MODEL_LIMIT, REFUSED].some((re) => re.test(lead.lastError ?? "")))) return [];

      const not = input.not?.[lead.id] ?? [];
      const pick = (no: string[]) => d.pickAccount.run({ input: { lead: lead.provider ?? "", model: modelNow(lead) ?? "", usage: input.usage, now: input.now, limits: input.limits, bases: input.bases, any: true, ...(no.length > 0 ? { have: ids.filter((id) => !no.includes(id)) } : {}) } });
      const old = providerFamily(from.id, input.bases);
      // an account of the other kind that nothing shows to work: a lead sent there may stand with no sign-in. (A doer's: unsafe in server/doer-heal.ts)
      const passed: string[] = [];
      let picked = pick(not);
      while (lead.labels.role !== "doer" && picked.why === "" && !passed.includes(picked.provider) && unproven(from.id, picked.provider, input)) { passed.push(picked.provider); picked = pick([...not, ...passed]); }
      if (picked.why !== "" || picked.provider === from.id) {
        if (passed.length > 0) input.held?.(lead.id, `${unprovenSays(passed)}: no move to ${passed.length > 1 ? "them" : "it"}`);
        return [];
      }

      const until = from.back ? ` until ${from.back}` : "";
      const text = `Mission moved you from account ${from.id} (out: ${from.why}${until}) to ${picked.provider}. `
        + "Your context is a handoff of your last turns: read your road and the ledger, then go on with your work.";
      // a fallback is another account, maybe another harness: its own defaults, not the lead's model and thinking
      // and a lead on a fallback has its model, not the rotation's: it takes the account's own defaults back too.
      const next = providerFamily(picked.provider, input.bases);
      const listed = input.modes?.[picked.provider] ?? [];
      const review = old === "claude" && next === "codex" && lead.mode === "auto" ? "auto-review"
        : old === "codex" && next === "claude" && lead.mode === "auto-review" ? "auto" : null;
      const mapped = review && listed.includes(review) ? review : null;
      let mode = mapped ?? (lead.mode && listed.includes(lead.mode) ? lead.mode : null);
      // A lead never goes with no mode, nor with a word that only looks the same: with none, Paseo gives Codex no sandbox and
      // no reviewer, and the settings of its home decide. (A doer's move is judged in server/doer-heal.ts unsafe)
      if (lead.labels.role !== "doer") {
        const stay = (why: string): Move[] => { input.held?.(lead.id, `${why}: no move to ${picked.provider}`); return []; };
        if (!old || !next) return stay(`the kind of account ${old ? picked.provider : from.id} is not known`);
        if (old === next) {
          if (lead.mode && listed.length > 0 && !listed.includes(lead.mode)) return stay(`${picked.provider} does not list its mode ${lead.mode}`);
          mode = lead.mode ?? null;
        }
        else if (!review) return stay(`its mode ${lead.mode || "(none)"} has no equal on ${next === "codex" ? "Codex" : "Claude"}`);
        else if (!mapped) return stay(listed.length === 0 ? `the modes of ${picked.provider} do not read` : `${picked.provider} does not list the mode ${review}`);
      }
      if (picked.fallback || fallback.includes(from.id) || (old && next && old !== next)) return [{ id: lead.id, from: from.id, to: picked.provider, model: null, mode, thinking: null, text }];
      return [{ id: lead.id, from: from.id, to: picked.provider, model: lead.model ?? null, mode: mapped ?? lead.mode ?? null, thinking: lead.thinking ?? null, text }];
    });
  },
});


/** A lead to tell to go on: it stopped on the usage limit of its account, and that limit has reset; or its login was
 *  refused, and works again. */
export interface Resume { id: string; account: string; text: string; /** when the limit ended, by its own words */ end?: number; /** after a refused login: when the turn that worked there came */ worked?: number }

/**
 * The leads to tell to go on where they are: a lead that is not running, whose last turn stopped on the usage limit,
 * on an account of the rotation or its fallback that is not out now (the reset passed). A lead whose account is still
 * out waits, or planMoves moves it. worked: the accounts whose login was refused and where a turn was answered since, by
 * when that turn came: a lead that was refused before it goes on too; with none it waits, as no time ends a refusal.
 * A provider for doers only (doerOnly) is in no rotation and gives no usage. Its doer goes on only after the end that OpenCode Go stated.
 */
export const planResumes = operation({
  label: "account.resumes",
  depends: { accountRooms, cfg, limitReset },
  run: (d, { input }: Operation.Ctx<{ leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits?: Limit[]; worked?: { id: string; at: number }[] }>): Resume[] => {
    const only = Object.keys(d.cfg.doerOnly ?? {}), ids = d.cfg.rotation ? [...d.cfg.rotation.accounts, ...(d.cfg.rotation.fallback ?? []), ...only] : [];
    const usage = input.usage?.filter((u) => !only.includes(u.id)) ?? null;
    return input.leads.flatMap((lead): Resume[] => {
      const r = d.accountRooms.run({ input: { model: modelNow(lead), usage, now: input.now, limits: input.limits, ids } }).find((x) => x.id === lead.provider);
      if (!r || r.out || lead.status === "running") return [];
      const go = GO_LIMIT.test(lead.lastError ?? "");
      if (only.includes(r.id) && !go) return [];
      if (REFUSED.test(lead.lastError ?? "")) {
        const worked = input.worked?.find((w) => w.id === r.id)?.at;
        if (worked === undefined || !(Date.parse(lead.lastUserMessageAt ?? lead.updatedAt ?? "") < worked)) return [];
        const text = `Mission: account ${r.id} works again (its login was refused). Your last turn stopped on that: `
          + "read your road and the ledger, check where you stopped, then go on with your work.";
        return [{ id: lead.id, account: r.id, text, worked }];
      }
      const model = limitModel(lead.lastError);
      if (model === "" && !LIMIT.test(lead.lastError ?? "")) return [];
      const text = `Mission: account ${r.id} is back (its ${model === "" ? "usage" : model} limit reset). Your last turn stopped on that limit: `
        + "read your road and the ledger, check where you stopped, then go on with your work.";
      const at = Date.parse(lead.updatedAt ?? "");
      // an end that is counted from the stop: as the memory dated it by the timeline, else by the last change
      const end = (go ? input.limits?.find((l) => l.agent === lead.id)?.until : undefined) ?? (at && STATED.test(lead.lastError ?? "") ? d.limitReset.run({ input: { text: lead.lastError ?? "", at } }) : undefined);
      if (go && !((end ?? Infinity) <= input.now)) return [];
      return [{ id: lead.id, account: r.id, text, ...(end === undefined ? {} : { end }) }];
    });
  },
});
