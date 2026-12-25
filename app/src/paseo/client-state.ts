import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  createEntityRefs,
  type PluginClientSnapshot,
  type PluginClientStateSource,
} from "@getpaseo/plugin/client/host";
import { resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { agents } from "./chat";
import type { Agent } from "./contract";
import { homes } from "./homes";
import { hostViews } from "./hosts";
import { paseoLinks } from "./links";

/** Paseo's words for how an agent is; any other word reads as idle. */
const statuses = ["initializing", "idle", "running", "error", "closed"] as const;

/**
 * What a plugin's state hooks read (SDKC/client-state.ts): `useAgent` gives the chat's own agent, also one on a linked
 * server. Workspaces, projects and terminals are empty: no plugin Mission runs asks for them yet.
 */
export const clientState = resource({
  label: "paseo.clientState",
  depends: {
    agents: agents.controller,
    doers: bridge.live.farDoers.where({}),
    homes: homes.controller,
    leads: bridge.live.farLeads.where({}),
    links: paseoLinks,
    views: hostViews.controller,
  },
  factory: ({ agents, doers, homes, leads, links, views }): PluginClientStateSource => {
    const refs = createEntityRefs();
    // One snapshot object, so a plugin's selector sees no change and draws nothing again.
    const empty: PluginClientSnapshot = { workspaces: [], agents: [], projects: [], terminals: [] };
    // One snapshot for each agent as it is now: React reads it again on every draw and expects the same object.
    const kept = new WeakMap<Agent, PluginAgentSnapshot>();

    const fresh = (agent: Agent, hostId: string): PluginAgentSnapshot => {
      const parent = agent.labels["paseo.parent-agent-id"] ?? null;
      return {
        ref: refs.agent(hostId, agent.id),
        hostId,
        workspace: refs.workspace(hostId, agent.workspaceId),
        parentAgent: parent ? refs.agent(hostId, parent) : null,
        id: agent.id,
        workspaceId: agent.workspaceId,
        provider: agent.provider,
        status: statuses.find((status) => status === agent.status) ?? "idle",
        backgroundWork: { count: agent.background ?? 0 },
        background: false,
        createdAt: agent.createdAt,
        updatedAt: agent.updatedAt,
        lastActivityAt: agent.updatedAt,
        title: agent.title,
        cwd: agent.cwd,
        model: agent.model,
        currentModeId: agent.mode ?? null,
        thinkingOptionId: agent.thinking ?? null,
        requiresAttention: agent.attention,
        attentionReason: null,
        parentAgentId: parent,
        labels: agent.labels,
        metadata: {},
      };
    };

    const snapshot = (agent: Agent, hostId: string) => {
      const before = kept.get(agent);
      if (before?.hostId === hostId) return before;

      const now = fresh(agent, hostId);
      kept.set(agent, now);
      return now;
    };

    return {
      subscribe: (listener) => {
        const stops = [agents, doers, homes, leads, views].map((cell) => cell.watch(listener));
        return () => stops.forEach((stop) => stop());
      },
      getAgent: (ref) => {
        const found = links.agent(typeof ref === "string" ? ref : ref.id);
        return found ? snapshot(found.agent, found.host || "local") : null;
      },
      getWorkspace: () => null,
      getProject: () => null,
      getTerminal: () => null,
      getSnapshot: () => empty,
    };
  },
});
