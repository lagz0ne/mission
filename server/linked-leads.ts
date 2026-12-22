// Only home can opt a lead in. The host supplies neither its identity nor its mission.
import { watchFile, unwatchFile } from "node:fs";
import { tokenStore, type Lead } from "./lead-tokens.ts";
import { serveLead } from "./link-home.ts";
import type { CallStore } from "./link-calls.ts";
import { frames } from "./linked-mcp.ts";
import { routedClient } from "./tunnel-client.ts";
import type { LeadMcp } from "./lead-mcp.ts";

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
    const current = () => !closed && sessions.get(agent) === entry;
    const entry: Session = { key, async stop() {
      if (sessions.get(agent) === entry) {
        sessions.delete(agent);
        if (ready.delete(agent)) changed([...ready]);
      }
      await release?.().catch(() => {});
      await host?.close().catch(() => {});
      await origin?.close().catch(() => {});
    } };
    sessions.set(agent, entry);
    const lost = () => {
      if (!current()) return;
      say?.("mission.link: connection lost for " + agent.slice(0, 7));
      void entry.stop();
    };
    async function connect() {
      origin = await daemon();
      if (!current()) return origin.close();
      host = await route(origin.c, lead.serverId);
      if (!current()) return host.close();
      release = await serveLead(host.c, { agent, mission: lead.mission, plugin, kept,
        dispatch: call => server.linked(lead, call, async message =>
          current() && await host?.c.invokePluginRpc(plugin, frames.name, message) === true) }, lost);
      if (!current()) return release();
      ready.add(agent);
      changed([...ready]);
    }
    void connect().catch(lost);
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
