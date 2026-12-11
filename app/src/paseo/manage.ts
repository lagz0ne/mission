import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { go } from "./state";

// An agent's own actions, as Paseo has them: a new name, archive, and rewind to before a message.

/** Gives the agent a new name, as Paseo's rename does; the list and the chat take it from the daemon. */
export const rename = operation({
  label: "paseo.agent.rename",
  input: z.object({ agent: z.string(), name: z.string().check(z.minLength(1)) }),
  depends: { call: bridge.api["daemon.call"] },
  run: ({ call }, { input: { agent, name } }) =>
    call.run({ input: { method: "updateAgent", args: [agent, { name }] } }),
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
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input: { agent, message, mode } }) => {
    const answer = await call.run({
      input: { method: "rewindAgent", args: [agent, message, mode] },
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
  depends: { call: bridge.api["daemon.call"], go },
  run: async ({ call, go }, { input: { agent } }) => {
    const answer = await call.run({ input: { method: "archiveAgent", args: [agent] } });
    if (answer.kind === "done") go("/agents");
    return answer;
  },
});
