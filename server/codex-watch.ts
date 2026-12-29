// The Codex usage watch (src/mission/codex-watch.ts): beside the rotation and compaction keepers in the lead MCP, it reads
// the weekly use of one Codex account (Paseo's usage reports, read fresh every 10 minutes, looked at each minute), and at the word's switch point it
// moves the Codex work to Claude: the config's Codex lead once, then the Codex leads, and the Codex agents a usage limit
// stopped, of Mission's daemon and each online host linked to it. Each look proves the accounts first and plans from
// that: an agent moves only to an account just proved, and never waits in a queue behind its running turn. It replaces the box timer (slice 2 of the
// box jobs, the human 12-21). Each line is said once: a line said at the last look is not said again. Nothing runs
// without "codexWatch" in the config; with "dry": true it says what it would do and changes nothing.
import { capsule, createScope, operation } from "@tinkered/core";

import { type AccountRoom, type Limit, limitReset, REFUSED, roomsAt, roomyAccounts, turnLimits } from "mission-core/accounts.ts";
import { assignTargets, type CodexWatchWord, codexConfigAfter, codexSwitches, codexWeek, codexWeekStep, type Proof, proveTargets, type UsageReport, type WatchState } from "mission-core/codex-watch.ts";
import type { PaseoPort, PortAgent, PortUsage } from "mission-core/types.ts";

import { beatOutMs } from "../shared/beat-pace.ts";
import { type AccountMemory, accountMemory, weekLine } from "./account-memory.ts";
import type { Probe } from "./probe.ts";
import { roomReadAt, withTokenRoom } from "./token-room.ts";

type WeekIn = { reports: UsageReport[]; now: number; word: CodexWatchWord };
type StepIn = { previous: WatchState | null; resetsAt: string; usedPct: number; switchAt: number };
type SwitchIn = { agents: PortAgent[]; bases: Record<string, string>; pending: Record<string, number>; to: string[]; from: string[]; now: number };
type RoomsIn = { usage: PortUsage[] | null; now: number; limits: Limit[]; ids: string[]; switchAt: number; model: string };
type ProveIn = { rooms: AccountRoom[]; beats: Probe[]; busy: Record<string, number>; switchAt: number; now: number };
type ConfigIn = { text: string; word: CodexWatchWord; bases: Record<string, string> };
const week = operation({ label: "codex-watch.keeper.week", depends: { codexWeek }, run: ({ codexWeek }, { input }: { input: WeekIn }) => codexWeek.run({ input }) });
const step = operation({ label: "codex-watch.keeper.step", depends: { codexWeekStep }, run: ({ codexWeekStep }, { input }: { input: StepIn }) => codexWeekStep.run({ input }) });
const switches = operation({ label: "codex-watch.keeper.switches", depends: { codexSwitches }, run: ({ codexSwitches }, { input }: { input: SwitchIn }) => codexSwitches.run({ input }) });
const after = operation({ label: "codex-watch.keeper.config", depends: { codexConfigAfter }, run: ({ codexConfigAfter }, { input }: { input: ConfigIn }) => codexConfigAfter.run({ input }) });
const limits = operation({ label: "codex-watch.keeper.limits", depends: { turnLimits }, run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input: { ...input, all: true } }) });
const reset = operation({ label: "codex-watch.keeper.reset", depends: { limitReset }, run: ({ limitReset }, { input }: { input: { text: string; at: number } }) => limitReset.run({ input }) });
const rooms = operation({ label: "codex-watch.keeper.rooms", depends: { roomsAt }, run: ({ roomsAt }, { input }: { input: RoomsIn }) => roomsAt.run({ input }) });
const roomy = operation({ label: "codex-watch.keeper.roomy", depends: { roomyAccounts }, run: ({ roomyAccounts }, { input }: { input: { usage: PortUsage[] | null; now: number; switchAt: number } }) => roomyAccounts.run({ input }) });
const prove = operation({ label: "codex-watch.keeper.prove", depends: { proveTargets }, run: ({ proveTargets }, { input }: { input: ProveIn }) => proveTargets.run({ input }) });
const assign = operation({ label: "codex-watch.keeper.assign", depends: { assignTargets }, run: ({ assignTargets }, { input }: { input: { agents: string[]; proofs: Proof[]; not?: Record<string, string[]> } }) => assignTargets.run({ input }) });
const watcher = capsule({ label: "codex-watch", exports: { week, step, switches, after, limits, reset, rooms, roomy, prove, assign } });

export const WATCH_MS = 60_000;
/** how often the accounts' use is read (a fresh read of every account): the looks between take the last read */
export const REPORTS_MS = 600_000;
/** how long one call to a daemon (its reports, agents, accounts, a move) may take before the look gives up on it */
export const CALL_MS = 30_000;
/** a move asked and not seen done after this long is asked again (a move waits for the agent's running turn first) */
export const RETRY_MS = 6 * 3_600_000;
/** how long the routes to the daemons may take to open (more than a connect and one host's route) */
export const PORTS_MS = 45_000;
/** a line said at each look is said again after this long (a blocked watch is not silent for the week) */
export const SAY_AGAIN_MS = 3_600_000;
/** how long close waits for a look in flight */
export const CLOSE_MS = 10_000;
/** the first prompt of a moved agent on Claude: the box timer's words */
export const HANDOFF = "Weekly Codex limit handoff. Retain the same role and mission. Continue only work left unfinished by the preceding turn, respecting all approval and pause requirements. If idle or finished, reply READY only and wait.";

/** What the watch needs of a daemon: its agents, its accounts on, its providers' bases and usage, its queues, and a move. */
export type CodexWatchPort = Pick<PaseoPort, "agents" | "providers" | "providerBases" | "queued" | "switching" | "messageStands" | "movesOnce" | "switchProvider" | "usage" | "rotationProfiles" | "timeline">;

export interface KeepCodexWatch {
  /** the word, read at each look ("codexWatch" in the config); none: the watch does nothing */
  word: () => CodexWatchWord | undefined;
  /** Paseo's usage reports, read fresh (server/lead-mcp.ts: listUsageReports on Mission's daemon) */
  reports: () => Promise<UsageReport[]>;
  /** Mission's daemon ("home") first, then each online host linked to it, as the other keepers have them */
  ports: () => Promise<{ ports: ({ name: string; id?: string; port: CodexWatchPort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  /** a host's last probes, by its id (server/probe.ts): the heartbeats prove an account that reads no usage, or put it out */
  probes?: (host: string) => Probe[];
  /** the app's readings of the token accounts (server/token-room.ts) */
  probeFile?: string;
  /** what the watch and the rotation know together (server/account-memory.ts); none: the watch's own */
  memory?: AccountMemory;
  /** the config file: read, write (whole), and keep a copy of it under a name before the write */
  config: { read: () => string; write: (text: string, was: string) => void | Promise<void>; keep: (name: string, text: string) => void };
  /** what lasts across looks and restarts */
  state: { read: () => WatchState | null; write: (state: WatchState) => void };
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
  /** the time limit of each call (CALL_MS) */
  callMs?: number;
}

/** The promise, or an error after ms (a move cut off this way may have been sent). */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let stop: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_r, no) => { stop = setTimeout(() => no(new Error(what + " took longer than " + Math.round(ms / 1000) + " s")), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(stop));
}

/** Paseo's usage reports (listUsageReports' reports) in the watch's words; a report it cannot read has empty fields. */
export function usageReportsOf(reports: unknown): UsageReport[] {
  const text = (o: unknown, k: string): string => { const v: unknown = o && typeof o === "object" ? Reflect.get(o, k) : undefined; return typeof v === "string" ? v : ""; };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return list(reports).map((r) => {
    const report: unknown = r && typeof r === "object" ? Reflect.get(r, "report") : undefined;
    const account: unknown = r && typeof r === "object" ? Reflect.get(r, "account") : undefined;
    const windows = list(report && typeof report === "object" ? Reflect.get(report, "windows") : undefined).map((w) => {
      const used: unknown = w && typeof w === "object" ? Reflect.get(w, "usedPct") : undefined;
      return { id: text(w, "id"), usedPct: typeof used === "number" && Number.isFinite(used) ? used : null, resetsAt: text(w, "resetsAt") };
    });
    return { source: text(r, "sourceId"), account: text(account, "label"), plan: text(report, "planLabel"), status: text(report, "status"), fetchedAt: text(r, "fetchedAt"), windows };
  });
}

const openWatch = (p: ReturnType<typeof watcher>) => createScope({ capsules: [p] }).ready;

/** Starts the watch; look: one look now (the tests call it). close: no more looks, once the look in flight has ended, or
 *  waitMs passed. */
export function keepCodexWatch(o: KeepCodexWatch): { look: () => Promise<void>; close: (waitMs?: number) => Promise<void> } {
  const now = o.now ?? Date.now;
  const callMs = o.callMs ?? CALL_MS;
  const memory = o.memory ?? accountMemory(now);
  const err = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  // the lines said at the last look, and when: one said again is not said (a host that stays off, a dry run, a stale
  // report) until SAY_AGAIN_MS has passed, so a state that blocks the watch (a refused config) is said each hour
  let last = new Map<string, number>();
  let closed = false;
  // the last read of the accounts' use, and when: read again REPORTS_MS after it; a read that fails is not kept
  let read: { at: number; reports: UsageReport[] } | null = null;
  const reportsNow = async (): Promise<UsageReport[]> => {
    // half a look early, so the tenth look reads, not the eleventh (its time comes a few ms after the tick)
    if (read && now() - read.at < REPORTS_MS - (o.everyMs ?? WATCH_MS) / 2) return read.reports;
    const at = now();
    read = { at, reports: await within(o.reports(), callMs, "the usage read") };
    return read.reports;
  };
  // the accounts of one daemon, proved now: its usage read, the token accounts' readings, the heartbeats, and the turns
  // that stopped on a limit. A read that fails proves nothing: its accounts are unproved, not free
  const proofsOf = async (live: Awaited<ReturnType<typeof openWatch>>, p: ReturnType<typeof watcher>, key: string, port: CodexWatchPort, ids: string[], agents: PortAgent[], switchAt: number, model: string): Promise<Proof[]> => {
    const file = o.probeFile ?? "", at = now();
    const [reported, profiles] = await Promise.all([
      port.usage ? within(port.usage(), callMs, "the usage of its accounts").catch(() => null) : null,
      file && port.rotationProfiles ? within(port.rotationProfiles(ids), callMs, "its profiles").catch(() => null) : undefined,
    ]);
    // the profiles say which sign-in a name is: without them a reading may be another sign-in's
    const usage = profiles === null ? null : profiles ? await withTokenRoom(file, profiles.keys, reported, at) : reported;
    const beats = (o.probes?.(key) ?? []).filter((b) => b.by === "heartbeat");
    const failed = beats.filter((b) => b.ok === false && b.at + beatOutMs(REFUSED.test(b.why)) > at).map((b) => ({ id: b.id, until: b.at + beatOutMs(REFUSED.test(b.why)), why: `heartbeat failed: ${b.why}` }));
    // kept until the reset, with those the rotation saw: the agent that hit one moves away and its error goes
    const roomy = roomReadAt(live.run(p.roomy, { input: { usage, now: at, switchAt } }), usage, reported, at);
    const found = memory.limits(key, await memory.news(key, port, live.run(p.limits, { input: { agents, now: at } }), (said) => live.run(p.reset, { input: said }), agents, callMs), ids, undefined, [...roomy, ...beats.filter((b) => b.ok === true).map((b) => ({ ...b, turn: true }))],
      (id, refused) => o.say?.(`codex watch: ${id} on ${key} ${refused ? "works again after its login was refused" : "has room: the limit kept from before this controller started is dropped"}`),
      (id) => o.say?.(`codex watch: ${weekLine(id, key, agents, at)}`));
    const list = live.run(p.rooms, { input: { usage, now: at, limits: [...found, ...failed, ...memory.full(key, usage, switchAt, true, at)], ids, switchAt, model } });
    const busy: Record<string, number> = {};
    for (const a of agents) {
      const id = (a.provider ?? "").split("/")[0] ?? "";
      if (a.labels.role !== "heartbeat" && (a.status === "running" || a.status === "initializing")) busy[id] = (busy[id] ?? 0) + 1;
    }
    return live.run(p.prove, { input: { rooms: list, beats, busy, switchAt, now: at } });
  };
  const lookWith = async (word: CodexWatchWord, tell: (line: string) => void): Promise<void> => {
    const p = watcher({});
    const live = await openWatch(p);
    const dry = word.dry ? " (dry run)" : "";
    try {
      const w = live.run(p.week, { input: { reports: await reportsNow(), now: now(), word } });
      // a read with no week in it (an error report, none of the account's) is not kept: the next look reads again
      if (w.kind === "none") { read = null; tell(`codex watch: ${w.why}`); return; }
      const previous = o.state.read();
      const s = live.run(p.step, { input: { previous, resetsAt: w.resetsAt, usedPct: w.usedPct, switchAt: word.switchAt } });
      const state = s.state;
      const save = (): void => { if (!word.dry) o.state.write(state); };
      if (s.renewed && previous && !word.dry) {
        save();
        tell(`codex watch: a new week (resets ${w.resetsAt}): watching again; nothing moves back`);
      }
      if (!s.triggered && !word.dry) return;
      // a dry run says each look whether it would watch or switch, as the box timer printed it
      const verdict = word.dry ? (s.triggered ? "switch" : "watch") : "the Codex work moves to Claude";
      if (word.dry || !state.changed) tell(`codex watch${dry}: Codex weekly ${w.usedPct}% of ${word.switchAt}% (resets ${w.resetsAt}): ${verdict}`);
      // the config waits for its account at this look; the agents do not
      let held = false;
      // one daemon: its Claude account on, then (home, once a week) the config, then its agents
      const host = async (name: string, key: string, port: CodexWatchPort, list: string[]): Promise<void> => {
        // a failed read of the bases fails the look: read as none, a Codex profile lead would look like Claude, and the
        // config would be left for the whole week
        const [on, agents, bases] = await within(Promise.all([port.providers ? port.providers() : Promise.resolve<string[]>([]), port.agents("all"), port.providerBases ? port.providerBases() : Promise.resolve({})]), callMs, "the read of its agents and accounts");
        const ids = list.filter((id) => on.includes(id));
        if (ids.length === 0) throw new Error(`its account ${list.join(", ")} is off or missing`);
        const was = !state.changed && name === "home" ? o.config.read() : "";
        const first = was ? live.run(p.after, { input: { text: was, word, bases } }) : null;
        // the accounts the config will name are proved too: no agent moves there by that
        const names = first?.kind === "write" ? first.accounts : [];
        const plan = live.run(p.switches, { input: { agents, bases, pending: state.pending, to: list, from: word.from, now: now() } });
        const proved = await proofsOf(live, p, key, port, [...new Set([...ids, ...names.filter((id) => on.includes(id))])], agents, word.switchAt, word.model);
        const proofs = proved.filter((x) => ids.includes(x.id));
        tell(`codex watch${dry}: ${name}: probe: ${proved.map((x) => `${x.id} ${x.state === "room" || x.state === "works" ? "" : x.state + ", "}${x.why}`).join("; ")}`);
        // asked already: not again until RETRY_MS has passed, the agent is still on Codex, and nothing waits in its queue
        const waiting = async (id: string): Promise<boolean> => {
          const ask = port.switching ?? port.queued;
          return ask ? within(ask(id), callMs, "the read of its queue") : false;
        };
        const asked = async (id: string): Promise<boolean> => {
          if (!(id in state.pending)) return false;
          if (now() - (state.pending[id] ?? 0) < RETRY_MS) return true;
          // a queue that does not read now may hold the move: that agent waits, the others go on
          return waiting(id).catch((e: unknown) => { tell(`codex watch${dry}: ${name}: agent ${id.slice(0, 8)} waits: ${err(e)}`); return true; });
        };
        // a running turn goes on; its agent is planned when it ends. The leads first; what was asked keeps its place
        const sent: PortAgent[] = [], ready: PortAgent[] = [], runs: PortAgent[] = [], not: Record<string, string[]> = {};
        for (const a of plan.targets) {
          if (await asked(a.id)) { sent.push(a); continue; }
          if (a.status === "running" || a.status === "initializing") { runs.push(a); continue; }
          // one the rotation moved, or told to go on, stays: it takes no place from the others
          const h = memory.held("Codex watch", key, a);
          if (h.why) tell(`codex watch${dry}: ${name}: agent ${a.id.slice(0, 8)} is left: ${h.why}`);
          else { ready.push(a); not[a.id] = h.not; }
        }
        ready.sort((a, b) => Number(b.labels.role === "lead") - Number(a.labels.role === "lead"));
        // a move that still waits on the daemon keeps its place; one that failed holds none from the others
        const waits = await Promise.all(sent.map((a) => waiting(a.id).catch(() => false)));
        const goes = live.run(p.assign, { input: { agents: [...sent.filter((_, i) => waits[i]), ...ready].map((a) => a.id), proofs, not } });
        const moves = ready.flatMap((a) => (goes[a.id] ? [{ a, to: goes[a.id] ?? "" }] : [])), stays = ready.filter((a) => !goes[a.id]);
        const short = (l: PortAgent[]): string => l.map((a) => a.id.slice(0, 8)).join(" ");
        const starts = proved.some((x) => names.includes(x.id) && x.places > 0);
        if (word.dry) {
          tell(`codex watch (dry run): ${name}: ${s.triggered ? "would move" : "at the switch point would move"} ${moves.length} Codex agents${moves.length ? ": " + moves.map((m) => `${m.a.id.slice(0, 8)} to ${m.to}`).join(", ") : ""}`
            + `${runs.length ? `; planned when the turn ends: ${short(runs)}` : ""}${stays.length ? `; stays, no account is proved: ${short(stays)}` : ""}`);
          if (first) tell(`codex watch (dry run): the config: ${first.kind === "write" ? (starts ? "its Codex lead would take the word's config keys" : `its Codex lead would stay: no account is proved to have room for new leads (${names.join(", ")})`) : first.kind === "refuse" ? "refused: " + first.why : "left (its lead is not on Codex)"}`);
          return;
        }
        if (first?.kind === "write" && !starts) {
          // new leads start on the accounts the config names: not when each is empty, or nothing proves it. A later look writes it
          held = true;
          tell(`codex watch: ${name}: the config's Codex lead stays: no account is proved to have room for new leads (${names.join(", ")})`);
        } else if (!state.changed && !held) {
          if (!first) throw new Error("waits for home to move first");
          if (first.kind === "refuse") throw new Error(first.why);
          if (first.kind === "write") {
            const text = o.config.read();
            // a person or a tool wrote it meanwhile: not over their change (the next look reads it again)
            if (text !== was) throw new Error("the config file changed during the look");
            o.config.keep("config-before-" + String(Date.parse(state.reset)), text);
            await o.config.write(first.text, text);
            tell(`codex watch: the config's Codex lead took the word's config keys (the file before is kept as config-before-${Date.parse(state.reset)})`);
          }
          state.changed = true;
          save();
        }
        for (const id of plan.confirmed) {
          state.pending = Object.fromEntries(Object.entries(state.pending).filter(([k]) => k !== id));
          save();
          tell(`codex watch: ${name}: agent ${id.slice(0, 8)} is on its new account now (confirmed)`);
        }
        if (stays.length) tell(`codex watch: ${name}: no account is proved to have a free place; on Codex still: ${short(stays)}`);
        const swap = port.switchProvider;
        if (!swap) throw new Error("this daemon cannot move an agent");
        for (const { a, to: provider } of moves) {
          let asks = false;
          const mode = word.modes[a.mode ?? ""] ?? word.modes["*"] ?? null;
          try {
            const left = await within(memory.move("Codex watch", key, port, a, provider, async (_event, dispatch) => {
              // pending before the call: a move that fails or is cut off may still be queued on the daemon (the link gives
              // no clear refusal), so it is asked again only after RETRY_MS, never at the next look
              asks = true;
              state.pending = { ...state.pending, [a.id]: now() };
              save();
              // by its id the rotation knows it again when it fails inside the daemon (server/rotation.ts)
              await dispatch({ model: word.model, mode, thinking: word.thinking, text: HANDOFF });
            }, true), callMs, "the move");
            if (left) tell(`codex watch: ${name}: agent ${a.id.slice(0, 8)} is left: ${left}`);
            else tell(`codex watch: ${name}: agent ${a.id.slice(0, 8)} (${a.labels.role === "lead" ? "lead" : a.status}) moves to ${provider}/${word.model}`);
          } catch (e) { tell(`codex watch: ${name}: agent ${a.id.slice(0, 8)} not moved${asks ? ` (asked again in ${RETRY_MS / 3_600_000} h)` : ""}: ${err(e)}`); }
        }
      };
      // the routes have 10 s to connect and 20 s for each host (server/lead-mcp.ts); routes that open too late are closed
      const opening = o.ports();
      const { ports, close } = await within(opening, PORTS_MS, "the routes to the daemons").catch((e: unknown) => {
        void opening.then((r) => r.close()).catch(() => {});
        throw e;
      });
      try {
        for (const one of ports) {
          if ("error" in one) { tell(`codex watch: ${one.name}: ${one.error}`); continue; }
          const list = word.to[one.name];
          if (!list) continue;
          try { await host(one.name, one.id ?? one.name, one.port, list); } catch (e) { tell(`codex watch${dry}: ${one.name}: ${err(e)}`); }
        }
      } finally { await close().catch(() => {}); }
    } finally { await live.close(); }
  };
  const lookOnce = async (): Promise<void> => {
    const lines: string[] = [];
    try {
      const word = o.word();
      if (closed || !word) return;
      await lookWith(word, (l) => { lines.push(l); });
    } catch (e) { lines.push(`codex watch: ${err(e)}`); }
    finally {
      const at = now();
      const next = new Map<string, number>();
      for (const l of lines) {
        const was = last.get(l);
        if (was === undefined || at - was >= SAY_AGAIN_MS) { o.say?.(l); next.set(l, at); } else next.set(l, was);
      }
      last = next;
    }
  };
  let busy: Promise<void> | null = null, timer: ReturnType<typeof setInterval> | undefined;
  // one look at a time
  const look = (): Promise<void> => (busy ??= lookOnce().finally(() => { busy = null; }));
  if ((o.everyMs ?? WATCH_MS) > 0) {
    const t = setInterval(() => { void look(); }, o.everyMs ?? WATCH_MS);
    const unref: unknown = Reflect.get(Object(t), "unref");
    if (typeof unref === "function") unref.call(t);
    timer = t;
  }
  return {
    look,
    close: async (waitMs = CLOSE_MS) => {
      closed = true;
      clearInterval(timer);
      if (!busy) return;
      let stop: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([busy.catch(() => {}), new Promise<void>((r) => { stop = setTimeout(r, waitMs); })]);
      clearTimeout(stop);
    },
  };
}
