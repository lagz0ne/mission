// The rotation keeper (mission/account-auto-rotation): beside the lead MCP, it looks at the accounts and the leads of
// Mission's daemon every minute, and moves a lead whose account is out to the account with the most room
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
  /** a port on Mission's daemon for one look, and its close */
  port: () => Promise<{ port: PaseoPort; close: () => Promise<void> }>;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** Starts the keeper; no rotation in the config: it does nothing. look: one look now (the tests call it). */
export function keepAccounts(o: KeepAccounts): { look: () => Promise<Move[]>; close: () => void } {
  const now = o.now ?? Date.now;
  const asked = new Map<string, { from: string; at: number }>();
  let busy: Promise<Move[]> | null = null, timer: ReturnType<typeof setInterval> | undefined;
  const lookOnce = async (): Promise<Move[]> => {
    if (!o.cfg.rotation) return [];
    const { port, close } = await o.port();
    try {
      if (!port.usage || !port.switchProvider) { o.say?.("accounts: this daemon gives no usage or no switch: no rotation"); return []; }
      const [usage, agents] = await Promise.all([port.usage(), port.agents("all")]);
      const leads = agents.filter((a) => a.labels.role === "lead");
      const p = rotation({ cfg: o.cfg });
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
          o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${key}) moves from ${m.from} to ${m.to}`);
        } catch (e) { o.say?.(`accounts: lead ${m.id.slice(0, 7)} (${key}) did not move to ${m.to}: ${e instanceof Error ? e.message : String(e)}`); }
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
