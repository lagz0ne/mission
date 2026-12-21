import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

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

/** Why the providers did not come, when they did not. */
export const unprovided = data<string>({ label: "paseo.new.unprovided", initial: "" });

const listed = z.custom<Listed>();

/**
 * Reads the providers that run here into `providers`, once a tab. A provider on a harness not in use (no account on
 * any server, Engines > Harnesses) is left out; when the harnesses cannot be read, none is left out.
 */
export const loadProviders = operation({
  label: "paseo.new.providers.load",
  depends: {
    call: bridge.api["daemon.call"],
    harnesses: bridge.api["harness.read"],
    providers: providers.controller,
    unprovided: unprovided.controller,
  },
  run: async ({ call, harnesses, providers, unprovided }) => {
    if (providers.get() !== null) return { kind: "kept" } as const;

    unprovided.set("");
    const [answer, said] = await Promise.all([
      call.run({ input: { method: "listAvailableProviders", args: [] } }),
      harnesses.run({ input: {} }).catch(() => ({ kind: "failed", error: "" }) as const),
    ]);
    const unused =
      said.kind === "read"
        ? said.harnesses.filter((one) => !one.inUse).flatMap((one) => one.providers)
        : [];
    switch (answer.kind) {
      case "failed":
        unprovided.set(answer.error);
        return answer;
      case "done": {
        const read = listed.parse(answer.value);
        providers.set(
          read.providers
            .filter((one) => one.available && !unused.includes(one.provider))
            .map((one) => one.provider),
        );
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
    const pin = () =>
      (sets[provider]?.shownModels ?? sets[sets[provider]?.extends ?? provider]?.shownModels)?.[0];
    return sets[provider]?.enabled === false
      ? ({ kind: "failed", error: "Profile disabled. Choose another account." } as const)
      : ({ kind: "ready", profile: profile(), pin: pin() } as const);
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
  depends: { call: bridge.api["daemon.call"], go, startDefaults },
  run: async (
    { call, go, startDefaults },
    { input: { provider, cwd, prompt, purpose = "", place = "agents", model, thinking } },
  ) => {
    const defaults = await startDefaults.run({ input: provider });
    if (defaults.kind === "failed") return defaults;
    const selected = () => ({
      model: model || defaults.profile?.model || defaults.pin,
      thinkingOptionId: thinking || (!model ? defaults.profile?.thinkingOptionId : undefined),
    });

    const labels = purpose.trim() ? { labels: { purpose: purpose.trim() } } : {};
    // a model and its thinking only when picked: none, and the provider's default runs
    const picked = Object.fromEntries(Object.entries(selected()).filter(([, value]) => value));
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
