// The rotation keeper (mission/account-auto-rotation): beside the lead MCP, it looks at the accounts and the leads of
// Mission's daemon and of each online host linked to it every minute (each daemon has its own accounts), and moves a lead whose account is out to the account with the most room
// (src/mission/accounts.ts planMoves). A move waits for the lead's running turn (Paseo's switchAgentProvider, queued): a
// lead is never moved inside a turn. A move asked for is not asked again while the lead is still on the account it was
// asked to leave (the switch waits for the turn's end; a second ask would send its prompt twice), for 6 h at most: a
// switch that Paseo dropped is asked again then.
import { capsule, createScope, operation } from "@tinkered/core";

import { type Move, planMoves } from "../src/mission/accounts.ts";
import { cfg } from "../src/mission/deps.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

const moves = operation({
  label: "rotation.moves",
  depends: { planMoves },
  run: ({ planMoves }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number } }) => planMoves.run({ input }),
});
const rotation = capsule({ label: "rotation", config: { cfg }, exports: { moves } });

export const ROTATION_MS = 60_000;
const ASKED_MS = 6 * 3600_000;

export interface KeepAccounts {
  cfg: Config;
  /** the ports for one look: Mission's daemon and each online host linked to it, by name; close closes them all */
  /** a host whose route did not open has error in place of port: the keeper says it, and the others go on */
  ports: () => Promise<{ ports: ({ name: string; port: PaseoPort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  /** a lead this controller holds (its mission has a ledger here); none: every lead. A lead of another controller on a
   *  linked host is not moved. */
  ours?: (lead: PortAgent) => boolean;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** Starts the keeper; no rotation in the config: it does nothing. look: one look now (the tests call it). */
export function keepAccounts(o: KeepAccounts): { look: () => Promise<Move[]>; close: () => void } {
  const now = o.now ?? Date.now;
  const ours = o.ours ?? (() => true);
  // a host plans with only the accounts it has: a profile of another host is not there to move to
  const here = (have: string[] | null): Config => (!o.cfg.rotation || !have ? o.cfg
    : { ...o.cfg, rotation: { ...o.cfg.rotation, accounts: o.cfg.rotation.accounts.filter((a) => have.includes(a)) } });
  const asked = new Map<string, { from: string; at: number }>();
  let busy: Promise<Move[]> | null = null, timer: ReturnType<typeof setInterval> | undefined;
  const lookAt = async (name: string, port: PaseoPort): Promise<Move[]> => {
    if (!port.usage || !port.switchProvider) { o.say?.(`accounts: ${name} gives no usage or no switch: no rotation there`); return []; }
    const [usage, agents, have] = await Promise.all([port.usage(), port.agents("all"), port.providers?.() ?? null]);
    const leads = agents.filter((a) => a.labels.role === "lead" && ours(a));
    const p = rotation({ cfg: here(have) });
    const live = await createScope({ capsules: [p] }).ready;
    let planned: Move[];
    try { planned = await live.run(p.moves, { input: { leads, usage, now: now() } }); } finally { await live.close(); }
    const done: Move[] = [];
    for (const m of planned) {
      const was = asked.get(m.id);
      if (was && was.from === m.from && now() - was.at < ASKED_MS) continue;
      const who = leads.find((l) => l.id === m.id);
      const key = who ? `${who.labels.project ?? "?"}/${who.labels.mission ?? "?"}` : "?";
      try {
        await port.switchProvider(m.id, { provider: m.to, model: m.model, mode: m.mode, thinking: m.thinking }, m.text);
        asked.set(m.id, { from: m.from, at: now() });
        done.push(m);
        o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${key}) on ${name} moves from ${m.from} to ${m.to}`);
      } catch (e) { o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${key}) on ${name} did not move to ${m.to}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    return done;
  };
  // each daemon in turn; one that fails says why, and the others go on
  const lookOnce = async (): Promise<Move[]> => {
    if (!o.cfg.rotation) return [];
    const { ports, close } = await o.ports();
    try {
      const done: Move[] = [];
      for (const one of ports) {
        if ("error" in one) { o.say?.(`accounts: ${one.name}: ${one.error}`); continue; }
        try { done.push(...await lookAt(one.name, one.port)); }
        catch (e) { o.say?.(`accounts: ${one.name}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      return done;
    } finally { await close().catch(() => {}); }
  };
  // one look at a time; a failed look says why and the next goes on
  const look = (): Promise<Move[]> => (busy ??= lookOnce()
    .catch((e) => { o.say?.(`accounts: ${e instanceof Error ? e.message : String(e)}`); return []; })
    .finally(() => { busy = null; }));
  if (o.cfg.rotation && (o.everyMs ?? ROTATION_MS) > 0) {
    const t: any = setInterval(() => { void look(); }, o.everyMs ?? ROTATION_MS);
    t.unref?.();
    timer = t;
  }
  return { look, close: () => clearInterval(timer) };
}
