import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { readFault } from "./read-fault";
import { go } from "./state";

// A new agent, as Paseo starts one: a provider, a folder, what to do, and a model when one is picked. The providers are read when the form opens.

/** What the daemon lists: each provider, and whether it runs here. */
type Listed = Awaited<ReturnType<DaemonClient["listAvailableProviders"]>>;

/** The providers that run here, as the daemon last listed them; `null` until then. */
export const providers = data<readonly string[] | null>({
  label: "paseo.new.providers",
  initial: null,
});

/** A count of the provider reads begun: only the newest writes `providers`, an older one that ends later does not. */
export const providerTurn = data<number>({ label: "paseo.new.providers.turn", initial: 0 });

/** The provider each form's human chose by hand, by form: it stays shown when its harness leaves use. */
export const pickedProvider = data<Readonly<Record<string, string>>>({
  label: "paseo.new.picked",
  initial: {},
});

/** Why the providers did not come, when they did not. */
export const unprovided = data<string>({ label: "paseo.new.unprovided", initial: "" });

const listed = z.custom<Listed>();

/**
 * Reads the providers that run here into `providers`, once a tab. It writes only its own cell; the forms leave out a
 * provider on a harness not in use as they show it (harness.ts reads the harnesses on its own).
 */
export const loadProviders = operation({
  label: "paseo.new.providers.load",
  depends: {
    readFault,
    call: bridge.api["daemon.call"],
    turns: providerTurn.controller,
    providers: providers.controller,
    unprovided: unprovided.controller,
  },
  run: async ({ readFault, call, turns, providers, unprovided }) => {
    if (providers.get() !== null) return { kind: "kept" } as const;

    unprovided.set("");
    const turn = turns.get() + 1;
    turns.set(turn);
    const answer = await call
      .run({ input: { method: "listAvailableProviders", args: [] } })
      .catch(readFault);
    // a newer read began since: its answer is the one kept
    if (turns.get() !== turn) return { kind: "kept" } as const;

    switch (answer.kind) {
      case "failed":
        unprovided.set(answer.error);
        return answer;
      case "done": {
        const read = listed.parse(answer.value);
        providers.set(read.providers.filter((one) => one.available).map((one) => one.provider));
        return { kind: "read" } as const;
      }
    }
  },
});

/** The picker and form share the same permission until the form closes. */
export const pickedPermissions = data<Record<string, { provider: string; mode: string }>>({
  label: "paseo.new.permissions",
  initial: {},
});

export const pickProvider = operation({
  label: "paseo.new.pick",
  input: z.object({
    form: z.string(),
    provider: z.string(),
    mode: z.optional(z.string()),
    keepPermission: z.optional(z.boolean()),
  }),
  depends: { picked: pickedProvider.controller, permissions: pickedPermissions.controller },
  run: ({ picked, permissions }, { input }) => {
    const { [input.form]: _previous, ...rest } = permissions.get();
    if (input.mode !== undefined) rest[input.form] = { provider: input.provider, mode: input.mode };
    if (!input.keepPermission) permissions.set(rest);
    picked.set({ ...picked.get(), [input.form]: input.provider });
    return { kind: "picked" } as const;
  },
});

const choices = z.object({
  config: z.object({
    providers: z.optional(
      z.record(
        z.string(),
        z.object({
          enabled: z.optional(z.boolean()),
          extends: z.optional(z.string()),
          shownModels: z.optional(z.array(z.string())),
        }),
      ),
    ),
    agentProfiles: z.optional(
      z.array(
        z.object({
          provider: z.string(),
          id: z.string(),
          modeId: z.optional(z.string()),
          model: z.optional(z.string()),
          thinkingOptionId: z.optional(z.string()),
        }),
      ),
    ),
  }),
});

/** A provider's defaults: its Mission profile (model, thinking), and its first pin, the harness's default model. */
export const startDefaults = operation({
  label: "paseo.new.defaults",
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input: provider }: { input: string }) => {
    const read = await call.run({ input: { method: "getDaemonConfig", args: [] } });
    if (read.kind === "failed") return read;

    const config = choices.safeParse(read.value).data?.config;
    const profile = () =>
      config?.agentProfiles?.find(
        (one) => one.provider === provider && one.id === "mission-" + provider,
      );
    const sets = config?.providers ?? {};
    // the pins of the provider, else of its base: Engines > Harnesses writes both the same
    const base = () => sets[provider]?.extends ?? provider;
    const pins = () =>
      sets[provider]?.shownModels ?? sets[sets[provider]?.extends ?? provider]?.shownModels ?? [];
    return sets[provider]?.enabled === false
      ? ({ kind: "failed", error: "Profile disabled. Choose another account." } as const)
      : ({
          kind: "ready",
          profile: profile(),
          base: base(),
          pins: pins(),
        } as const);
  },
});

/** The models a provider lists for a folder: only their ids count here. */
const modelsSaid = z.object({ models: z.array(z.object({ id: z.string() })) });

/**
 * The model a start runs on: the one chosen (picked, or the account's default), else the first pin the provider lists
 * for this folder. Pins are written for the whole harness, from the models of every server, so a pin can be a model
 * this provider lacks. None listed (or no answer): undefined, and its own default runs.
 */
const firstPin = operation({
  label: "paseo.new.pin",
  depends: { call: bridge.api["daemon.call"] },
  run: async (
    { call },
    {
      input: { provider, cwd, chosen, pins },
    }: {
      input: { provider: string; cwd: string; chosen?: string; pins: readonly string[] };
    },
  ) => {
    if (chosen || !pins.length) return chosen;

    const answer = await call.run({
      input: { method: "listProviderModels", args: [provider, { cwd }] },
    });
    const listed = answer.kind === "done" ? modelsSaid.safeParse(answer.value).data?.models : [];
    const ids = (listed ?? []).map((one) => one.id);
    return pins.find((pin) => ids.includes(pin));
  },
});

/** The agent Paseo made, as its client gives it. */
const made = z.custom<Awaited<ReturnType<DaemonClient["createAgent"]>>>();

/**
 * Starts an agent in `cwd` with `provider`, told `prompt`, on `model` thinking `thinking` when they are given (else
 * the account's default, else the harness's first pin, else the provider's default); the tab opens its chat. Started from the chats on no
 * mission (`place`), it opens there, labelled with its `purpose` when it has one (src/chats/threads.ts).
 */
export const start = operation({
  label: "paseo.new.start",
  input: z.object({
    provider: z.string().check(z.minLength(1)),
    cwd: z.string().check(z.minLength(1)),
    prompt: z.string().check(z.minLength(1)),
    mode: z.optional(z.string()),
    wasMode: z.optional(z.string()),
    purpose: z.optional(z.string().check(z.maxLength(40))),
    place: z.optional(z.enum(["agents", "chats"])),
    model: z.optional(z.string()),
    thinking: z.optional(z.string()),
  }),
  depends: { call: bridge.api["daemon.call"], go, startDefaults, firstPin },
  run: async (
    { call, go, startDefaults, firstPin },
    {
      input: {
        provider,
        cwd,
        prompt,
        purpose = "",
        place = "agents",
        model,
        thinking,
        mode,
        wasMode,
      },
    },
  ) => {
    const defaults = await startDefaults.run({ input: provider });
    if (defaults.kind === "failed") return defaults;

    const changed = () =>
      (defaults.profile?.modeId ?? "") !== wasMode || (!mode && defaults.base !== "pi");
    if (changed()) {
      return { kind: "failed", error: "Check the permission and open the form again." } as const;
    }
    const selected = () => ({
      model: model || defaults.profile?.model,
      thinkingOptionId: thinking || (!model ? defaults.profile?.thinkingOptionId : undefined),
    });

    // no model picked and none on the account: the harness's first pin this provider has
    const chosen = await firstPin.run({
      input: { provider, cwd, chosen: selected().model, pins: defaults.pins },
    });
    const labels = purpose.trim() ? { labels: { purpose: purpose.trim() } } : {};
    // a model and its thinking only when picked: none, and the provider's default runs
    const picked = Object.fromEntries(
      Object.entries({ ...selected(), model: chosen, modeId: mode }).filter(([, value]) => value),
    );
    const answer = await call.run({
      input: {
        method: "createAgent",
        args: [
          {
            provider,
            cwd,
            initialPrompt: prompt,
            ...labels,
            ...picked,
          },
        ],
      },
    });
    switch (answer.kind) {
      case "failed":
        return answer;
      case "done": {
        const agent = made.parse(answer.value);
        go(`/${place}/${agent.id}`);
        return { kind: "started", id: agent.id } as const;
      }
    }
  },
});

// Back from /chats/$agent to /chats remounts the form. A submitted prompt and its lock
// belong to the tab. Only the form opened by the human should show.
export const scratchForm = data<{
  owner?: string;
  submitted?: () => { provider: string; prompt: string; mode: string; wasMode: string };
  error?: string;
}>({ label: "paseo.new.scratchForm", initial: {} });

/**
 * Starts a scratch chat (the human, 12-16: "no-man's land ... in a space where the write doesn't matter"; "the category
 * will be scratch"): the server makes it a new empty folder (src/chats/scratch.server.ts), and it starts there with the
 * purpose scratch, in the chats.
 */
export const startScratch = operation({
  label: "paseo.new.scratch",
  input: z.object({
    provider: z.string().check(z.minLength(1)),
    prompt: z.string().check(z.minLength(1)),
    mode: z.string(),
    wasMode: z.string(),
  }),
  depends: { make: bridge.api["scratch.make"], start },
  run: async ({ make, start }, { input: { provider, prompt, mode, wasMode } }) => {
    const folder = await make.run({ input: {} });
    if (folder.kind === "failed") return folder;

    return start.run({
      input: {
        provider,
        cwd: folder.cwd,
        prompt,
        mode,
        wasMode,
        purpose: "scratch",
        place: "chats",
      },
    });
  },
});
