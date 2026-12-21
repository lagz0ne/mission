import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { HarnessRead } from "./account-contract";
import { bridge } from "./bridge";
import { go } from "./state";

// A new agent, as Paseo starts one: a provider, a folder, what to do, and a model when one is picked. The providers are read when the form opens.

/** What the daemon lists: each provider, and whether it runs here. */
type Listed = Awaited<ReturnType<DaemonClient["listAvailableProviders"]>>;

/** The providers that run here, once read; `null` until then. */
export const providers = data<readonly string[] | null>({
  label: "paseo.new.providers",
  initial: null,
});

/**
 * The providers the form shows, in their first order: those in `providers`, and those a background read took away
 * while the form was open (shown as not available now, so a choice never switches by itself). `null` until read.
 */
export const offered = data<readonly string[] | null>({
  label: "paseo.new.offered",
  initial: null,
});

/** A count of the harness reads begun: only the newest read writes `harnessRows`, an older one that ends later does not. */
export const harnessTurn = data<number>({ label: "harness.turn", initial: 0 });

/** Why the providers did not come, when they did not. */
export const unprovided = data<string>({ label: "paseo.new.unprovided", initial: "" });

const listed = z.custom<Listed>();

/** The harnesses as last read (Engines > Harnesses, and each new-agent form); `loading` until the first read answers. */
export const harnessRows = data<HarnessRead | { kind: "loading" }>({
  label: "harness.rows",
  initial: { kind: "loading" },
});

/**
 * Reads the providers that run here into `providers`, once a tab. A provider on a harness not in use (no account on
 * any server, Engines > Harnesses) is left out, by this server's own providers; with no harnesses read yet, none is.
 * The form never waits on the harnesses: it takes the last read, and a read in the background brings both up to date.
 */
export const loadProviders = operation({
  label: "paseo.new.providers.load",
  depends: {
    call: bridge.api["daemon.call"],
    read: bridge.api["harness.read"],
    rows: harnessRows.controller,
    turns: harnessTurn.controller,
    providers: providers.controller,
    offered: offered.controller,
    unprovided: unprovided.controller,
  },
  run: async ({ call, read, rows, turns, providers, offered, unprovided }) => {
    if (providers.get() !== null) return { kind: "kept" } as const;

    unprovided.set("");
    const turn = turns.get() + 1;
    turns.set(turn);
    // the background read: a slow host holds up nothing, and a lost one is no error on any way out
    const fresh = read
      .run({ input: {} })
      .catch(() => ({ kind: "failed", error: "Connection lost." }) as const);
    const answer = await call.run({ input: { method: "listAvailableProviders", args: [] } });
    switch (answer.kind) {
      case "failed":
        unprovided.set(answer.error);
        return answer;
      case "done": {
        const here = listed
          .parse(answer.value)
          .providers.filter((one) => one.available)
          .map((one) => one.provider);
        const inUse = (said: HarnessRead | { kind: "loading" }) => {
          const unused =
            said.kind === "read"
              ? said.harnesses
                  .filter((one) => !one.inUse)
                  .flatMap((one) => one.servers.filter((at) => at.home))
                  .flatMap((at) => at.providers)
              : [];
          return here.filter((one) => !unused.includes(one));
        };
        const mine = inUse(rows.get());
        providers.set(mine);
        offered.set(mine);

        // only the newest read writes; a list read again since keeps its own
        void fresh.then((said) => {
          if (said.kind !== "read" || turns.get() !== turn) return;

          rows.set(said);
          if (providers.get() !== mine) return;

          const next = inUse(said);
          providers.set(next);
          offered.set([...mine, ...next.filter((one) => !mine.includes(one))]);
        });
        return { kind: "read" } as const;
      }
    }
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
    const pins = () =>
      sets[provider]?.shownModels ?? sets[sets[provider]?.extends ?? provider]?.shownModels ?? [];
    return sets[provider]?.enabled === false
      ? ({ kind: "failed", error: "Profile disabled. Choose another account." } as const)
      : ({ kind: "ready", profile: profile(), pins: pins() } as const);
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
    purpose: z.optional(z.string().check(z.maxLength(40))),
    place: z.optional(z.enum(["agents", "chats"])),
    model: z.optional(z.string()),
    thinking: z.optional(z.string()),
  }),
  depends: { call: bridge.api["daemon.call"], go, startDefaults, firstPin },
  run: async (
    { call, go, startDefaults, firstPin },
    { input: { provider, cwd, prompt, purpose = "", place = "agents", model, thinking } },
  ) => {
    const defaults = await startDefaults.run({ input: provider });
    if (defaults.kind === "failed") return defaults;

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
      Object.entries({ ...selected(), model: chosen }).filter(([, value]) => value),
    );
    const answer = await call.run({
      input: {
        method: "createAgent",
        args: [{ provider, cwd, initialPrompt: prompt, ...labels, ...picked }],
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
  }),
  depends: { make: bridge.api["scratch.make"], start },
  run: async ({ make, start }, { input: { provider, prompt } }) => {
    const folder = await make.run({ input: {} });
    if (folder.kind === "failed") return folder;

    return start.run({
      input: { provider, cwd: folder.cwd, prompt, purpose: "scratch", place: "chats" },
    });
  },
});
