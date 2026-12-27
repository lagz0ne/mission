import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { providerFamily } from "@repo/shared/provider-mode.ts";
import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agents } from "./chat";
import type { Agent } from "./contract";
import { agentCall, homes } from "./homes";
import { hostViews } from "./hosts";
import { permissions } from "./permission-rule";
import { readFault } from "./read-fault";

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

/** Families from the same server and config as the model list, for new doer permissions. */
export const modelBases = data<Record<string, Record<string, string>>>({
  label: "paseo.models.bases",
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
    bases: modelBases.controller,
    models: models.controller,
    unlisted: unlisted.controller,
    pinned: pinned.controller,
    pinFirst,
    pinsOf,
    modelsKey,
  },
  run: async (
    { call, bases, models, unlisted, pinned, pinFirst, pinsOf, modelsKey },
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
        const remember = () => {
          const providers = pinsSaid.safeParse(said).data?.config.providers;
          if (providers) {
            bases.set({
              ...bases.get(),
              [server ?? ""]: Object.fromEntries(
                Object.entries(providers).map(([id, p]) => [id, p.extends ?? id]),
              ),
            });
          }
        };
        remember();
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

const permission = z.object({ id: z.string(), label: z.string() });

export const selection = z.object({
  // Absent on old outbox entries. A switch needs a fresh pick if either value has changed.
  source: z.optional(z.object({ provider: z.string(), mode: z.nullable(z.string()) })),
  provider: z.string(),
  model: z.optional(z.string()),
  thinking: z.optional(z.string()),
  // null keeps an unset mode on the same tool. Older outboxes have no mode field at all.
  mode: z.nullish(z.string()),
  modes: z.optional(z.array(permission)),
});

export type Selection = z.infer<typeof selection>;

const modesSaid = z.object({
  modes: z.array(z.object({ id: z.string(), label: z.optional(z.string()) })),
  error: z.nullish(z.string()),
});

/** Resolve both profiles on the chat's own server. Only a listed mode can cross tools. */
export const chatProfiles = operation({
  label: "paseo.chat.profiles",
  input: z.object({
    agent: z.string(),
    from: z.string(),
  }),
  depends: { call: agentCall },
  run: async ({ call }, { input: { agent, from } }) => {
    const result = await call.run({ input: { agent, method: "listAvailableProviders", args: [] } });
    if (result.kind === "failed") return result;

    const list = z
      .object({ providers: z.array(z.object({ provider: z.string(), available: z.boolean() })) })
      .safeParse(result.value);
    if (!list.success) {
      return { kind: "failed", error: "Paseo returned an unreadable profile list." } as const;
    }

    const ids = new Set([
      from,
      ...list.data.providers.filter((one) => one.available).map((one) => one.provider),
    ]);

    const bases: Record<string, string> = {};
    if ([...ids].some((id) => !providerFamily(id))) {
      const read = await call.run({ input: { agent, method: "getDaemonConfig", args: [] } });
      const sets = pinsSaid.safeParse(read.kind === "done" ? read.value : null).data?.config
        .providers;
      Object.entries(sets ?? {}).forEach(([id, one]) => {
        if (one.extends) bases[id] = one.extends;
      });
    }

    return { kind: "read", profiles: [...ids], bases } as const;
  },
});

/** Read just one row. A slow profile must not hold up the rest of the list. */
export const profileChoice = operation({
  label: "paseo.chat.profileChoice",
  input: z.object({
    agent: z.string(),
    from: z.string(),
    mode: z.nullish(z.string()),
    cwd: z.string(),
    bases: z.record(z.string(), z.string()),
    provider: z.string(),
  }),
  depends: { call: agentCall, permissions },
  run: async ({ call, permissions }, { input, clock }): Promise<Selection | null> => {
    const { agent, from, mode, cwd, bases, provider } = input;
    const source = { provider: from, mode: mode ?? null };
    const family = providerFamily(from, bases);
    const target = providerFamily(provider, bases);
    if (provider === from) return { provider, source };
    if (!family || !target) return null;
    if (family === target) return { provider, source, mode: source.mode };

    const available = async () => {
      const stop = new AbortController();
      const late = clock.sleep(3000, stop.signal).then(
        () => null,
        () => null,
      );
      const ask = call.run({
        input: { agent, method: "listProviderModes", args: [provider, { cwd }] },
      });

      const answer = await Promise.race([ask, late]).finally(() => stop.abort());
      const read = modesSaid.safeParse(answer?.kind === "done" ? answer.value : null).data;
      return read?.modes.length && !read.error ? read.modes : null;
    };
    const listed = await available();
    if (!listed) return null;

    const cross = (list: NonNullable<typeof listed>) => {
      const review = permissions.resolve(target, list);
      const selected = permissions.transfer(family, target, mode ?? "", list);
      const modes = list.map(({ id, label }) => ({
        id,
        label: id === review ? permissions.label({ id }) : label || id,
      }));
      return { provider, source, mode: selected || undefined, modes };
    };
    return cross(listed);
  },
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

/** One control to set: the mode, the model or how hard it thinks by id, or a provider feature by its id and value. */
const control = z.union([
  z.object({ control: z.enum(["mode", "model", "thinking"]), value: z.string() }),
  z.object({
    control: z.literal("feature"),
    id: z.string(),
    value: z.union([z.boolean(), z.string()]),
  }),
]);

/**
 * A pick on its way (b-model-touch: the human, 12-23, a tap on a model was "super slow ... and awkward to see it
 * react"): its value, its turn (a newer pick of the same control wins), and whether the daemon took it.
 */
export type Pick = { value: string | boolean; turn: number; done: boolean };

/** Each agent's picks, by control (`model`, `thinking`, `mode`, `feature:<id>`): shown at once, before the daemon. */
export const picks = data<Readonly<Record<string, Readonly<Record<string, Pick>>>>>({
  label: "paseo.chat.picks",
  initial: {},
});

/** The turn of the last pick, so a newer pick of a control wins over an older one still on its way. */
const pickTurn = data<number>({ label: "paseo.chat.pickTurn", initial: 0 });

/**
 * The calls of each agent's picks on their way: a message sent right after a pick waits for them, so it goes to the
 * model picked (say).
 */
export const pickWaits = resource({
  label: "paseo.chat.pickWaits",
  factory: () => {
    const open = new Map<string, Promise<unknown>>();
    return {
      track: <T>(agent: string, work: Promise<T>) => {
        const chain = Promise.all([open.get(agent), work]).then(
          () => undefined,
          () => undefined,
        );
        open.set(agent, chain);
        void chain.then(() => {
          if (open.get(agent) === chain) open.delete(agent);
        });
        return work;
      },
      wait: (agent: string) => open.get(agent) ?? Promise.resolve(),
    };
  },
});

/** Settles one pick's controls: kept as taken (done), or left out; another pick's stay as they are. */
export const settlePicks = operation({
  label: "paseo.chat.picks.settle",
  input: z.object({ agent: z.string(), turn: z.number(), done: z.boolean() }),
  depends: { picks: picks.controller },
  run: ({ picks }, { input: { agent, turn, done } }) => {
    picks.update((all) => ({
      ...all,
      [agent]: Object.fromEntries(
        Object.entries(all[agent] ?? {}).flatMap(([key, one]) =>
          one.turn !== turn ? [[key, one]] : done ? [[key, { ...one, done }]] : [],
        ),
      ),
    }));
  },
});

/** How long a pick the daemon took is still shown, so the agent's update that follows does not flash the old value. */
const pickGrace = 1500;

/** The longest it is shown when that update is late, and how often the agent's own value is looked at meanwhile. */
const pickLate = 30_000;
const pickLook = 250;

/** The agent as its own server lists it now, its picks aside; none when Mission does not have it. */
export const listedNow = operation({
  label: "paseo.chat.picks.listed",
  depends: {
    agents: agents.controller,
    homes: homes.controller,
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    views: hostViews.controller,
  },
  run: ({ agents, homes, leads, doers, views }, { input: id }: { input: string }) => {
    const all = homes.get();
    const host = Object.hasOwn(all, id) ? all[id] : "";
    if (!host) return agents.get().find((one) => one.id === id);

    const far = [...leads.get(), ...doers.get()].filter((one) => one.server === host);
    const seen = [...far.map((one) => one.agent), ...(views.get()[host]?.agents ?? [])];
    return seen.find((one) => one.id === id);
  },
});

/** What the agent itself says of these controls now; none when Mission does not have the agent. */
const ownValues = operation({
  label: "paseo.chat.picks.own",
  depends: { listedNow },
  run: (
    { listedNow },
    {
      input: { agent, sets },
    }: { input: { agent: string; sets: readonly z.infer<typeof control>[] } },
  ) => {
    const row = listedNow.run({ input: agent });
    return row
      ? sets.map((one) =>
          one.control === "feature"
            ? row.features?.find((each) => each.id === one.id)?.value
            : row[one.control],
        )
      : undefined;
  },
});

/**
 * Waits while the agent still says the value from before the pick (`was`): its update comes after the daemon's answer,
 * and on a slow link or a busy server later than the short while. Any new value ends the wait, also another than picked.
 */
const pickSaid = operation({
  label: "paseo.chat.picks.said",
  depends: { ownValues },
  run: async (
    { ownValues },
    {
      input: { agent, sets, was },
      clock,
    }: {
      input: {
        agent: string;
        sets: readonly z.infer<typeof control>[];
        was: ReturnType<typeof ownValues.run>;
      };
      clock: { sleep: (ms: number) => Promise<void> };
    },
  ) => {
    const late = () => {
      const now = ownValues.run({ input: { agent, sets } });
      return now && was && sets.some((one, at) => now[at] === was[at] && now[at] !== one.value);
    };
    for (let left = pickLate - pickGrace; left > 0 && late(); left -= pickLook) {
      await clock.sleep(pickLook);
    }
  },
});

/** Sets one control of pick `turn`; one a newer pick has taken since is not sent (that pick sends its own). */
export const sendPick = operation({
  label: "paseo.chat.picks.sendOne",
  input: z.object({ agent: z.string(), provider: z.string(), one: control, turn: z.number() }),
  depends: { tune, feature, picks: picks.controller },
  run: ({ tune, feature, picks }, { input: { agent, provider, one, turn } }) => {
    const key = one.control === "feature" ? `feature:${one.id}` : one.control;
    if ((picks.get()[agent]?.[key]?.turn ?? turn) > turn) return { kind: "skipped" } as const;

    return one.control === "feature"
      ? feature.run({ input: { agent, provider, id: one.id, value: one.value } })
      : tune.run({ input: { agent, provider, what: one.control, id: one.value } });
  },
});

/** Sets the controls of pick `turn` one after the other, as the daemon's client does; the first refusal stops it. */
export const sendPicks = operation({
  label: "paseo.chat.picks.send",
  input: z.object({
    agent: z.string(),
    provider: z.string(),
    sets: z.array(control),
    turn: z.number(),
  }),
  depends: { sendPick },
  run: async ({ sendPick }, { input: { sets, ...rest } }) => {
    for (const one of sets) {
      const answer = await sendPick.run({ input: { ...rest, one } });
      if (answer.kind === "failed") return answer;
    }
    return { kind: "sent" } as const;
  },
});

/**
 * Picks controls of the agent: shown at once (picks), then set on the daemon. Taken, the pick stays a short while and
 * until the agent says its new value (pickSaid), then the agent's own value shows; refused, or with the tab's link broken
 * (readFault), the old value comes back and the answer says why. A newer pick of the same control is not touched by an
 * older one's answer.
 */
export const pick = operation({
  label: "paseo.chat.pick",
  input: z.object({ agent: z.string(), provider: z.string(), sets: z.array(control) }),
  depends: {
    readFault,
    send: sendPicks,
    settle: settlePicks,
    picks: picks.controller,
    turn: pickTurn.controller,
    waits: pickWaits,
    ownValues,
    pickSaid,
  },
  run: async (
    { readFault, send, settle, picks, turn, waits, ownValues, pickSaid },
    { input, clock },
  ) => {
    const { agent, sets } = input;
    const was = ownValues.run({ input: { agent, sets } });
    const mine = turn.get() + 1;
    turn.set(mine);
    picks.update((all) => ({
      ...all,
      [agent]: {
        ...all[agent],
        ...Object.fromEntries(
          // a control's key: its name, a feature as `feature:<id>`
          sets.map((one) => [
            one.control === "feature" ? `feature:${one.id}` : one.control,
            { value: one.value, turn: mine, done: false },
          ]),
        ),
      },
    }));

    // one agent's picks go one after the other: an older pick's last call never lands after a newer one's
    const before = waits.wait(agent);
    const answer = await waits.track(
      agent,
      before.then(() => send.run({ input: { ...input, turn: mine } })).catch(readFault),
    );
    if (answer.kind === "failed") {
      settle.run({ input: { agent, turn: mine, done: false } });
      return answer;
    }

    settle.run({ input: { agent, turn: mine, done: true } });
    await clock.sleep(pickGrace);
    await pickSaid.run({ input: { agent, sets, was } });
    settle.run({ input: { agent, turn: mine, done: false } });
    return { kind: "chosen" } as const;
  },
});

/**
 * How an agent shows with its picks: each control as picked, and `pending`, the controls the daemon has not taken
 * yet (a quiet look until it does).
 */
export const pickView = resource({
  label: "paseo.chat.pickView",
  factory: () => ({
    blocked: (choice?: Selection, row?: Agent, mine?: Readonly<Record<string, Pick>>) => {
      if (!choice) return;
      const { source, mode } = choice;
      const picked = mine?.mode;

      // A local change can have been accepted while the live row still has the old permission.
      const same = () =>
        source &&
        source.provider === row?.provider &&
        source.mode === (row.mode ?? null) &&
        (!picked || picked.value === source.mode);
      if (!same()) return "choose the profile again";
      return mode === undefined ? "choose a permission" : undefined;
    },
    of: (row: Agent, mine: Readonly<Record<string, Pick>>) => {
      // the model, thinking and mode picked, each by its name in Agent
      const said = Object.fromEntries(
        ["model", "thinking", "mode"].flatMap((key) => {
          const value = mine[key]?.value;
          return typeof value === "string" ? [[key, value]] : [];
        }),
      );
      const features = row.features?.map((one) => {
        const value = mine[`feature:${one.id}`]?.value;
        if (value === undefined) return one;

        return one.type === "toggle"
          ? { ...one, value: typeof value === "boolean" ? value : one.value }
          : { ...one, value: typeof value === "string" ? value : one.value };
      });
      return {
        row: {
          ...row,
          ...said,
          ...(features ? { features } : {}),
        },
        pending: Object.entries(mine).flatMap(([key, one]) => (one.done ? [] : [key])),
      };
    },
  }),
});

/**
 * Sets the agent's model from the picker, then how hard it thinks when the model has options (as Paseo's picker
 * does). The picker shuts at once and the pick shows (pick); a refusal puts the old model back and says why.
 */
export const chooseModel = operation({
  label: "paseo.chat.model.choose",
  input: z.object({
    agent: z.string(),
    provider: z.string(),
    model: z.string(),
    thinking: z.optional(z.string()),
  }),
  depends: { pick, picker: picker.controller },
  run: ({ pick, picker }, { input: { agent, provider, model, thinking } }) => {
    if (picker.get()?.for === agent) picker.set(null);
    const sets = [
      { control: "model" as const, value: model },
      ...(thinking === undefined ? [] : [{ control: "thinking" as const, value: thinking }]),
    ];
    return pick.run({ input: { agent, provider, sets } });
  },
});
