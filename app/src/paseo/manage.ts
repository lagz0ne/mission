import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agentCall } from "./homes";
import { agents } from "./chat";
import { go } from "./state";

// An agent's own actions, as Paseo has them: a new name, archive, rewind to before a message, and fork after a reply.

/** Gives the agent a new name, as Paseo's rename does; the list and the chat take it from the daemon. */
export const rename = operation({
  label: "paseo.agent.rename",
  input: z.object({ agent: z.string(), name: z.string().check(z.minLength(1)) }),
  depends: { call: agentCall },
  run: ({ call }, { input: { agent, name } }) =>
    call.run({ input: { agent, method: "updateAgent", args: [agent, { name }] } }),
});

/**
 * Sets what a chat on no mission is for: its Paseo label `purpose` (src/chats/threads.ts), as
 * `paseo agent update <id> --label purpose=<word>` does. Paseo merges labels, and its wire takes only words, so ""
 * clears it: the chats read an empty purpose as none. Its other labels stay.
 */
export const setPurpose = operation({
  label: "paseo.agent.purpose",
  input: z.object({ agent: z.string(), purpose: z.string().check(z.maxLength(40)) }),
  depends: { call: agentCall },
  run: ({ call }, { input: { agent, purpose } }) =>
    call.run({
      input: { agent, method: "updateAgent", args: [agent, { labels: { purpose: purpose.trim() } }] },
    }),
});

/** What the daemon says of a rewind. */
const rewound = z.custom<{ ok: boolean; error: string | null }>();

/** Takes the agent back to before the human's message `message`: its conversation, its files, or both. */
export const rewind = operation({
  label: "paseo.agent.rewind",
  input: z.object({
    agent: z.string(),
    message: z.string(),
    mode: z.enum(["conversation", "files", "both"]),
  }),
  depends: { call: agentCall },
  run: async ({ call }, { input: { agent, message, mode } }) => {
    const answer = await call.run({
      input: { agent, method: "rewindAgent", args: [agent, message, mode] },
    });
    switch (answer.kind) {
      case "failed":
        return answer;
      case "done": {
        const told = rewound.parse(answer.value);
        return told.ok
          ? ({ kind: "rewound" } as const)
          : ({ kind: "failed", error: told.error ?? "Paseo did not rewind" } as const);
      }
    }
  },
});

/** Archives the agent: it leaves the list (Paseo keeps its history), and the tab goes back to the agents. */
export const archive = operation({
  label: "paseo.agent.archive",
  input: z.object({ agent: z.string() }),
  depends: { call: agentCall, go },
  run: async ({ call, go }, { input: { agent } }) => {
    const answer = await call.run({ input: { agent, method: "archiveAgent", args: [agent] } });
    if (answer.kind === "done") go("/agents");
    return answer;
  },
});

/** The chat up to a reply, as the daemon gives it for a fork: one text attachment, or none. */
type Context = Awaited<ReturnType<DaemonClient["buildAgentForkContext"]>>;

const context = z.custom<Context>();

/** The agent Paseo made. */
const made = z.custom<{ id: string }>();

/**
 * Forks the chat after the agent's reply `message`, as Paseo's fork does: a new agent with the same provider, folder,
 * workspace, mode, model and thinking is given the chat up to that reply, then `prompt`. The tab opens its chat.
 */
export const fork = operation({
  label: "paseo.agent.fork",
  input: z.object({
    agent: z.string(),
    message: z.string(),
    prompt: z.string().check(z.minLength(1)),
  }),
  depends: { call: bridge.api["daemon.call"], agents: agents.controller, go },
  run: async ({ call, agents, go }, { input: { agent, message, prompt } }) => {
    const source = agents.get().find((one) => one.id === agent);
    if (!source) return { kind: "failed", error: "This agent is no longer listed" } as const;

    const read = await call.run({
      input: { method: "buildAgentForkContext", args: [agent, { boundaryMessageId: message }] },
    });
    if (read.kind === "failed") return read;

    const attachment = context.parse(read.value).attachment;
    if (!attachment) return { kind: "failed", error: "Paseo gave no chat to fork" } as const;

    // what the source runs with; a setting it does not have is left to the provider
    const setup = Object.fromEntries(
      Object.entries({
        workspaceId: source.workspaceId,
        modeId: source.mode,
        model: source.model,
        thinkingOptionId: source.thinking,
      }).filter(([, value]) => value),
    );
    const answer = await call.run({
      input: {
        method: "createAgent",
        args: [
          {
            ...setup,
            provider: source.provider,
            cwd: source.cwd,
            initialPrompt: prompt,
            attachments: [attachment],
          },
        ],
      },
    });
    if (answer.kind === "failed") return answer;

    const id = made.parse(answer.value).id;
    go(`/agents/${id}`);
    return { kind: "forked", id } as const;
  },
});
