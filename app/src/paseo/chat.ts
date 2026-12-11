import { data, operation } from "@tinkered/core";

import { daemon } from "./daemon";
import { reach } from "./state";

/** An agent in the list: what a row and the chat's bar show, and what a slash command is told. */
export type Agent = {
  id: string;
  title: string;
  status: string;
  provider: string;
  project: string;
  workspaceId: string;
  cwd: string;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  attention: boolean;
  /** Its labels: a mission's lead has `role: lead`, `project` and `mission`. */
  labels: Readonly<Record<string, string>>;
};

export const agents = data<readonly Agent[]>({ label: "paseo.agents", initial: [] });

/** Reads the daemon's agents, newest first. */
export const listAgents = operation({
  label: "paseo.agents.list",
  depends: { daemon, agents: agents.controller, reach: reach.controller },
  run: async ({ daemon, agents, reach }) => {
    const answer = await daemon.agents().catch((error: unknown) => String(error));
    if (typeof answer === "string") {
      reach.set("out");
      return { kind: "unreachable", error: answer } as const;
    }

    reach.set("on");
    agents.set(
      answer.map(({ agent, project }) => ({
        id: agent.id,
        title: agent.title ?? "",
        status: agent.status,
        provider: agent.provider,
        project: project?.projectName ?? "",
        workspaceId: agent.workspaceId ?? "",
        cwd: agent.cwd,
        model: agent.model ?? null,
        createdAt: agent.createdAt,
        updatedAt: agent.updatedAt,
        attention: agent.requiresAttention ?? false,
        labels: agent.labels ?? {},
      })),
    );
    return { kind: "listed", agents: answer.length } as const;
  },
});
