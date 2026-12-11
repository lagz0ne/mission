import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";

// An agent's mode, model and thinking, set as Paseo's composer sets them. A provider's models are read when the human
// first opens the controls, once a tab.

/** What the daemon lists for a provider: its models, or why there are none. */
type Listed = Awaited<ReturnType<DaemonClient["listProviderModels"]>>;

/** A model a provider offers, with its thinking options. */
export type Model = NonNullable<Listed["models"]>[number];

/** Each provider's models, once read. */
export const models = data<Readonly<Record<string, readonly Model[]>>>({
  label: "paseo.chat.models",
  initial: {},
});

/** Why a provider listed no models, for each one that did not. */
export const unlisted = data<Readonly<Record<string, string>>>({
  label: "paseo.chat.unlisted",
  initial: {},
});

/** The daemon's answer, as its client types it. */
const listed = z.custom<Listed>();

/** Reads the provider's models (for the agent's folder) into `models`; a provider read once is not read again. */
export const loadModels = operation({
  label: "paseo.chat.models.load",
  input: z.object({ provider: z.string(), cwd: z.string() }),
  depends: {
    call: bridge.api["daemon.call"],
    models: models.controller,
    unlisted: unlisted.controller,
  },
  run: async ({ call, models, unlisted }, { input: { provider, cwd } }) => {
    if (models.get()[provider] !== undefined) return { kind: "kept" } as const;

    const answer = await call.run({
      input: { method: "listProviderModels", args: [provider, { cwd }] },
    });
    switch (answer.kind) {
      case "failed":
        unlisted.set({ ...unlisted.get(), [provider]: answer.error });
        return answer;
      case "done": {
        const read = listed.parse(answer.value);
        models.set({ ...models.get(), [provider]: read.models ?? [] });
        return { kind: "read" } as const;
      }
    }
  },
});

/** Sets one of the agent's provider features: a toggle on or off, a choice by its id. */
export const feature = operation({
  label: "paseo.chat.feature",
  input: z.object({
    agent: z.string(),
    provider: z.string(),
    id: z.string(),
    value: z.union([z.boolean(), z.string()]),
  }),
  depends: { call: bridge.api["daemon.call"] },
  run: ({ call }, { input: { agent, provider, id, value } }) =>
    call.run({
      input: {
        method: "setAgentFeature",
        args: [agent, id, value, { expectedProvider: provider }],
      },
    }),
});

/** The client's call for each control. */
const setters = {
  mode: "setAgentMode",
  model: "setAgentModel",
  thinking: "setAgentThinkingOption",
} as const;

/** Sets one control of the agent, as its provider knows it; Paseo refuses it if the agent moved to another provider. */
export const tune = operation({
  label: "paseo.chat.tune",
  input: z.object({
    agent: z.string(),
    provider: z.string(),
    what: z.enum(["mode", "model", "thinking"]),
    id: z.string(),
  }),
  depends: { call: bridge.api["daemon.call"] },
  run: ({ call }, { input: { agent, provider, what, id } }) =>
    call.run({
      input: { method: setters[what], args: [agent, id, { expectedProvider: provider }] },
    }),
});
