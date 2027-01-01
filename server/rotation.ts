import { bornDoer, bornHand } from "../shared/doer-slots.ts";
import { Asked, didNotGo, goStop, JOB, jobAtLimit, missedDoers, named, observeRecovery, ofMission, reads, recover, releaseRecovery, resting, resumesOnly, standing, Stays, stoppedOnAccount, takeBack, Unplaced, unsafe } from "./doer-heal.ts";
import { interrupter, type MoveStore } from "./interrupt.ts";
import { PROFILES_MS, roomReadAt, within, withTokenRoom } from "./token-room.ts";
// The rotation keeper (mission/account-auto-rotation): beside the lead MCP, it looks at the accounts and the leads of
// Mission's daemon and of each online host linked to it every minute (each daemon has its own accounts), and moves a lead whose account is out to the account with the most room
// (src/mission/accounts.ts planMoves). A move waits for the lead's running turn (Paseo's switchAgentProvider, queued): a
// lead is moved inside a turn only when the config's rotationStrategy says so (server/interrupt.ts). A move asked for is not asked again while the lead is still on the account it was
// asked to leave (the switch waits for the turn's end; a second ask would send its prompt twice), for 6 h at most: a
// switch that Paseo dropped is asked again then. The lead is read again right before its move, and what was asked is
// shared with the Codex watch (server/account-memory.ts): two keepers never move one lead twice, nor to and fro. A turn that stopped on Claude's usage limit puts its account out until
// the reset its text says (kept in the memory: the lead moves away and its error goes); when that reset passes, a lead that still
// waits on it is told to go on (src/mission/accounts.ts planResumes), once each 10 min at most. One whose login was refused
// is told once, when a turn or a heartbeat was answered there.
import { beatOutMs, PROBE_OUT_MS } from "../shared/beat-pace.ts";
import { limitCounts, modelNow, readsUsed } from "../shared/model-window.ts";
import { providerFamily, unproven } from "../shared/provider-mode.ts";
import { createHash } from "node:crypto";
import { capsule, createScope, operation } from "@tinkered/core";

import { accountRooms, cleanTurns, LIMIT, type Limit, limitReset, MODEL_LIMIT, type Move, planMoves, planResumes, REFUSED, REFUSED_NEW_MS, type Resume, roomyAccounts, turnLimits } from "mission-core/accounts.ts";
import { cfg } from "mission-core/deps.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "mission-core/types.ts";

import { type AccountMemory, accountMemory, type Broke, GO_ONS, type Good, ON_ITS_WAY, TOLD_MS, weekLine } from "./account-memory.ts";
import { probeWord } from "./heartbeat.ts";
import { type Probe, probesOf } from "./probe.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";
import { type HostTerm, sharesCheckout } from "./same-tree.ts";
import type { ToolsWatch } from "./tools-came.ts";

const moves = operation({
  label: "rotation.moves",
  depends: { planMoves },
  run: ({ planMoves }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits: Limit[]; bases?: Record<string, string>; modes?: Record<string, string[]> | null; not?: Record<string, string[]>; answered?: readonly string[]; held?: (lead: string, why: string) => void } }) => planMoves.run({ input }),
});
const resumes = operation({
  label: "rotation.resumes",
  depends: { planResumes },
  run: ({ planResumes }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits: Limit[]; worked: { id: string; at: number }[] } }) => planResumes.run({ input }),
});
const limits = operation({
  label: "rotation.limits",
  depends: { turnLimits },
  run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input: { ...input, all: true } }),
});
const roomList = operation({
  label: "rotation.rooms",
  depends: { accountRooms },
  run: ({ accountRooms }, { input }: { input: { usage: PortUsage[] | null; now: number; limits: Limit[]; ids?: string[]; model?: string | null } }) => accountRooms.run({ input }),
});
const roomy = operation({
  label: "rotation.roomy",
  depends: { roomyAccounts },
  run: ({ roomyAccounts }, { input }: { input: { usage: PortUsage[] | null; now: number; switchAt: number } }) => roomyAccounts.run({ input }),
});
const clean = operation({
  label: "rotation.clean",
  depends: { cleanTurns },
  run: ({ cleanTurns }, { input }: { input: { agents: PortAgent[] } }) => cleanTurns.run({ input }),
});
const reset = operation({
  label: "rotation.reset",
  depends: { limitReset },
  run: ({ limitReset }, { input }: { input: { text: string; at: number } }) => limitReset.run({ input }),
});
const rotation = capsule({ label: "rotation", config: { cfg }, exports: { moves, resumes, limits, reset, roomList, roomy, clean } });

export const ROTATION_MS = 60_000;
/** how long a failed heartbeat keeps its account out (src/mission/accounts.ts) */
export { PROBE_OUT_MS };

export interface KeepAccounts {
  probeFile?: string;
  /** the config, or how to read it: read at each look, so a change to the file (Engines in the app) needs no restart */
  cfg: Config | (() => Config);
  /** the ports for one look: Mission's daemon and each online host linked to it, by name; close closes them all */
  /** a host whose route did not open has error in place of port: the keeper says it, and the others go on */
  /** id: what the host is, kept across looks (its serverId; none: its name): the limits the keeper saw are kept by it */
  ports: () => Promise<{ listed?: boolean; ports: ({ name: string; id?: string; port: PaseoPort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  /** a lead this controller holds (its mission has a ledger here); none: every lead. A lead of another controller on a
   *  linked host is not moved. */
  ours?: (lead: PortAgent) => boolean;
  waits?: (snapshot: Record<string, number | "unknown">) => void;
  /** each look at a host whose usage read: its accounts' probes (server/probe.ts), by the host's id */
  /** the accounts a host's heartbeat found out (server/heartbeat.ts), by the host's id: out for rolling as a limit is */
  outs?: (host: string) => { id: string; at: number; why: string }[];
  /** the accounts a host's heartbeat got an answer from, and when: a limit kept from before a restart goes on one */
  beats?: (host: string) => { id: string; at: number }[];
  probes?: (host: string, list: Probe[]) => void;
  /** more accounts to probe, by the host's name (the Codex watch's); the rotation itself never uses them */
  also?: () => Record<string, string[]>;
  /** what the rotation and the Codex watch know together (server/account-memory.ts); none: the rotation's own */
  memory?: AccountMemory;
  /** where a move that stops a running turn is kept while it is under way (server/interrupt.ts), for rotationStrategy.running
   *  "interrupt"; none: every move waits for the turn's end */
  moves?: MoveStore;
  /** did an agent's tools come after its account changed (server/tools-came.ts) */
  tools?: Pick<ToolsWatch, "look">;
  /** a terminal on a linked host, to compare the folders of doers there; none: a doer there beside another stays */
  term?: HostTerm;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** How many reasons are kept of one doer: a longer list drops its oldest, which is said again when it comes back. */
const SAID_MOST = 20;
/** The text of a fault with its numbers and ids out: one that changes only in these is the same reason. */
const sameFault = (text: string): string => text.replace(/[0-9a-f-]*\d[0-9a-f-]*/gi, "#").slice(0, 200);
const STANDS = "has a move in its queue that failed and could not be taken out: nothing is sent to it, as its next message would try that move again";
const shown = (at: number): string => new Date(at).toISOString().slice(0, 16) + "Z";
/** What is said of a move that failed inside Paseo: a line for each try. */
const notOpen = (to: string, was: Broke | undefined): string => `Paseo could not open it on ${to}${was && was.n > 1 ? ` (${was.n} times in a row)` : ""}${was ? `: ${to} is not tried again before ${shown(was.until)}` : ""}`;
const wordsOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** Why an agent with a failed switch is held: it did not come out of the queue, or the queue does not read. */
const standsBy = (e: unknown): string => (/^Failed to list/.test(wordsOf(e)) ? "is held: its queue does not read, and a move that failed may stand there" : STANDS);

const running = (a: PortAgent): boolean => a.status === "running" || a.status === "initializing";
/** How long a look waits for the modes of each account, all at once; past it that account's list is not known, and no lead moves to it as another kind. */
const MODES_MS = 5000;
/** Starts the keeper; no rotation in the config: it does nothing. look: one look now (the tests call it). */
export function keepAccounts(o: KeepAccounts): { look: () => Promise<Move[]>; close: () => void } {
  const now = o.now ?? Date.now;
  const ours = o.ours ?? (() => true);
  // the config of this look; a file that does not read keeps the last one that did, and says why
  let cfg: Config | null = typeof o.cfg === "function" ? null : o.cfg;
  const read = (): Config | null => {
    if (typeof o.cfg !== "function") return o.cfg;
    try { cfg = o.cfg(); } catch (e) { o.say?.(`accounts: ${e instanceof Error ? e.message : String(e)}; the last config stays`); }
    return cfg;
  };
  // a host plans with only the accounts it has: a profile of another host is not there to move to
  const here = (c: Config, have: string[] | null): Config => (!c.rotation || !have ? c
    : { ...c, rotation: { ...c.rotation, accounts: c.rotation.accounts.filter((a) => have.includes(a)), fallback: c.rotation.fallback?.filter((a) => have.includes(a)) } });
  // the accounts a lead can be on: the rotation's and its fallback's
  const every = (c: Config): string[] => [...(c.rotation?.accounts ?? []), ...(c.rotation?.fallback ?? [])];
  const memory = o.memory ?? accountMemory(now);
  const mover = o.moves ? interrupter(o.moves, now, undefined, memory.personOpen) : null;
  // why a planned move was not sent, as last said: said once, until it changes or the lead has no move planned
  const left = new Map<string, string>();
  // why a doer on an account that is out was not moved: each reason once, until it is on another account or its own has room
  // again. All of them, as two that take turns would each be new at every look; the last SAID_MOST, by the agent's host and id
  const told = new Map<string, { on: string; name: string; said: string[] }>();
  // whether a doer shares its checkout with one of these, as last asked: a host is asked by a terminal, not at each look
  const trees = new Map<string, { at: number; near: Promise<PortAgent | undefined> }>();
  const sharesTree = (name: string, key: string, port: PaseoPort) => (x: PortAgent, others: readonly PortAgent[]): Promise<PortAgent | undefined> => {
    for (const [k, t] of trees) if (now() - t.at >= TOLD_MS) trees.delete(k);
    const mark = JSON.stringify([key, ...[x, ...others].map((a) => [a.id, a.cwd, a.workspaceId])]), had = trees.get(mark);
    if (had) return had.near;
    const near = sharesCheckout({ x, others, port, far: key === "home" ? null : { id: key, name } }, o.term);
    trees.set(mark, { at: now(), near });
    return near;
  };
  // the accounts a turn found out, until their reset, as the memory keeps them
  const outOn = (name: string, key: string, found: Limit[], accounts: string[], good: Good[], agents: PortAgent[], reads: (id: string) => boolean): Limit[] =>
    memory.limits(key, found, accounts, (l) => o.say?.(l.model !== undefined ? `accounts: ${l.id} on ${name} hit its ${l.model} limit: out for agents on that model until ${new Date(l.until).toISOString()}` : l.refused === undefined ? `accounts: ${l.id} on ${name} hit its usage limit: out until ${new Date(l.until).toISOString()}`
      : `accounts: ${l.id} on ${name}: its login is refused: out until a turn works there again${reads(l.id) ? ", or its usage reads after 30 minutes (24 hours when that did not hold before)" : ""}`),
      good, (id, refused) => o.say?.(refused ? `accounts: ${id} on ${name} works again after its login was refused` : `accounts: ${id} on ${name} has room: the limit kept from before this controller started is dropped`),
      (id) => o.say?.(`accounts: ${weekLine(id, name, agents, now())}`));
  // the turns that worked on these accounts, each after its time: the model answered (a turn that was stopped, or whose
  // runtime closed, ends with no error too). In one that still runs, a call or a thought is an answer too
  const answers = async (port: PaseoPort, turns: { agent: string; id: string; at: number; last: number; runs?: true }[], after: { id: string; at: number }[]): Promise<Good[]> => {
    const was = new Map<string, number>(), found: Good[] = [];
    for (const r of after) was.set(r.id, Math.max(r.at, was.get(r.id) ?? 0));
    for (const t of turns) {
      const since = was.get(t.id) ?? Infinity;
      if (!(t.last > since) || found.some((g) => g.id === t.id)) continue;
      const items = (await port.timeline?.(t.agent, 8).catch(() => null))?.entries;
      const at = Math.max(0, ...(items ?? []).filter((i) => !i.error && (i.type === "assistant_message" || (t.runs && (i.type === "tool_call" || i.type === "reasoning"))))
        .map((i) => Date.parse(i.at)).filter((x) => x >= t.at));
      if (at > since) found.push({ id: t.id, at, turn: true });
    }
    return found;
  };
  /** The accounts whose login was refused, and when: also by what was just seen, and those that only a reading showed to work since. */
  const refusals = (key: string, seen: Limit[]): { id: string; at: number }[] => [...memory.refused(key), ...memory.worked(key).filter((w) => w.reads), ...seen.flatMap((l) => (l.refused === undefined ? [] : [{ id: l.id, at: l.refused }]))];
  // The agents to plan, with the limits that hold for them. A refusal just seen may be its agent's own, and the turns that
  // run there show it: one that is refused too fails at its next call, and one that is not goes on. So a turn that runs is
  // not moved for a refusal alone in its first TOLD_MS; nor is anybody moved to that account
  const sides = (leads: PortAgent[], limits: Limit[], not: Record<string, string[]>): { leads: PortAgent[]; limits: Limit[]; not: Record<string, string[]> }[] => {
    const young = limits.filter((l) => l.refused !== undefined && l.refused + TOLD_MS > now());
    if (young.length === 0) return [{ leads, limits, not }];
    const run = leads.filter(running), away = (a: PortAgent): string[] => young.map((l) => l.id).filter((id) => id !== a.provider);
    return [{ leads: leads.filter((a) => !running(a)), limits, not },
      { leads: run, limits: limits.filter((l) => !young.includes(l)), not: Object.fromEntries(run.map((a) => [a.id, [...(not[a.id] ?? []), ...away(a)]])) }];
  };
  // the hosts whose accounts' bases did not read at the last look, while the strategy needs them
  const blind = new Set<string>();
  // the kept readings whose word was said, as the reason that a lead stays
  const stale = new Set<string>();
  // the fields of the strategy that do not read, as last said
  let unread = "";
  let busy: Promise<Move[]> | null = null, timer: ReturnType<typeof setInterval> | undefined;
  const lookAt = async (routes: Awaited<ReturnType<KeepAccounts["ports"]>>["ports"], now0: Config, name: string, key: string, port: PaseoPort, waits: Record<string, number | "unknown">): Promise<Move[]> => {
    const swap = port.switchProvider;
    if (!swap) { o.say?.(`accounts: ${name} gives no switch: no rotation there`); return []; }
    // first the moves under way: a turn this controller stopped goes on, also when the strategy or the rotation changed since
    const halfway = async (): Promise<void> => {
      const rows = mover?.under(key).length ? await port.agents("all") : [];
      await mover?.settle(port, key, (x, s) => {
        const who = `accounts: ${x.role} ${x.id.slice(0, 7)} (${x.key}) on ${name}`, mark = "move\n" + key + "\n" + x.id;
        if (s.kind === "wait") { if (s.why && left.get(mark) !== s.why) { left.set(mark, s.why); o.say?.(`${who} waits in its move to ${x.to}: ${s.why}`); } return; }
        left.delete(mark);
        if (s.kind === "sent" && s.why) o.say?.(`${who} moves to ${x.to} after its turn: ${s.why}`);
        if (s.kind === "moved") o.say?.(`${who} is on ${x.to}: its move is done`);
        if (s.kind === "left") o.say?.(`${who} is left: ${s.why}`);
        if (s.failed) memory.didNotGo(key, x.id, x.to);
        if (s.kind === "stayed") o.say?.(`${who} goes on on ${x.from}: ${s.failed ? notOpen(x.to, memory.broke(key, x.id).find((b) => b.to === x.to)) : s.why}`);
        if (s.kind === "moved") memory.came(key, { id: x.id, provider: x.to });
        const a = rows.find((r) => r.id === x.id);
        if (x.role === "doer" && a && s.kind !== "moved" && s.kind !== "sent") void releaseRecovery(now0, a, x.event).catch(() => {});
        if (s.failed && x.role === "doer" && a) didNotGo(now0, key, a, x, now());
      }, (x) => standing(now0, routes, key, x.id));
    };
    await halfway();
    if (!now0.rotation) return [];
    const mid = mover?.under(key) ?? [];
    const policy = (c: Config) => JSON.stringify([c.ledgerDir, c.projects, c.rotation, c.rotationStrategy, c.doerModes]);
    const approved = policy(now0), asked = now();
    const [reported, agents, have] = await Promise.all([port.usage?.().catch(e => { o.say?.(`accounts: ${name}: ${e instanceof Error ? e.message : String(e)}`); return null; }) ?? null, port.agents("all"), port.providers?.() ?? null]);
    // agents("all") returns every page or throws. Archived agents are normally omitted.
    memory.forgetWarnings(key, new Set(agents.filter(a => a.status !== "archived").map(a => a.id)));
    o.tools?.look(key, name, agents, asked);
    const once = (a: PortAgent, line: string, reason = line): void => {
      const mark = key + "\n" + a.id, on = a.provider ?? "", was = told.get(mark), said = was?.on === on ? was.said : [];
      if (said.includes(reason)) return;
      told.set(mark, { on, name, said: [...said, reason].slice(-SAID_MOST) });
      o.say?.(line);
    };
    // an agent that is gone, or is no lead or doer any more, needs no memory
    for (const mark of told.keys()) if (mark.startsWith(key + "\n") && !agents.some((a) => mark === key + "\n" + a.id && ["lead", "doer", "reviewer"].includes(a.labels.role ?? ""))) told.delete(mark);
    // it reads a file by the labels: a fault in it is that one agent's
    const mine = (a: PortAgent): boolean => {
      try { return ours(a); }
      catch { once(a, `accounts: ${a.labels.role} ${a.id.slice(0, 7)} on ${name} is not looked at: the ledger that its labels name does not read`); return false; }
    };
    // its labels first: what follows makes a path of them. One with none is no lead of a mission
    const readable = (a: PortAgent): boolean => {
      if (ofMission(a)) return true;
      if (a.labels.project && a.labels.mission) once(a, `accounts: lead ${a.id.slice(0, 7)} on ${name} is not looked at: its labels do not name a mission`);
      return false;
    };
    // a switch that failed inside the daemon stands first in the queue: it goes before anything is planned or sent. What waited behind
    // it goes on then, as nothing else sets it off. Gives whether the agent may be planned in this look
    const cleared = async (a: PortAgent, takeOut: () => Promise<string>): Promise<boolean> => {
      const who = `accounts: ${a.labels.role} ${a.id.slice(0, 7)} (${a.labels.project}/${a.labels.mission}) on ${name}`, was = memory.came(key, a);
      if (was) o.say?.(`${who} is on ${a.provider} now: Paseo opened it there after ${was} failed ${was === 1 ? "try" : "tries"}`);
      try {
        const to = await takeOut();
        // also at a later look, when the controller stopped before it, or the queue did not read
        const behind = await memory.behind(key, a.id, port.letGo);
        if (!behind) return true;
        if (!to) {
          if (behind.n > 0) o.say?.(`${who} is on ${a.provider} still: ${behind.n} message${behind.n === 1 ? "" : "s"} that waited behind its failed switch ${behind.went ? "went to it" : "stay held until the next one comes"}`);
          return behind.n === 0;
        }
        const wait = behind.n < 0 ? "; whether messages wait in its queue does not read" : behind.n === 0 ? "" : `; ${behind.n} message${behind.n === 1 ? "" : "s"} that waited behind it ${behind.went ? "went to it" : "stay held until the next one comes"}`;
        o.say?.(`${who} is on ${a.provider} still: ${notOpen(to, memory.broke(key, a.id).find((b) => b.to === to))}${wait}`);
        return behind.n === 0;
      } catch (e) {
        once(a, `accounts: ${a.labels.role} ${a.id.slice(0, 7)} on ${name} ${standsBy(e)}: ${wordsOf(e)}`, standsBy(e) + sameFault(wordsOf(e)));
        return false;
      }
    };
    const leads: PortAgent[] = [];
    for (const a of agents) if (a.labels.role === "lead" && !mid.includes(a.id) && !bornHand(a.metadata?.mission) && readable(a) && mine(a) && await cleared(a, () => memory.failed(key, port, a))) leads.push(a);
    const c = here(now0, have);
    const ids = every(c);
    const profiles = o.probeFile && port.rotationProfiles
      ? await within(port.rotationProfiles(ids).catch(() => null), PROFILES_MS) : undefined;
    const got = profiles === undefined ? await within(port.providerBases?.().catch(() => undefined) ?? Promise.resolve(undefined), MODES_MS) : profiles?.bases;
    const bases = got ?? {}, based = got != null;
    // the probes only report: one that is not kept is said, and the rotation goes on
    const cheap = probeWord(now0).cheap, beaten = (id: string): boolean => !based || cheap[bases[id] ?? id] !== undefined;
    try { if (reported) o.probes?.(key, probesOf(name, reported, [...every(now0), ...(o.also?.()[name] ?? [])], have, now(), beaten)); }
    catch (e) { o.say?.(`accounts: ${name}: its probes were not kept: ${e instanceof Error ? e.message : String(e)}`); }
    const families = new Set(ids.map((id) => providerFamily(id, bases)));
    // each account by itself, with a time of its own: one that does not answer takes only its own list away
    const modes = !c.rotation?.fallback?.length && !(families.has("claude") && families.has("codex")) ? null
      : Object.fromEntries(await Promise.all(ids.map(async (id) => [id, (await within(port.providerModes?.([id]).catch(() => undefined) ?? Promise.resolve(undefined), MODES_MS))?.[id] ?? []] as const)));
    // a strategy that asks for the same kind, and the kinds are not known: nobody moves in this look, or a Claude profile
    // would look like another kind and go to Codex
    const unsure = !based && (c.rotationStrategy?.fallback ?? "configured") !== "configured";
    if (!unsure) blind.delete(key);
    else if (!blind.has(key)) { blind.add(key); o.say?.(`accounts: ${name}: what its accounts are built on does not read: no move there until it does (rotationStrategy ${c.rotationStrategy?.fallback})`); }
    const usage = profiles && o.probeFile ? await withTokenRoom(o.probeFile, profiles.keys, reported, now()) : reported;
    // A failed read can hide a full destination. Only use confirmed room until both sources return.
    const partial = profiles === null || (reported === null && profiles?.keys.size);
    const p = rotation({ cfg: c });
    const live = await createScope({ capsules: [p] }).ready;
    // the leads that stay for this look, as no safe mode or no kind is known for their move
    const held = new Map<string, string>();
    // full when it was last read, with nothing newer: out until its reset. Profiles that do not read leave open whose reading it is
    const readFull = (u: PortUsage[] | null, at: number): Limit[] => memory.full(key, profiles === null ? null : u, c.rotation?.switchAt ?? 100, true, at), full = readFull(usage, asked);
    let planned: Move[], goOn: Resume[], known: Limit[], seen: Limit[];
    try {
      // a heartbeat that failed puts its account out too, for a while from that beat (its next beats, or a turn that worked, may say otherwise)
      const failed = () => (o.outs?.(key) ?? [])
        .filter((f) => every(c).includes(f.id) && !memory.worked(key).some((w) => w.id === f.id && !w.reads && w.at > f.at) && f.at + beatOutMs(REFUSED.test(f.why)) > now())
        .map((f) => ({ id: f.id, until: f.at + beatOutMs(REFUSED.test(f.why)), why: `heartbeat failed: ${f.why}` }));
      seen = await live.run(p.limits, { input: { agents, now: now() } });
      const news = await memory.news(key, port, seen, (said) => live.run(p.reset, { input: said }), agents);
      const clean = await live.run(p.clean, { input: { agents } });
      memory.fine(key, clean.filter((t) => !t.runs));
      const codex = (id: string): boolean => providerFamily(id, bases) === "codex";
      const out = [...outOn(name, key, news, every(c),
        [...roomReadAt(await live.run(p.roomy, { input: { usage, now: now(), switchAt: now0.rotation.switchAt } }), usage, reported, now()), ...(o.beats?.(key) ?? []).map((b) => ({ ...b, turn: true })), ...await answers(port, clean, refusals(key, news)),
          // nothing asks a Codex account by itself (no cheap model for it), so its usage tells of a new sign-in; a Claude one's does not
          ...ids.filter((id) => codex(id) && readsUsed(reported, id, now())).map((id) => ({ id, at: now(), reads: true as const }))], agents, codex), ...failed(), ...full];
      // a provider for doers only is no account of the rotation: what OpenCode Go said there counts for its own doers
      known = [...out, ...news.filter((l) => l.stated && Object.hasOwn(c.doerOnly ?? {}, l.id))];
      // where a heartbeat or a turn was answered in the last day: an account of another kind with no usage reading takes a lead
      // only then (planMoves; a refusal after it puts the account out). Turns are read only for one that nothing else shows,
      // and only while a lead there is on an account that is out or as good as full and may go to another kind: a quiet look reads none
      const day = now() - REFUSED_NEW_MS;
      // of an account whose refusal only a reading ended, an answer counts from that end on
      const since = (id: string): number => Math.max(day, ...memory.worked(key).filter((w) => w.reads && w.id === id).map((w) => w.at));
      const told = [...(o.beats?.(key) ?? []), ...memory.worked(key).filter((w) => !w.reads)].filter((g) => g.at > since(g.id)).map((g) => g.id);
      const away: PortAgent[] = [];
      if (c.rotationStrategy?.fallback !== "same-family-only") for (const a of leads) {
        if ((await live.run(p.roomList, { input: { usage, now: now(), limits: out, ids: [a.provider ?? ""], model: modelNow(a) } })).some((r) => r.out)) away.push(a);
      }
      const quiet = ids.filter((id) => away.some((a) => unproven(a.provider ?? "", id, { usage, now: now(), bases, answered: told })));
      const answered = [...told, ...(await answers(port, clean, quiet.map((id) => ({ id, at: since(id) })))).map((g) => g.id)];
      if (o.waits) {
        // a fallback with room: no lead waits
        // with a strategy that allows its own harness only, a lead waits for those accounts
        const only = !unsure && c.rotationStrategy?.fallback === "same-family-only";
        for (const a of leads) {
          // one that takes no lead of another kind, as nothing shows that it works, is no room for it
          const all = (await live.run(p.roomList, { input: { usage, now: now(), limits: out, ids: every(c), model: modelNow(a) } }))
            .filter((r) => r.out || !unproven(a.provider ?? "", r.id, { usage, now: now(), bases, answered }));
          if (only || (all.length && all.every(r => r.out))) {
            const rooms = only ? all.filter(r => providerFamily(r.id, bases) === providerFamily(a.provider ?? "", bases)) : all;
            if (!rooms.length || !rooms.every(r => r.out)) continue;
            const first = Math.min(...rooms.map(r => Date.parse(r.back)).filter(Number.isFinite));
            const { project, mission } = a.labels;
            if (!project || !mission || a.status === "closed" || a.status === "running") continue;
            if (!rooms.some(r => r.id === a.provider) || (a.status !== "error" && ![LIMIT, MODEL_LIMIT, REFUSED].some((re) => re.test(a.lastError ?? "")))) continue;
            waits[`${project}/${mission}`] = Number.isFinite(first) ? first : "unknown";
          }
        }
      }
      const not = Object.fromEntries(leads.map((a) => [a.id, memory.held("rotation", key, a).not]));
      planned = unsure ? [] : (await Promise.all(sides(leads, out, not).map((s) => live.run(p.moves, { input: { usage, now: now(), bases, modes, answered, held: (id: string, why: string) => { held.set(id, why); }, ...s } })))).flat();
      goOn = await live.run(p.resumes, { input: { leads, usage, now: now(), limits: out, worked: memory.worked(key) } });
      // a lead that would go to an account, had this look taken "nothing read" for room: said once for each such reading
      if (full.length > 0 && !unsure) for (const a of leads.filter((l) => !planned.some((m) => m.id === l.id))) {
        const rest = out.filter((l) => !full.includes(l) || l.id === a.provider);
        for (const s of sides([a], rest, not)) for (const m of await live.run(p.moves, { input: { usage, now: now(), bases, modes, answered, ...s } })) {
          // of more than one, the last that ends
          for (const l of full.filter((x) => x.id === m.to && (x.model === undefined || limitCounts(x.model, modelNow(a)))).toSorted((x, y) => y.until - x.until).slice(0, 1)) {
            const mark = [key, l.id, l.why, l.until].join("\n");
            if (stale.has(mark)) continue;
            stale.add(mark);
            o.say?.(`accounts: ${l.id} on ${name} takes no lead until ${new Date(l.until).toISOString()}: ${l.why}${l.doubt ? "" : ", and nothing newer reads"}. So ${a.id.slice(0, 7)} (${a.labels.project ?? "?"}/${a.labels.mission ?? "?"}) stays on ${a.provider}`);
          }
        }
      }
    } finally { await live.close(); }
    const done: Move[] = [];
    // one at rest whose login was refused, with no account to go to: it stands until that login works, said once
    const stands = (a: PortAgent): boolean => {
      if (running(a) || a.status === "closed" || !REFUSED.test(a.lastError ?? "") || !known.some((l) => l.id === a.provider && l.refused !== undefined)) return false;
      const why = "its login is refused, and no account it may go to has room: it waits, and is told to go on when that login works again";
      const line = `accounts: ${a.labels.role ?? "agent"} ${a.id.slice(0, 7)} (${a.labels.project ?? "?"}/${a.labels.mission ?? "?"}) on ${name} stays on ${a.provider}: ${why}`;
      if (a.labels.role === "doer") once(a, line);
      else if (left.get(key + "\n" + a.id) !== why) { left.set(key + "\n" + a.id, why); o.say?.(line); }
      return true;
    };
    for (const a of leads) {
      const why = held.get(a.id);
      if (why === undefined) continue;
      // the account it is on is part of it: said again for another one, also when somebody moved the lead by hand
      const line = `accounts: lead ${a.id.slice(0, 7)} (${a.labels.project ?? "?"}/${a.labels.mission ?? "?"}) on ${name} stays on ${a.provider}: ${why}`;
      if (left.get(key + "\n" + a.id) === line) continue;
      left.set(key + "\n" + a.id, line);
      o.say?.(line);
    }
    for (const a of leads) if (!held.has(a.id) && !planned.some((m) => m.id === a.id) && !stands(a) && !goOn.some((r) => r.id === a.id)) left.delete(key + "\n" + a.id);
    for (const m of planned) {
      if (partial && !usage?.some(u => u.id === m.to && u.status === "available" && u.windows.some(w => w.usedPct !== null))) continue;
      const who = leads.find((l) => l.id === m.id);
      const mission = who ? `${who.labels.project ?? "?"}/${who.labels.mission ?? "?"}` : "?";
      try {
        // the turn that runs: it ends first, or is stopped, by the strategy; one that cannot be stopped safely ends first
        let how = "";
        const why = await memory.move("rotation", key, port, who ?? { id: m.id, provider: m.from, status: "" }, m.to, async (event, dispatch, replay) => {
          if (!replay && c.rotationStrategy?.running === "interrupt" && who && running(who)) {
            const no = mover ? await mover.stop(port, key, who, m, event) : "this controller keeps no moves";
            how = no === "" ? ", its running turn stopped" : `, after its turn (${no})`;
            if (no === "") return;
          }
          await dispatch({ model: m.model, mode: m.mode, thinking: m.thinking, text: m.text });
        });
        if (why) {
          if (!ON_ITS_WAY.includes(why) && left.get(key + "\n" + m.id) !== why) {
            left.set(key + "\n" + m.id, why);
            o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${mission}) on ${name} stays on ${m.from}: ${why}`);
          }
          continue;
        }
        left.delete(key + "\n" + m.id);
        done.push(m);
        // a try after one that failed is said by how it went: one line for each (cleared, above)
        if (!memory.broke(key, m.id).some((b) => b.to === m.to)) o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${mission}) on ${name} moves from ${m.from} to ${m.to}${how}`);
      } catch (e) {
        const line = `accounts: lead ${m.id.slice(0, 7)} (${mission}) on ${name} did not move to ${m.to}: ${e instanceof Error ? e.message : String(e)}`;
        // a stop that fails the same way at each look is said once
        if (c.rotationStrategy?.running === "interrupt") { if (left.get(key + "\n" + m.id) === line) continue; left.set(key + "\n" + m.id, line); }
        o.say?.(line);
      }
    }
    for (const r of goOn) {
      try {
        // a message would set off a switch that stands there. A queue that does not read may hold one: said once, and asked again at each look
        const there = await port.switching?.(r.id).catch((e: unknown) => {
          const why = `accounts: lead ${r.id.slice(0, 7)} on ${name} is not told to go on: its queue does not read`;
          if (left.get(key + "\n" + r.id) !== why) { left.set(key + "\n" + r.id, why); o.say?.(`${why}: ${wordsOf(e)}`); }
          return null;
        });
        if (there === null) continue;
        if (there) {
          const lead = leads.find((l) => l.id === r.id);
          if (lead) once(lead, `accounts: lead ${r.id.slice(0, 7)} on ${name} is not told to go on: a switch waits in its queue`);
          continue;
        }
        if (!await memory.tell("rotation", key, r.id, () => port.send(r.id, r.text, { steer: false, from: "", ...(r.worked === undefined ? {} : { messageId: createHash("sha256").update(JSON.stringify([key, r.id, r.worked])).digest("hex") }) }), r.worked, (until) => {
          const why = until === null ? `its login was refused again after ${GO_ONS} words to go on: it is told no more, until a turn of its own ends well`
            : `its login was refused again after it was told to go on: no word before ${new Date(until).toISOString().slice(0, 16)}Z`;
          if (left.get(key + "\n" + r.id) === why) return;
          left.set(key + "\n" + r.id, why);
          o.say?.(`accounts: lead ${r.id.slice(0, 7)} on ${name} waits: ${why}`);
        })) continue;
        // what held it before is over: the same reason is said again when it comes back
        left.delete(key + "\n" + r.id);
        o.say?.(`accounts: lead ${r.id.slice(0, 7)} on ${name} goes on: ${r.account} ${r.worked === undefined ? "is back" : "works again"}`);
      } catch (e) { o.say?.(`accounts: lead ${r.id.slice(0, 7)} on ${name} was not told to go on: ${e instanceof Error ? e.message : String(e)}`); }
    }
    // Doers need more evidence than a lead. Use the same planners and host limits,
    // but keep their pending switches, resume messages and retries independent.
    const warn = missedDoers(c, name, key, port, memory, leads, [...planned, ...goOn], once);
    const doers: PortAgent[] = [], hands = agents.filter(a => !mid.includes(a.id) && (a.labels.role === "doer" || reads(a) || stoppedOnAccount(a)));
    const doerStays = (a: PortAgent, why: string): void => once(a, `accounts: ${a.labels.role} ${a.id.slice(0, 7)} on ${name} stays on ${a.provider}: ${why}`);
    const doerFault = (a: PortAgent, what: string, e: unknown): void => once(a, `accounts: ${a.labels.role} ${a.id.slice(0, 7)} on ${name} ${what}: ${wordsOf(e)}`, what + sameFault(wordsOf(e)));
    const observed = (a: PortAgent) => observeRecovery(c, key, port, a, (line, over) => { if (over) { told.delete(key + "\n" + a.id); o.say?.(line); } else once(a, line); });
    if (!hands.length) return done;
    const check = await createScope({ capsules: [p] }).ready;
    try {
      // the doers whose account is out: of these every reason to stay is said. One that is closed has no work to move
      const out = new Set<string>(), room = new Set<string>(), persons = new Map<string, string[]>();
      for (const a of hands) {
        try {
          const reason = resting(a);
          if (reason instanceof Unplaced && await warn(a, reason.message)) continue;
          if (a.labels.role !== "doer" && !reads(a)) continue;
          // its labels first: what follows makes a path of them
          const its = !(named(a) || reads(a)) || mine(a);
          const [on] = its && a.provider ? await check.run(p.roomList, { input: { usage, now: now(), limits: known, ids: [a.provider], model: modelNow(a) } }) : [];
          if (on?.out && (!resumesOnly(a) || jobAtLimit(a))) out.add(a.id);
          // no usage and no limit known is not known: what was said is kept
          else if (on && !on.out && on.room !== null) room.add(a.id);
          if ((bornDoer(a.metadata?.mission) || reads(a)) && await observed(a)) continue;
          if (its && named(a) && !await cleared(a, async () => {
            // the Codex watch moves no doer. One that it moved while it had no role, and that was adopted since, is known by the memory's own id
            return await takeBack(c, key, port, a, now(), (to, first) => { if (first) memory.didNotGo(key, a.id, to); memory.takesOut(key, a.id); }) || memory.failed(key, port, a);
          })) continue;
          const go = goStop(a, c);
          if (its && reason === "" && !go && !every(now0).includes(a.provider!) &&
              await warn(a, a.provider + " is outside the rotation here. It will not resume automatically")) continue;
          const kept = memory.personHeld(key, a), why = (reason instanceof Unplaced ? reason.message : reason) || (go || ids.includes(a.provider!) ? kept.why : a.provider + " is not an account of the rotation there");
          persons.set(a.id, kept.not);
          if (why === "" && its) doers.push(a);
          else if (out.has(a.id)) doerStays(a, why);
          else if (room.has(a.id)) told.delete(key + "\n" + a.id);
        } catch (e) { doerFault(a, "could not be looked at", e); }
      }
      if (!routes.length || !have || !usage || profiles === null) {
        for (const a of doers) if (out.has(a.id)) doerStays(a, !routes.length ? "the hosts are not all known" : "what its daemon says of the accounts does not read");
        return done;
      }
      // not where its last move failed, for a while: another account may have room
      const failed = new Map(doers.map((a) => [a.id, memory.broke(key, a.id).filter((x) => now() < x.until)]));
      // nor back to where a person took it from
      const not = Object.fromEntries([...failed].map(([id, list]) => [id, [...list.map((x) => x.to), ...persons.get(id) ?? []]]));
      const propose = async (rows: PortAgent[], reports: PortUsage[], limits: Limit[], families: Record<string,string>, listed: Record<string,string[]> | null) => {
        const input = { leads: rows, usage: reports, now: now(), limits, bases: families, modes: listed, worked: memory.worked(key) };
        const moves = await Promise.all(sides(rows.filter((a) => !resumesOnly(a)), limits, not).map((s) => check.run(p.moves, { input: { ...input, ...s } })));
        return [...moves.flat(), ...await check.run(p.resumes, { input })];
      };
      const proposals = (await propose(doers, usage, known, bases, modes)).filter((x) => !unsure || !("to" in x));
      for (const a of doers) if (!proposals.some((x) => x.id === a.id)) {
        if (room.has(a.id)) told.delete(key + "\n" + a.id);
        if (!out.has(a.id) || stands(a)) continue;
        // where its last move failed, and until when, was said then (cleared): one line for each try
        if (failed.get(a.id)?.length) continue;
        doerStays(a, jobAtLimit(a) ? JOB : unsure ? "which kind each account is does not read" : running(a) && known.some((l) => l.id === a.provider && l.refused !== undefined && l.refused + TOLD_MS > now())
          ? "its login was refused a moment ago, and a turn that runs shows first if that holds" : "no other account that it may go to has room");
      }
      for (const proposal of proposals) {
        const a = doers.find(r => r.id === proposal.id)!;
        const current = () => {
          const fresh = typeof o.cfg === "function" ? o.cfg() : o.cfg;
          return policy(fresh) === approved;
        };
        try {
          const result = await recover(c, routes, key, port, a, proposal, async rows => {
            // the other keeper may read an account while this one waits for its answers
            const again = now();
            const [available, reports, auth, listed] = await Promise.all([
              port.providers!(), port.usage!(),
              profiles && port.rotationProfiles ? within(port.rotationProfiles(ids), PROFILES_MS)
                : port.providerBases?.().then(bases => ({ bases, keys: new Map<string,string>() })),
              "to" in proposal && port.providerModes ? within(port.providerModes(ids), MODES_MS) : {},
            ]);
            if (!available || !reports || !auth || !listed || !ids.every(id => available.includes(id))) throw new Stays("what its daemon says of the accounts does not read");
            const readings = o.probeFile ? await withTokenRoom(o.probeFile, auth.keys, reports, now()) : reports;
            if (!readings || JSON.stringify(auth.bases) !== JSON.stringify(bases) ||
              (profiles && ids.some(id => profiles.keys.get(id) !== auth.keys.get(id)))) throw new Stays("the accounts changed while it was looked at");
            // a refusal this look read already is in known, or over: its agent stands with the error all the same
            const errors = await check.run(p.limits, { input: { agents: rows, now: now() } });
            const latest = await Promise.all(errors
              .filter((l) => l.refused === undefined || !seen.some((s) => s.id === l.id && s.refused !== undefined && s.refused >= l.refused!))
              .map(async (l) => l.refused === undefined ? await memory.news(key, port, [l], (said) => check.run(p.reset, { input: said })) : [l]));
            const beats = (o.outs?.(key) ?? []).map(f => ({ id: f.id, until: f.at + beatOutMs(REFUSED.test(f.why)) }));
            const [fresh] = await propose([a], readings, [...known.filter((l) => !full.includes(l)), ...readFull(readings, again), ...latest.flat(), ...beats], auth.bases, listed);
            const why = fresh ? unsafe(a, fresh, c, auth.bases, listed, readings) : "the accounts changed while it was looked at";
            if (!fresh || why) throw new Stays(why);
            return fresh;
          }, current, now, TOLD_MS, sharesTree(name, key, port), c.rotationStrategy?.running === "interrupt" && mover ? (row, plan, event) => mover.stop(port, key, row, plan, event) : undefined);
          if ("to" in result) done.push(result);
          // a move that was asked for is not made yet: it may fail inside the daemon (cleared). A try after one that failed is said
          // by how it went
          if (!("to" in result) || !memory.broke(key, a.id).some((b) => b.to === result.to)) o.say?.("accounts: " + a.labels.role + " " + a.id.slice(0,7) + " on " + name + ("to" in result ? " is asked to move from " + result.from + " to " + result.to : " is told to go on"));
        } catch (e) {
          // a try after one that failed is said by how it went
          if (e instanceof Asked && "to" in proposal && memory.broke(key, a.id).some((b) => b.to === proposal.to)) continue;
          if (e instanceof Unplaced && await warn(a, e.message)) continue;
          if (e instanceof Stays) { doerStays(a, e.message); continue; }
          if (await observed(a)) continue;
          doerFault(a, "waits for verified recovery", e);
        }
      }
    } finally { await check.close(); }
    return done;
  };
  // each daemon in turn; one that fails says why, and the others go on
  const lookOnce = async (): Promise<Move[]> => {
    const c = read();
    // rotation turned off: no account waits any more
    if (c && !c.rotation) o.waits?.({});
    if (!c || (!c.rotation && !mover?.any())) return [];
    const unknown = (c.rotationStrategy?.unknown ?? []).join(", ");
    if (unknown !== unread && unknown !== "") o.say?.(`accounts: rotationStrategy: ${unknown} not known here: what the rotation did before stays for it`);
    unread = unknown;
    const { ports, close, listed } = await o.ports();
    // a host that is linked no more: one that reads is known by its id; one that only does not answer has its name here
    if (listed !== false) for (const [mark, x] of told) if (!ports.some((r) => ("port" in r ? mark.startsWith((r.id ?? r.name) + "\n") : r.name === x.name))) told.delete(mark);
    try {
      const done: Move[] = [];
      const waits: Record<string, number | "unknown"> = {};
      for (const one of ports) {
        if ("error" in one) { o.say?.(`accounts: ${one.name}: ${one.error}`); continue; }
        try { done.push(...await lookAt(listed === false ? [] : ports, c, one.name, one.id ?? one.name, one.port, waits)); }
        catch (e) { o.say?.(`accounts: ${one.name}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      o.waits?.(waits);
      return done;
    } finally { await close().catch(() => {}); }
  };
  // one look at a time; a failed look says why and the next goes on
  const look = (): Promise<Move[]> => (busy ??= lookOnce()
    .catch((e) => { o.say?.(`accounts: ${e instanceof Error ? e.message : String(e)}`); return []; })
    .finally(() => { busy = null; }));
  // a config read at each look may get rotation later: it looks each time, and a look with none does nothing
  if ((typeof o.cfg === "function" || o.cfg.rotation) && (o.everyMs ?? ROTATION_MS) > 0) {
    const t: any = setInterval(() => { void look(); }, o.everyMs ?? ROTATION_MS);
    t.unref?.();
    timer = t;
  }
  return { look, close: () => clearInterval(timer) };
}
