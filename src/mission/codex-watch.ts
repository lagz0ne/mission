import { bornDoer } from "../../shared/doer-slots.ts";
// The Codex usage watch (slice 2 of the box jobs, the human 12-21): it replaces the box timer that read one Codex
// account's weekly use each minute and, at the switch point, moved the work to Claude. It reads only what the daemon gives
// (Paseo's usage reports and agents), so it works the same for the agents of a linked host. The keeper is
// server/codex-watch.ts; the word is "codexWatch" in the config (server/core/config.ts codexWatchOf). Every machine fact
// (the account, the switch point, the accounts per host, the model) is in the word, none here.
//
// At the switch point (switchAt, the used % of the week): the config's lead, when it is on Codex, takes the word's
// "config" keys (a Claude lead) once; and the Codex leads (any state but closed) and the running or starting Codex agents of each
// daemon move to that host's Claude account ("to"), queued after a running turn. On reset nothing moves back, as the box
// timer did: a new week only watches again.
import { type Operation, operation } from "@tinkered/core";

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
  /** a daemon's name ("home": Mission's own) -> the Claude account its agents move to; a daemon not named is left */
  to: Record<string, string>;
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

/** The agents of one daemon to move: on Codex, not closed (its mission ended or is parked, a pending one too), and a
 *  lead, running or starting, or pending (asked before);
 *  not one pending already (asked once, as the box timer). confirmed: the pending ones now on the new account. */
export const codexSwitches = operation({
  label: "codex-watch.switches",
  depends: { isCodex },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string>; pending: Record<string, number>; provider: string; from: string[] }>):
    { targets: PortAgent[]; confirmed: string[] } => {
    const codex = (a: PortAgent): boolean => a.provider !== undefined && d.isCodex.run({ input: { provider: a.provider, bases: input.bases, from: input.from } });
    // The rotation keeper alone checks doer assignments, host grants and permission caps.
    const targets = input.agents.filter((a) => a.labels.role !== "doer" && !bornDoer(a.metadata?.mission)
      && codex(a) && a.status !== "closed" && (a.labels.role === "lead" || a.status === "running" || a.status === "initializing" || a.id in input.pending));
    const confirmed = input.agents.filter((a) => a.id in input.pending && (a.provider ?? "").split("/")[0] === input.provider).map((a) => a.id);
    return { targets, confirmed };
  },
});

/** The config file after the switch: its lead on Codex takes the word's keys ("write", the new text); a lead on another
 *  harness, or no keys in the word, is left ("same"); a config with a rotation already, or one that does not read, is
 *  refused (a person reviews it first, as the box timer asked). */
export const codexConfigAfter = operation({
  label: "codex-watch.config",
  depends: { isCodex },
  run: (d, { input }: Operation.Ctx<{ text: string; word: CodexWatchWord; bases: Record<string, string> }>):
    { kind: "same" } | { kind: "write"; text: string } | { kind: "refuse"; why: string } => {
    let raw: unknown;
    try { raw = JSON.parse(input.text); } catch { return { kind: "refuse", why: "the config file is not JSON" }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { kind: "refuse", why: "the config file is not an object" };
    const lead: unknown = Reflect.get(raw, "lead");
    const keys = input.word.config;
    if (typeof lead !== "string" || !keys || !d.isCodex.run({ input: { provider: lead, bases: input.bases, from: input.word.from } })) return { kind: "same" };
    if ("rotation" in keys && "rotation" in raw) return { kind: "refuse", why: "the config has a rotation already: review it before the watch writes its own" };
    return { kind: "write", text: JSON.stringify({ ...Object.fromEntries(Object.entries(raw)), ...keys }, null, 2) + "\n" };
  },
});
