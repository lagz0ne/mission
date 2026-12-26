// What several commands read about the agents and workspaces of Paseo: the rows of "paseo ls", the mission a piece of
// metadata names, the workspace of a mission, how full the context of a lead is.
import { type Operation, operation } from "@tinkered/core";

import { cfg, host } from "./deps.ts";
import { farSpace } from "../../shared/far-lead.ts";
import { Die } from "./fail.ts";
import { agentRecords, type Mission } from "./ctx.ts";
import { text } from "./text.ts";
import type { PaseoPort, PortAgent, PortWorkspace } from "./types.ts";

/** The rows of "paseo ls -g --label ...": the agents with these labels; the running first, then the idle, then the rest;
 *  in each group the newest first. */
export const lsRows = operation({
  label: "agents.lsRows",
  run: (_, { input }: Operation.Ctx<{ A: readonly PortAgent[]; want?: Record<string, string> }>): PortAgent[] => {
    const rank: Record<string, number> = { running: 0, idle: 1 }, want = Object.entries(input.want ?? {});
    return input.A.filter((a) => want.every(([k, v]) => a.labels[k] === v)).map((a, i) => ({ a, i }))
      .sort((x, y) => (rank[x.a.status] ?? 999) - (rank[y.a.status] ?? 999) || Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i).map((e) => e.a);
  },
});

/** "<project>/<slug>" of the mission metadata of an agent or a workspace; "" when it names none. */
export const keyOf = operation({
  label: "agents.keyOf",
  depends: { text },
  run: ({ text: t }, { input: m }: Operation.Ctx<unknown>): string => {
    const p = t.get(m, "project"), s = t.get(m, "slug");
    return p && s ? `${t.S(p)}/${t.S(s)}` : "";
  },
});

/** Where a workspace is: "here" on this machine, "away" on a linked host, "unknown" when no daemon says. */
export type SpaceAt = "here" | "away" | "unknown";

/** Is this workspace on this machine? The port says which daemon holds it: the home or the other Paseo here, or a host. A
 *  port of one daemon, as a host's own, holds all that it lists. One on a host that went offline since is there still. */
export const spaceAt = operation({
  label: "agents.spaceAt",
  run: async (_, { input: { P, id } }: Operation.Ctx<{ P: Pick<PaseoPort, "workspaceHost">; id: string }>): Promise<SpaceAt> => {
    if (!P.workspaceHost) return "here";
    try { const at = await P.workspaceHost(id); return at === "home" || at === "" ? "here" : "away"; } catch { return "unknown"; }
  },
});

/** Of the workspaces that a port listed (W), the ones on this machine. One on a host can have a path of this machine, and no
 *  tag that says so: a start there that stopped half way, or a folder opened there by hand. One that no daemon speaks for is not
 *  taken as here; who asks what else uses a folder counts it (Site.spaces). */
export const spacesHere = operation({
  label: "agents.spacesHere",
  depends: { spaceAt },
  run: async (d, { input: { P, W } }: Operation.Ctx<{ P: Pick<PaseoPort, "workspaceHost">; W: readonly PortWorkspace[] }>): Promise<PortWorkspace[]> => {
    const at = await Promise.all(W.map((w) => d.spaceAt.run({ input: { P, id: w.id } })));
    return W.filter((_, i) => at[i] === "here");
  },
});

/** The workspace here whose metadata holds this mission. "" when there is none; two or more: the tool stops. */
export const wsFind = operation({
  label: "agents.wsFind",
  depends: { text, keyOf },
  run: ({ text: t, keyOf }, { input }: Operation.Ctx<{ W: readonly PortWorkspace[]; m: Mission }>): string => {
    const m = input.m, j = input.W.filter((w) => !farSpace(w) && keyOf.run({ input: w.metadata.mission }) === `${m.p}/${m.s}`);
    if (j.length > 1) throw new Die(`${m.p}/${m.s} has ${j.length} workspaces: ${j.map((w) => `${t.S(w.name)} (${t.S(w.id)})`).join(", ")}. Run: mission doctor`);
    return j[0]?.id ?? "";
  },
});

/** The tokens in the context of an agent at the last answer of the model, read from the end of its Claude transcript
 *  (a long session costs no more than a short one). 0 when it cannot be read. */
export const contextTokens = operation({
  label: "agents.contextTokens",
  depends: { cfg, host: host.required, agentRecords, text },
  run: ({ cfg, host, agentRecords, text: t }, { input: agentId }: Operation.Ctx<string>): number => {
    const h = host.get();
    try {
      const r = agentRecords.run({ input: { id: agentId, exact: true } })[0] ?? null, sid = t.get(t.get(r, "persistence"), "sessionId");
      if (r === null) return 0;
      const root = `${cfg.claudeHome}/projects`;
      let f = "";
      for (const d of h.list(root) ?? []) if (h.exists(`${root}/${d}/${t.S(sid)}.jsonl`)) { f = `${root}/${d}/${t.S(sid)}.jsonl`; break; }
      if (f === "") return 0;
      for (const l of h.linesFromEnd(f)) {
        if (!l.includes('"usage"')) continue;
        try {
          const j: unknown = JSON.parse(l), msg = t.get(j, "message"), u = t.get(msg, "usage");
          if (t.get(j, "type") === "assistant" && u && t.get(msg, "model") !== "<synthetic>")
            return (Number(t.get(u, "input_tokens")) || 0) + (Number(t.get(u, "cache_read_input_tokens")) || 0) + (Number(t.get(u, "cache_creation_input_tokens")) || 0);
        } catch { /* not a full line of JSON */ }
      }
      return 0;
    } catch { return 0; }
  },
});
