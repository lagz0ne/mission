// Only home can opt a lead in. The host supplies neither its identity nor its mission.
import { watchFile, unwatchFile } from "node:fs";
import { tokenStore, type Lead } from "./lead-tokens.ts";
import { serveLead } from "./link-home.ts";
import type { CallStore } from "./link-calls.ts";
import { frames } from "./linked-mcp.ts";
import { routedClient } from "./tunnel-client.ts";
import type { LeadMcp } from "./lead-mcp.ts";

const RETRY_MS = 500, RETRY_MAX_MS = 10_000;
type Connection = { c: any; close(): Promise<void> };
type Session = { key: string; stop(): Promise<void> };

export function watchLinkedLeads(file: string, daemon: () => Promise<Connection>, server: LeadMcp,
  changed: (ids: string[]) => void, say?: (line: string) => void, route = routedClient, kept?: CallStore) {
  const sessions = new Map<string, Session>(), ready = new Set<string>();
  const store = tokenStore(file);
  let closed = false;
  function start(lead: Lead, plugin: string, key: string) {
    const agent = lead.agentId;
    let origin: Connection | undefined, host: Connection | undefined, release: (() => Promise<void>) | undefined;
    // b-cut: a lost link is dialed again while the lead stays linked; the host sends its pending calls again
    // each dial has its own number: a late error from an older dial does not drop a newer one
    let dial = 0, wait = RETRY_MS, timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => !closed && sessions.get(agent) === entry;
    const drop = async () => {
      const [r, h, o] = [release, host, origin];
      release = host = origin = undefined;
      await r?.().catch(() => {});
      await h?.close().catch(() => {});
      await o?.close().catch(() => {});
    };
    const entry: Session = { key, async stop() {
      clearTimeout(timer);
      if (sessions.get(agent) === entry) {
        sessions.delete(agent);
        if (ready.delete(agent)) changed([...ready]);
      }
      await drop();
    } };
    sessions.set(agent, entry);
    const lostOf = (n: number) => () => {
      if (!current() || n !== dial) return;
      dial++;
      // said once for each loss, not at each failed dial
      if (wait === RETRY_MS) say?.("mission.link: connection lost for " + agent.slice(0, 7) + "; dialing again");
      if (ready.delete(agent)) changed([...ready]);
      void drop().then(() => {
        if (!current()) return;
        timer = setTimeout(() => { void connect(); }, wait);
        (timer as any).unref?.();
        wait = Math.min(wait * 2, RETRY_MAX_MS);
      });
    };
    async function connect() {
      const n = dial, lost = lostOf(n), mine = () => current() && n === dial;
      try {
        origin = await daemon();
        if (!mine()) return origin.close();
        host = await route(origin.c, lead.serverId);
        if (!mine()) return host.close();
        const c = host.c;
        release = await serveLead(c, { agent, mission: lead.mission, plugin, kept,
          dispatch: call => server.linked(lead, call, async message =>
            mine() && await c.invokePluginRpc(plugin, frames.name, message) === true) }, lost);
        if (!mine()) return release();
        wait = RETRY_MS;
        ready.add(agent);
        changed([...ready]);
      } catch { lost(); }
    }
    void connect();
  }

  function sync() {
    if (closed) return;
    const active = new Map<string, Lead>();
    try {
      store.has(l => {
        if (l.kind !== "sender" && l.plugin) active.set(l.agentId, l);
        return false;
      });
    } catch { say?.("mission.link: cannot read home lead records"); }
    for (const [id, entry] of sessions) {
      const lead = active.get(id);
      if (!lead || JSON.stringify(lead) !== entry.key) void entry.stop();
    }
    for (const lead of active.values()) {
      if (!sessions.has(lead.agentId) && lead.plugin) start(lead, lead.plugin, JSON.stringify(lead));
    }
  }
  watchFile(file, { persistent: false, interval: 500 }, sync);
  sync();
  return async () => {
    closed = true;
    unwatchFile(file, sync);
    await Promise.all([...sessions.values()].map(s => s.stop()));
  };
}
