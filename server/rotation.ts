import { bornDoer } from "../shared/doer-slots.ts";
import { candidate, observeRecovery, recover, releaseRecovery, safePlan } from "./doer-heal.ts";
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
// waits on it is told to go on (src/mission/accounts.ts planResumes), once each 10 min at most.
import { providerFamily } from "../shared/provider-mode.ts";
import { capsule, createScope, operation } from "@tinkered/core";

import { accountRooms, LIMIT, type Limit, type Move, planMoves, planResumes, PROBE_OUT_MS, type Resume, roomyAccounts, turnLimits } from "mission-core/accounts.ts";
import { cfg } from "mission-core/deps.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "mission-core/types.ts";

import { type AccountMemory, accountMemory, ON_ITS_WAY, TOLD_MS } from "./account-memory.ts";
import { type Probe, probesOf } from "./probe.ts";

const moves = operation({
  label: "rotation.moves",
  depends: { planMoves },
  run: ({ planMoves }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits: Limit[]; bases?: Record<string, string>; modes?: Record<string, string[]> | null; not?: Record<string, string[]> } }) => planMoves.run({ input }),
});
const resumes = operation({
  label: "rotation.resumes",
  depends: { planResumes },
  run: ({ planResumes }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits: Limit[] } }) => planResumes.run({ input }),
});
const limits = operation({
  label: "rotation.limits",
  depends: { turnLimits },
  run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input }),
});
const roomList = operation({
  label: "rotation.rooms",
  depends: { accountRooms },
  run: ({ accountRooms }, { input }: { input: { usage: PortUsage[] | null; now: number; limits: Limit[]; ids?: string[] } }) => accountRooms.run({ input }),
});
const roomy = operation({
  label: "rotation.roomy",
  depends: { roomyAccounts },
  run: ({ roomyAccounts }, { input }: { input: { usage: PortUsage[] | null; now: number; switchAt: number } }) => roomyAccounts.run({ input }),
});
const rotation = capsule({ label: "rotation", config: { cfg }, exports: { moves, resumes, limits, roomList, roomy } });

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
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

const running = (a: PortAgent): boolean => a.status === "running" || a.status === "initializing";
/** How long a look waits for the modes of the accounts; past it, a move to another harness takes the target's own mode. */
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
  const mover = o.moves ? interrupter(o.moves, now) : null;
  // why a planned move was not sent, as last said: said once, until it changes or the lead has no move planned
  const left = new Map<string, string>();
  // the accounts a turn found out, until their reset, as the memory keeps them
  const outOn = (name: string, key: string, found: Limit[], accounts: string[], good: { id: string; at: number }[]): Limit[] =>
    memory.limits(key, found, accounts, (l) => o.say?.(`accounts: ${l.id} on ${name} hit its usage limit: out until ${new Date(l.until).toISOString()}`),
      good, (id) => o.say?.(`accounts: ${id} on ${name} has room: the limit kept from before this controller started is dropped`));
  // the hosts whose accounts' bases did not read at the last look, while the strategy needs them
  const blind = new Set<string>();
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
        if (s.kind === "moved") o.say?.(`${who} is on ${x.to}: its move is done`);
        if (s.kind === "left") o.say?.(`${who} is left: ${s.why}`);
        if (s.kind === "stayed") o.say?.(`${who} goes on on ${x.from}: ${s.why}`);
        const a = rows.find((r) => r.id === x.id);
        if (x.role === "doer" && a && s.kind !== "moved" && s.kind !== "sent") void releaseRecovery(now0, a, x.event).catch(() => {});
      });
    };
    await halfway();
    if (!now0.rotation) return [];
    const mid = mover?.under(key) ?? [];
    const policy = (c: Config) => JSON.stringify([c.ledgerDir, c.projects, c.rotation, c.rotationStrategy, c.doerModes]);
    const approved = policy(now0);
    const [reported, agents, have] = await Promise.all([port.usage?.().catch(e => { o.say?.(`accounts: ${name}: ${e instanceof Error ? e.message : String(e)}`); return null; }) ?? null, port.agents("all"), port.providers?.() ?? null]);
    // the probes only report: one that is not kept is said, and the rotation goes on
    try { if (reported) o.probes?.(key, probesOf(name, reported, [...every(now0), ...(o.also?.()[name] ?? [])], have, now())); }
    catch (e) { o.say?.(`accounts: ${name}: its probes were not kept: ${e instanceof Error ? e.message : String(e)}`); }
    const leads = agents.filter((a) => a.labels.role === "lead" && !mid.includes(a.id) && !bornDoer(a.metadata?.mission) && ours(a));
    const c = here(now0, have);
    const ids = every(c);
    const profiles = o.probeFile && port.rotationProfiles
      ? await within(port.rotationProfiles(ids).catch(() => null), PROFILES_MS) : undefined;
    let resolved: Record<string, string> = {}, based = false;
    const metadata = async () => {
      const got = profiles === undefined ? await port.providerBases?.().catch(() => undefined) : profiles?.bases;
      const bases = got ?? {};
      based = got !== undefined;
      resolved = bases;
      const families = new Set(ids.map((id) => providerFamily(id, bases)));
      const mixed = families.has("claude") && families.has("codex");
      const modes = c.rotation?.fallback?.length || mixed ? await port.providerModes?.(ids).catch(() => null) ?? null : null;
      return { bases, modes };
    };
    const { bases, modes } = await within(metadata(), MODES_MS) ?? { bases: resolved, modes: null };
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
    let planned: Move[], goOn: Resume[], known: Limit[];
    try {
      // a heartbeat that failed puts its account out too, for PROBE_OUT_MS from that beat (its next beats may say otherwise)
      const failed = (o.outs?.(key) ?? [])
        .filter((f) => every(c).includes(f.id) && f.at + PROBE_OUT_MS > now())
        .map((f) => ({ id: f.id, until: f.at + PROBE_OUT_MS, why: `heartbeat failed: ${f.why}` }));
      const out = [...outOn(name, key, await live.run(p.limits, { input: { agents, now: now() } }), every(c),
        [...roomReadAt(await live.run(p.roomy, { input: { usage, now: now(), switchAt: now0.rotation.switchAt } }), usage, reported, now()), ...(o.beats?.(key) ?? [])]), ...failed];
      known = out;
      if (o.waits) {
        // a fallback with room: no lead waits
        const all = await live.run(p.roomList, { input: { usage, now: now(), limits: out, ids: every(c) } });
        // with a strategy that allows its own harness only, a lead waits for those accounts
        const only = !unsure && c.rotationStrategy?.fallback === "same-family-only";
        if (only || (all.length && all.every(r => r.out))) {
          for (const a of leads) {
            const rooms = only ? all.filter(r => providerFamily(r.id, bases) === providerFamily(a.provider ?? "", bases)) : all;
            if (!rooms.length || !rooms.every(r => r.out)) continue;
            const first = Math.min(...rooms.map(r => Date.parse(r.back)).filter(Number.isFinite));
            const { project, mission } = a.labels;
            if (!project || !mission || a.status === "closed" || a.status === "running") continue;
            if (!rooms.some(r => r.id === a.provider) || (a.status !== "error" && !LIMIT.test(a.lastError ?? ""))) continue;
            waits[`${project}/${mission}`] = Number.isFinite(first) ? first : "unknown";
          }
        }
      }
      const not = Object.fromEntries(leads.map((a) => [a.id, memory.held("rotation", key, a).not]));
      planned = unsure ? [] : await live.run(p.moves, { input: { leads, usage, now: now(), limits: out, bases, modes, not } });
      goOn = await live.run(p.resumes, { input: { leads, usage, now: now(), limits: out } });
    } finally { await live.close(); }
    const done: Move[] = [];
    for (const a of leads) if (!planned.some((m) => m.id === a.id)) left.delete(key + "\n" + a.id);
    for (const m of planned) {
      if (partial && !usage?.some(u => u.id === m.to && u.status === "available" && u.windows.some(w => w.usedPct !== null))) continue;
      const who = leads.find((l) => l.id === m.id);
      const mission = who ? `${who.labels.project ?? "?"}/${who.labels.mission ?? "?"}` : "?";
      try {
        // the turn that runs: it ends first, or is stopped, by the strategy; one that cannot be stopped safely ends first
        let how = "";
        const why = await memory.move("rotation", key, port, who ?? { id: m.id, provider: m.from, status: "" }, m.to, async () => {
          if (c.rotationStrategy?.running === "interrupt" && who && running(who)) {
            const no = mover ? await mover.stop(port, key, who, m) : "this controller keeps no moves";
            how = no === "" ? ", its running turn stopped" : `, after its turn (${no})`;
            if (no === "") return;
          }
          await swap(m.id, { provider: m.to, model: m.model, mode: m.mode, thinking: m.thinking }, m.text);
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
        o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${mission}) on ${name} moves from ${m.from} to ${m.to}${how}`);
      } catch (e) {
        const line = `accounts: lead ${m.id.slice(0, 7)} (${mission}) on ${name} did not move to ${m.to}: ${e instanceof Error ? e.message : String(e)}`;
        // a stop that fails the same way at each look is said once
        if (c.rotationStrategy?.running === "interrupt") { if (left.get(key + "\n" + m.id) === line) continue; left.set(key + "\n" + m.id, line); }
        o.say?.(line);
      }
    }
    for (const r of goOn) {
      try {
        if (!await memory.tell("rotation", key, r.id, () => port.send(r.id, r.text, { steer: false, from: "" }))) continue;
        o.say?.(`accounts: lead ${r.id.slice(0, 7)} on ${name} goes on: ${r.account} is back`);
      } catch (e) { o.say?.(`accounts: lead ${r.id.slice(0, 7)} on ${name} was not told to go on: ${e instanceof Error ? e.message : String(e)}`); }
    }
    // Doers need more evidence than a lead. Use the same planners and host limits,
    // but keep their pending switches, resume messages and retries independent.
    const doers: PortAgent[] = [];
    for (const a of agents) {
      if (a.labels.role !== "doer" || !bornDoer(a.metadata?.mission) || mid.includes(a.id)) continue;
      if (await observeRecovery(c, key, port, a, line => o.say?.(line))) continue;
      if (candidate(a) && ours(a) && ids.includes(a.provider!)) doers.push(a);
    }
    for (const a of agents) if (a.labels.role === "doer" && !doers.includes(a)) left.delete(key + "\n" + a.id);
    if (!routes.length || !doers.length || !have || !usage || profiles === null) return done;
    const check = await createScope({ capsules: [p] }).ready;
    try {
      const propose = async (rows: PortAgent[], reports: PortUsage[], limits: Limit[], families: Record<string,string>, listed: Record<string,string[]> | null) => {
        const input = { leads: rows, usage: reports, now: now(), limits, bases: families, modes: listed };
        return [...await check.run(p.moves, { input }), ...await check.run(p.resumes, { input })];
      };
      const proposals = (await propose(doers, usage, known, bases, modes)).filter((x) => !unsure || !("to" in x));
      for (const proposal of proposals) {
        const a = doers.find(r => r.id === proposal.id)!;
        const current = () => {
          const fresh = typeof o.cfg === "function" ? o.cfg() : o.cfg;
          return policy(fresh) === approved;
        };
        try {
          const result = await recover(c, routes, key, port, a, proposal, async rows => {
            const [available, reports, auth, listed] = await Promise.all([
              port.providers!(), port.usage!(),
              profiles && port.rotationProfiles ? within(port.rotationProfiles(ids), PROFILES_MS)
                : port.providerBases?.().then(bases => ({ bases, keys: new Map<string,string>() })),
              "to" in proposal && port.providerModes ? within(port.providerModes(ids), MODES_MS) : {},
            ]);
            if (!available || !reports || !auth || !listed || !ids.every(id => available.includes(id))) return;
            const readings = o.probeFile ? await withTokenRoom(o.probeFile, auth.keys, reports, now()) : reports;
            if (!readings || JSON.stringify(auth.bases) !== JSON.stringify(bases) ||
              (profiles && ids.some(id => profiles.keys.get(id) !== auth.keys.get(id)))) return;
            const latest = await check.run(p.limits, { input: { agents: rows, now: now() } });
            const beats = (o.outs?.(key) ?? []).map(f => ({ id: f.id, until: f.at + PROBE_OUT_MS }));
            const [fresh] = await propose([a], readings, [...known, ...latest, ...beats], auth.bases, listed);
            if (fresh && safePlan(a, fresh, c, auth.bases, listed, readings)) return fresh;
          }, current, now, TOLD_MS, (why) => {
            if (left.get(key + "\n" + a.id) === why) return;
            left.set(key + "\n" + a.id, why);
            o.say?.("accounts: doer " + a.id.slice(0,7) + " on " + name + " waits: " + why);
          }, c.rotationStrategy?.running === "interrupt" && mover ? (row, plan, event) => mover.stop(port, key, row, plan, event) : undefined);
          if (result && "to" in result) done.push(result);
          if (result) o.say?.("accounts: recovered doer " + a.id.slice(0,7) + " on " + name);
        } catch {
          if (!await observeRecovery(c, key, port, a, line => o.say?.(line)))
            o.say?.("accounts: doer " + a.id.slice(0,7) + " on " + name + " waits for verified recovery");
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
