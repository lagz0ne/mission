import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agentCall } from "./homes";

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

/** The models pinned on each provider, in order (its harness's pins): they come first in the picker. */
export const pinned = data<Readonly<Record<string, readonly string[]>>>({
  label: "paseo.chat.pinned",
  initial: {},
});

/** The daemon's answer, as its client types it. */
const listed = z.custom<Listed>();

/** The pins in the daemon's config: a provider's own, else its harness's (what it extends). */
const pinsSaid = z.object({
  config: z.object({
    providers: z.catch(
      z.record(
        z.string(),
        z.object({
          extends: z.optional(z.string()),
          shownModels: z.optional(z.array(z.string())),
        }),
      ),
      {},
    ),
  }),
});

/** A provider's models with its pinned ones first, in pin order; then the rest as the daemon lists them. */
export const pinFirst = operation({
  label: "paseo.chat.models.pins",
  run: (_, { input }: { input: { models: readonly Model[]; pins: readonly string[] } }) => {
    const first = input.pins.flatMap((id) => input.models.filter((one) => one.id === id));
    return [...first, ...input.models.filter((one) => !input.pins.includes(one.id))];
  },
});

/** A provider's pins in a config answer: its own, else its harness's; none when the config does not read. */
export const pinsOf = operation({
  label: "paseo.chat.models.pinsOf",
  run: (_, { input: { config, provider } }: { input: { config: unknown; provider: string } }) => {
    const sets = pinsSaid.safeParse(config).data?.config.providers ?? {};
    const own = sets[provider] ?? {};
    const base = sets[own.extends ?? ""] ?? {};
    return own.shownModels ?? base.shownModels ?? [];
  },
});

/** Where a provider's models are kept: the provider's name, or the server and it when a server is named. */
export const modelsKey = operation({
  label: "paseo.chat.models.key",
  run: (_, { input: { server, provider } }: { input: { server?: string; provider: string } }) =>
    server ? JSON.stringify([server, provider]) : provider,
});

/**
 * Reads the provider's models (for the agent's folder) into `models`; a provider read once is not read again. One whose
 * read failed is not asked again by the reads ahead either (bugee's sweep of live 0543: each chat warmed asked again,
 * with the config, 128 times); `again`, a picker opened by hand, asks again.
 */
export const loadModels = operation({
  label: "paseo.chat.models.load",
  input: z.object({
    provider: z.string(),
    cwd: z.string(),
    server: z.optional(z.string()),
    again: z.optional(z.boolean()),
  }),
  depends: {
    call: bridge.api["daemon.call"],
    models: models.controller,
    unlisted: unlisted.controller,
    pinned: pinned.controller,
    pinFirst,
    pinsOf,
    modelsKey,
  },
  run: async (
    { call, models, unlisted, pinned, pinFirst, pinsOf, modelsKey },
    { input: { provider, cwd, server, again } },
  ) => {
    const key = modelsKey.run({ input: { server, provider } });
    if (models.get()[key] !== undefined) return { kind: "kept" } as const;

    const failed = unlisted.get()[key];
    if (failed !== undefined && !again) return { kind: "failed", error: failed } as const;

    // the pins come with the config of the same server; a config that does not read pins nothing
    const [config, answer] = await Promise.all([
      call.run({ input: { method: "getDaemonConfig", args: [], server } }),
      call.run({ input: { method: "listProviderModels", args: [provider, { cwd }], server } }),
    ]);
    switch (answer.kind) {
      case "failed":
        unlisted.set({ ...unlisted.get(), [key]: answer.error });
        return answer;
      case "done": {
        const read = listed.parse(answer.value);
        const said = config.kind === "done" ? config.value : null;
        const pins = pinsOf.run({ input: { config: said, provider } });

        pinned.set({ ...pinned.get(), [key]: pins });
        models.set({
          ...models.get(),
          [key]: pinFirst.run({ input: { models: read.models ?? [], pins } }),
        });

        // a read that worked ends an earlier failure's line
        const { [key]: _gone, ...rest } = unlisted.get();
        unlisted.set(rest);
        return { kind: "read" } as const;
      }
    }
  },
});

/** The model picker open now, as Paseo's: who it is for (an agent, or a new agent's form), the provider whose models it
 * lists, and the words searched. `null` when it is shut. */
export const picker = data<{
  for: string;
  provider: string;
  query: string;
  server?: string;
} | null>({
  label: "paseo.chat.picker",
  initial: null,
});

/** Opens the model picker for `for`, with `provider`'s models (read for the folder, once a tab). */
export const openPicker = operation({
  label: "paseo.chat.picker.open",
  input: z.object({
    for: z.string(),
    provider: z.string(),
    cwd: z.string(),
    server: z.optional(z.string()),
  }),
  depends: { picker: picker.controller, load: loadModels },
  run: ({ picker, load }, { input }) => {
    picker.set({ for: input.for, provider: input.provider, server: input.server, query: "" });
    const { provider, cwd, server } = input;
    return load.run({ input: { provider, cwd, server, again: true } });
  },
});

/** Keeps the models whose names hold `input`. */
export const searchPicker = operation({
  label: "paseo.chat.picker.search",
  input: z.string(),
  depends: { picker: picker.controller },
  run: ({ picker }, { input }) => {
    const now = picker.get();
    if (now) picker.set({ ...now, query: input });
  },
});

/** Shuts the model picker. */
export const closePicker = operation({
  label: "paseo.chat.picker.close",
  depends: { picker: picker.controller },
  run: ({ picker }) => {
    picker.set(null);
  },
});

/** Profiles are provider ids on the daemon that runs this chat, including custom accounts. */
export const chatProfiles = operation({
  label: "paseo.chat.profiles",
  input: z.string(),
  depends: { call: agentCall },
  run: async ({ call }, { input: agent }) => {
    const result = await call.run({ input: { agent, method: "listAvailableProviders", args: [] } });
    if (result.kind === "failed") return result;
    const list = z
      .object({ providers: z.array(z.object({ provider: z.string(), available: z.boolean() })) })
      .safeParse(result.value);
    if (!list.success) {
      return { kind: "failed", error: "Paseo returned an unreadable profile list." } as const;
    }
    return {
      kind: "read",
      profiles: list.data.providers.filter((one) => one.available).map((one) => one.provider),
    } as const;
  },
});

const selection = z.object({
  provider: z.string(),
  model: z.optional(z.string()),
  thinking: z.optional(z.string()),
});

export const nextProfiles = data<Readonly<Record<string, z.infer<typeof selection>>>>({
  label: "paseo.chat.nextProfiles",
  initial: {},
});

/** Paseo changes profiles with a message. Choosing one never starts a turn. */
export const planProfile = operation({
  label: "paseo.chat.planProfile",
  input: z.object({ agent: z.string(), choice: z.optional(selection) }),
  depends: { next: nextProfiles.controller, picker: picker.controller },
  run: ({ next, picker }, { input: { agent, choice } }) => {
    const { [agent]: _prior, ...others } = next.get();
    next.set(choice ? { ...others, [agent]: choice } : others);
    if (picker.get()?.for === agent) picker.set(null);
  },
});

/** A model a new agent's form picked, with how hard it thinks; for the provider it was picked from. */
export type Draft = { provider: string; model: string; thinking?: string };

/** Each new agent's form's model, by the form. */
export const drafts = data<Readonly<Record<string, Draft>>>({
  label: "paseo.new.models",
  initial: {},
});

/** Puts the model picked on the form `for`, for the provider the picker lists, and shuts the picker. */
export const draftModel = operation({
  label: "paseo.new.model",
  input: z.object({ for: z.string(), model: z.string(), thinking: z.optional(z.string()) }),
  depends: { drafts: drafts.controller, picker: picker.controller },
  run: ({ drafts, picker }, { input: { for: form, model, thinking } }) => {
    const open = picker.get();
    if (open?.for !== form) return;

    drafts.set({ ...drafts.get(), [form]: { provider: open.provider, model, thinking } });
    picker.set(null);
  },
});

/** Takes the model off the form `input`: its provider changed, so the provider's default runs. */
export const undraftModel = operation({
  label: "paseo.new.model.clear",
  input: z.string(),
  depends: { drafts: drafts.controller },
  run: ({ drafts }, { input }) => {
    drafts.set(Object.fromEntries(Object.entries(drafts.get()).filter(([form]) => form !== input)));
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
  depends: { call: agentCall },
  run: ({ call }, { input: { agent, provider, id, value } }) =>
    call.run({
      input: {
        agent,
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
  depends: { call: agentCall },
  run: ({ call }, { input: { agent, provider, what, id } }) =>
    call.run({
      input: { agent, method: setters[what], args: [agent, id, { expectedProvider: provider }] },
    }),
});

/**
 * Sets the agent's model from the picker, then how hard it thinks when the model has options (as Paseo's picker
 * does), and shuts the picker. A refusal leaves the picker open to say why.
 */
export const chooseModel = operation({
  label: "paseo.chat.model.choose",
  input: z.object({
    agent: z.string(),
    provider: z.string(),
    model: z.string(),
    thinking: z.optional(z.string()),
  }),
  depends: { tune, picker: picker.controller },
  run: async ({ tune, picker }, { input: { agent, provider, model, thinking } }) => {
    const set = await tune.run({ input: { agent, provider, what: "model", id: model } });
    if (set.kind === "failed") return set;

    if (thinking !== undefined) {
      const thought = await tune.run({
        input: { agent, provider, what: "thinking", id: thinking },
      });
      if (thought.kind === "failed") return thought;
    }
    // a slow answer shuts only its own picker, not one opened since
    if (picker.get()?.for === agent) picker.set(null);
    return { kind: "chosen" } as const;
  },
});
