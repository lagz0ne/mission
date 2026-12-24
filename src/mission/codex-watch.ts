import { bornDoer } from "../../shared/doer-slots.ts";
import { startAccounts } from "../../shared/provider-mode.ts";
// The Codex usage watch (slice 2 of the box jobs, the human 12-21): it replaces the box timer that read one Codex
// account's weekly use each minute and, at the switch point, moved the work to Claude. It reads only what the daemon gives
// (Paseo's usage reports and agents), so it works the same for the agents of a linked host. The keeper is
// server/codex-watch.ts; the word is "codexWatch" in the config (server/core/config.ts codexWatchOf). Every machine fact
// (the account, the switch point, the accounts per host, the model) is in the word, none here.
//
// At the switch point (switchAt, the used % of the week): the config's lead, when it is on Codex, takes the word's
// "config" keys (a Claude lead) once; and the Codex leads (any state but closed), and the Codex agents a usage limit
// stopped, move to an account of that host's list ("to"). On reset nothing moves back, as the box timer did: a new week
// only watches again.
//
// No move is blind (the human, 12-24: "probe, and plan the move, not just blindly to the next"; the box timer had sent
// eight agents to an empty account). Each look first proves the accounts of the list (proveTargets), then gives each agent
// one that is proved and has a free place (assignTargets). None proved: the agent stays. A running turn is not queued
// behind: its agent is planned at the look after the turn ends, from that look's proofs.
import { type Operation, operation } from "@tinkered/core";

import { type AccountRoom, LIMIT } from "./accounts.ts";
import { compactFamily } from "./compact.ts";
import type { PortAgent } from "./types.ts";

/** "codexWatch" in the config, as read (server/core/config.ts codexWatchOf). */
export interface CodexWatchWord {
  /** the Codex account to read, as Paseo's usage reports label it */
  account: string;
  /** its plan, as the reports say it ("": any) */
  plan: string;
  /** the used % of the week at which the work moves */
  switchAt: number;
  /** the model and thinking the moved agents get (thinking null: Paseo's default) */
  model: string;
  thinking: string | null;
  /** an agent's mode now -> its mode on Claude; "*": any other; none: Paseo's default */
  modes: Record<string, string>;
  /** a daemon's name ("home": Mission's own) -> the Claude accounts its agents may move to; a daemon not named is left */
  to: Record<string, string[]>;
  /** the provider ids that are Codex beside "codex" and a profile whose extends chain leads to it */
  from: string[];
  /** the keys the config file takes when its lead is on Codex (a Claude lead, its thinking, mode, rotation); none: left */
  config?: Record<string, unknown>;
  /** says what it would do, and changes nothing */
  dry: boolean;
}

/** One usage report, as Paseo's listUsageReports gives it: the source, the account's label, the plan and status, when
 *  it was read, and each window with how full it is. */
export interface UsageReport {
  source: string;
  account: string;
  plan: string;
  status: string;
  fetchedAt: string;
  windows: { id: string; usedPct: number | null; resetsAt: string }[];
}

/** What lasts across looks and restarts: the week (its reset), whether the work moved this week, and the agents asked to
 *  move and not yet seen on their new account (id -> when). */
export interface WatchState { reset: string; pending: Record<string, number>; changed: boolean }

/** a report read longer ago than this is stale (the keeper reads fresh every 10 minutes: server/codex-watch.ts
 *  REPORTS_MS, and a minute more for a slow read) */
export const FRESH_MS = 660_000;
/** the reports round the reset date: two dates this close are the same week */
export const SAME_WEEK_MS = 3_600_000;

/** The account's week: its one fresh weekly window, or why there is none. */
export const codexWeek = operation({
  label: "codex-watch.week",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ reports: UsageReport[]; now: number; word: CodexWatchWord }>):
    { kind: "week"; usedPct: number; resetsAt: string } | { kind: "none"; why: string } => {
    const { word, now } = input;
    const windows = input.reports
      .filter((r) => r.source === "codex" && r.account === word.account && (word.plan === "" || r.plan === word.plan) && r.status === "available"
        && Math.abs(now - Date.parse(r.fetchedAt)) < FRESH_MS)
      .flatMap((r) => r.windows)
      .filter((w) => w.id === "weekly" && Date.parse(w.resetsAt) > now && w.usedPct !== null && w.usedPct >= 0 && w.usedPct <= 100);
    const one = windows[0];
    if (windows.length !== 1 || !one || one.usedPct === null) return { kind: "none", why: `no fresh weekly report of ${word.account} (${windows.length} found)` };
    return { kind: "week", usedPct: one.usedPct, resetsAt: one.resetsAt };
  },
});

/** The state for this look: the same week keeps it (a reset date off by less than an hour is the same week); a new
 *  week starts again, not moved, with what is still pending. triggered: the work moves this look. */
export const codexWeekStep = operation({
  label: "codex-watch.step",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ previous: WatchState | null; resetsAt: string; usedPct: number; switchAt: number }>):
    { state: WatchState; triggered: boolean; renewed: boolean } => {
    const was = input.previous;
    const same = was !== null && Math.abs(Date.parse(was.reset) - Date.parse(input.resetsAt)) < SAME_WEEK_MS;
    const state = same ? was : { reset: input.resetsAt, pending: was?.pending ?? {}, changed: false };
    return { state, triggered: state.changed || input.usedPct >= input.switchAt, renewed: !same };
  },
});

/** Whether a provider (its id before "/") is Codex: named in the word's list, "codex", or a profile built on it. */
export const isCodex = operation({
  label: "codex-watch.is-codex",
  depends: { compactFamily },
  run: (d, { input }: Operation.Ctx<{ provider: string; bases: Record<string, string>; from: string[] }>): boolean =>
    input.from.includes(input.provider.split("/")[0] ?? "") || d.compactFamily.run({ input: { provider: input.provider, bases: input.bases } }) === "codex",
});

/** An agent a usage limit stopped longer ago than this is old work: nobody waits for it, and a move would start it. Its
 *  last message counts too: a new title or label is an update, and no work. */
export const STOPPED_MS = 86_400_000;

/** The agents of one daemon to move: on Codex, not closed (its mission ended or is parked, a pending one too), and a
 *  lead, running or starting, stopped on a usage limit within STOPPED_MS, or pending (asked before). A heartbeat chat
 *  (server/heartbeat.ts) stays: it is there to test its own account. confirmed: the pending ones now on
 *  one of the new accounts. */
export const codexSwitches = operation({
  label: "codex-watch.switches",
  depends: { isCodex },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string>; pending: Record<string, number>; to: string[]; from: string[]; now: number }>):
    { targets: PortAgent[]; confirmed: string[] } => {
    const codex = (a: PortAgent): boolean => a.provider !== undefined && d.isCodex.run({ input: { provider: a.provider, bases: input.bases, from: input.from } });
    // The rotation keeper alone checks doer assignments, host grants and permission caps.
    const late = (t: string | undefined): boolean => input.now - Date.parse(t ?? "") < STOPPED_MS;
    const stopped = (a: PortAgent): boolean => LIMIT.test(a.lastError ?? "") && late(a.updatedAt) && late(a.lastUserMessageAt ?? a.updatedAt);
    const targets = input.agents.filter((a) => a.labels.role !== "doer" && a.labels.role !== "heartbeat" && !bornDoer(a.metadata?.mission)
      && codex(a) && a.status !== "closed" && (a.labels.role === "lead" || a.status === "running" || a.status === "initializing" || stopped(a) || a.id in input.pending));
    const confirmed = input.agents.filter((a) => a.id in input.pending && input.to.includes((a.provider ?? "").split("/")[0] ?? "")).map((a) => a.id);
    return { targets, confirmed };
  },
});

/** The % of an account's window one agent is given: an account takes no more agents than its room holds. */
export const PLACE_PCT = 10;
/** A heartbeat that answered longer ago than this proves nothing (one beats every 4 minutes: server/heartbeat.ts). */
export const BEAT_FRESH_MS = 600_000;

/** What the probes prove of one account: "room" (its use is read, and there is some left), "works" (it answered a
 *  heartbeat, its use is not known), "out", or "unproved" (nothing fresh says it can be used). places: how many more
 *  agents it can take now. */
export interface Proof { id: string; state: "room" | "works" | "out" | "unproved"; places: number; why: string }

/**
 * The accounts agents may move to, proved. rooms: how each stands (accounts.ts roomsAt). beats: the last heartbeat of
 * each. busy: how many agents run on each now; they use its room too. An account whose use is not known takes one agent
 * at a time.
 */
export const proveTargets = operation({
  label: "codex-watch.prove",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ rooms: AccountRoom[]; beats: { id: string; ok: boolean | null; at: number }[]; busy: Record<string, number>; switchAt: number; now: number }>): Proof[] =>
    input.rooms.map((r): Proof => {
      const { id } = r, busy = input.busy[id] ?? 0;
      // a failed heartbeat has no reset of its own: its time out moves with each beat, and says nothing
      if (r.out) return { id, state: "out", places: 0, why: r.why + (r.back && !r.why.includes("heartbeat failed") ? ` until ${r.back}` : "") };
      if (r.room !== null) {
        const places = Math.floor((r.room - (100 - input.switchAt)) / PLACE_PCT) - busy;
        return { id, state: "room", places: Math.max(0, places), why: places > 0 ? "has room" : "no free place" };
      }
      const beat = input.beats.find((b) => b.id === id && b.ok === true && input.now - b.at < BEAT_FRESH_MS);
      if (!beat) return { id, state: "unproved", places: 0, why: "no fresh probe" };
      return { id, state: "works", places: busy > 0 ? 0 : 1, why: busy > 0 ? "works, one agent at a time" : "works, its room is not known" };
    }),
});

/** Which account each agent goes to (null: none has a free place, it stays): the account with the most free places
 *  first, one whose use is read before one that only answers. Each agent takes a place, so they spread out. not: the
 *  accounts an agent does not go to now. */
export const assignTargets = operation({
  label: "codex-watch.assign",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ agents: string[]; proofs: Proof[]; not?: Record<string, string[]> }>): Record<string, string | null> => {
    const free = input.proofs.map((p, i) => ({ id: p.id, i, places: p.places, known: p.state === "room" ? 0 : 1 }));
    return Object.fromEntries(input.agents.map((agent) => {
      const best = free.filter((p) => p.places > 0 && !input.not?.[agent]?.includes(p.id)).sort((a, b) => a.known - b.known || b.places - a.places || a.i - b.i)[0];
      if (best) best.places--;
      return [agent, best?.id ?? null];
    }));
  },
});

/** The config file after the switch: its lead on Codex takes the word's keys ("write", the new text); a lead on another
 *  harness, or no keys in the word, is left ("same"); accounts: those new leads start on by the new text; a config with a rotation already, or one that does not read, is
 *  refused (a person reviews it first, as the box timer asked). */
export const codexConfigAfter = operation({
  label: "codex-watch.config",
  depends: { isCodex },
  run: (d, { input }: Operation.Ctx<{ text: string; word: CodexWatchWord; bases: Record<string, string> }>):
    { kind: "same" } | { kind: "write"; text: string; accounts: string[] } | { kind: "refuse"; why: string } => {
    let raw: unknown;
    try { raw = JSON.parse(input.text); } catch { return { kind: "refuse", why: "the config file is not JSON" }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { kind: "refuse", why: "the config file is not an object" };
    const lead: unknown = Reflect.get(raw, "lead");
    const keys = input.word.config;
    if (typeof lead !== "string" || !keys || !d.isCodex.run({ input: { provider: lead, bases: input.bases, from: input.word.from } })) return { kind: "same" };
    if ("rotation" in keys && "rotation" in raw) return { kind: "refuse", why: "the config has a rotation already: review it before the watch writes its own" };
    const next = { ...Object.fromEntries(Object.entries(raw)), ...keys };
    return { kind: "write", text: JSON.stringify(next, null, 2) + "\n", accounts: startAccounts(next) };
  },
});
