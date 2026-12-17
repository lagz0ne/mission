// Read-only: ask for an empty subscription with a fresh, non-lead ID. No tool call or ledger access.
import { randomUUID } from "node:crypto";
import { routedClient } from "./tunnel-client.ts";

interface Probe {
  getDaemonConfig(): Promise<{ config: { pluginsEnabled?: boolean } }>;
  listPlugins(): Promise<{ id: string; enabled: boolean; status: string }[]>;
  getLastServerInfoMessage(): { features?: { pluginSubscriptions?: boolean } } | null;
  observePluginRpc(id: string, method: string, input: unknown, options?: { signal: AbortSignal }): { ready: Promise<unknown>; release(): Promise<void> };
}
interface Directory extends Probe {
  listHosts(): Promise<{ hosts: { label: string | null; serverId: string | null; status: string }[] }>;
}
type Route = { c: Probe; close(): Promise<void> };
type Open = (home: Directory, id: string) => Promise<Route>;
const no = (reason: string) => "not ready: " + reason;

async function inspect(c: Probe, signal: AbortSignal): Promise<string> {
  const { config } = await c.getDaemonConfig();
  if (!config.pluginsEnabled) return no("plugins off");
  const plugins = (await c.listPlugins()).filter(p => p.id === "mission" || p.id === "mission-test");
  if (!plugins.length) return no("Mission plugin missing");
  const running = plugins.filter(p => p.enabled && p.status === "running");
  if (!running.length) return no(plugins.map(p => p.id + " " + (p.enabled ? p.status : "disabled")).join(", "));
  if (running.length > 1) return no("two Mission plugins running");
  if (!c.getLastServerInfoMessage()?.features?.pluginSubscriptions) return no("Paseo lacks plugin subscriptions");
  signal.throwIfAborted();
  const id = running[0].id;
  const sub = c.observePluginRpc(id, "mission.link", { agent: "probe-" + randomUUID() }, { signal });
  try {
    await sub.ready;
    return "link ready (" + id + ")";
  } catch {
    return no(id + " link unavailable");
  } finally {
    await sub.release();
  }
}

export async function hostReadiness(home: Directory, open: Open = routedClient, ms = 2500): Promise<string[]> {
  const signal = AbortSignal.timeout(ms);
  async function row(name: string, id?: string) {
    let route: Route | undefined;
    try {
      if (id) route = await open(home, id);
      signal.throwIfAborted();
      return name + ": " + await inspect(route?.c ?? home, signal);
    } catch {
      return name + ": " + no("cannot read plugin state");
    } finally {
      await route?.close().catch(() => {});
    }
  }
  const expired = new Promise<null>(done => signal.addEventListener("abort", () => done(null), { once: true }));
  const bounded = async (name: string, id?: string) =>
    (await Promise.race([row(name, id), expired])) ?? name + ": " + no("timed out");
  const local = bounded("home");
  const directory = await Promise.race([home.listHosts().catch(() => undefined), expired]);
  if (!directory) return [await local, "hosts: " + no(directory === null ? "timed out" : "cannot list hosts")];
  const remote = await Promise.all(directory.hosts.map((h, i) => {
    const name = (h.label || h.serverId || "host " + (i + 1)).replace(/[\x00-\x1f\x7f]/g, " ");
    if (h.status !== "online" || !h.serverId) return name + ": " + no(h.status === "online" ? "no server ID" : h.status);
    return bounded(name, h.serverId);
  }));
  return [await local, ...remote];
}

// Use an independent connection so a slow route cannot hold the board's connection open.
export async function readinessAt(cfg: import("./core/config.ts").Config, env: Record<string, string | undefined>): Promise<string[]> {
  try {
    const { daemonClient } = await import("./daemon-port.ts");
    const client = await daemonClient(cfg, env, 2000);
    try { return await hostReadiness(client); }
    finally { await client.close().catch(() => {}); }
  } catch {
    return ["home: not ready: cannot reach Paseo"];
  }
}
