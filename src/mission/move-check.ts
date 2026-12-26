import { operation, type Operation } from "@tinkered/core";
import type { FarLeadInfo, PaseoPort, PortAgent } from "./types.ts";

/** Read the lead on its own host. Keep the port for any further checks on that same connection. */
export const leadOnHost = operation({
  label: "migrate.leadOnHost",
  run: async (_d, { input: { port, far } }: Operation.Ctx<{ port: PaseoPort; far: FarLeadInfo }>) => {
    const T = await port.host?.(far.serverId).catch(() => null);
    if (!T) return null;
    const all = await T.agents("all").catch(() => null);
    return all === null ? null : { port: T, agent: all.find((x) => x.id === far.agentId) };
  },
});

/** Why a lead on its host is not idle ("" when it is): null, its host does not answer; undefined, it does not list it. */
export const idleSays = operation({
  label: "migrate.idleSays",
  run: (_d, { input: x }: Operation.Ctx<PortAgent | null | undefined>): string =>
    x === null ? "its host does not answer" : x === undefined ? "its host does not list it" : x.status === "running" || x.busy ? "it is in a turn: let it end the turn, then migrate again"
      : x.status !== "idle" ? `its status is ${x.status}: migrate when it is idle` : "",
});
