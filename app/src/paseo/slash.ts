import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agentCall } from "./homes";

// The agent's own slash commands and skills, as its provider lists them for Paseo's composer. They are read when the
// human first opens the list, once a tab for each agent.

/** What the daemon lists for an agent: its commands, or why there are none. */
type Listed = Awaited<ReturnType<DaemonClient["listCommands"]>>;

/** A command the agent's provider takes: its name, what it does, the words it wants after it. */
export type Command = Listed["commands"][number];

/** Each agent's commands, once read. */
export const slashes = data<Readonly<Record<string, readonly Command[]>>>({
  label: "paseo.chat.slashes",
  initial: {},
});

/** Why an agent's commands did not come, for each one whose did not. */
export const unslashed = data<Readonly<Record<string, string>>>({
  label: "paseo.chat.unslashed",
  initial: {},
});

/** The daemon's answer, as its client types it. */
const listed = z.custom<Listed>();

/** Reads the agent's commands into `slashes`; an agent read once is not read again. */
export const loadSlashes = operation({
  label: "paseo.chat.slashes.load",
  input: z.object({ agent: z.string() }),
  depends: {
    call: agentCall,
    slashes: slashes.controller,
    unslashed: unslashed.controller,
  },
  run: async ({ call, slashes, unslashed }, { input: { agent } }) => {
    if (slashes.get()[agent] !== undefined) return { kind: "kept" } as const;

    const answer = await call.run({
      input: { agent, method: "listCommands", args: [{ agentId: agent }] },
    });
    switch (answer.kind) {
      case "failed":
        unslashed.set({ ...unslashed.get(), [agent]: answer.error });
        return answer;
      case "done": {
        const read = listed.parse(answer.value);
        slashes.set({ ...slashes.get(), [agent]: read.commands });
        if (read.error) unslashed.set({ ...unslashed.get(), [agent]: read.error });
        return { kind: "read" } as const;
      }
    }
  },
});
