import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { go } from "./state";

// A new agent, as Paseo starts one: a provider, a folder and what to do. The providers are read when the form opens.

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

/** Reads the providers that run here into `providers`, once a tab. */
export const loadProviders = operation({
  label: "paseo.new.providers.load",
  depends: {
    call: bridge.api["daemon.call"],
    providers: providers.controller,
    unprovided: unprovided.controller,
  },
  run: async ({ call, providers, unprovided }) => {
    if (providers.get() !== null) return { kind: "kept" } as const;

    const answer = await call.run({ input: { method: "listAvailableProviders", args: [] } });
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

/** The agent Paseo made, as its client gives it. */
const made = z.custom<Awaited<ReturnType<DaemonClient["createAgent"]>>>();

/**
 * Starts an agent in `cwd` with `provider`, told `prompt`; the tab opens its chat. Started from the chats on no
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
  }),
  depends: { call: bridge.api["daemon.call"], go },
  run: async (
    { call, go },
    { input: { provider, cwd, prompt, purpose = "", place = "agents" } },
  ) => {
    const labels = purpose.trim() ? { labels: { purpose: purpose.trim() } } : {};
    const answer = await call.run({
      input: { method: "createAgent", args: [{ provider, cwd, initialPrompt: prompt, ...labels }] },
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
