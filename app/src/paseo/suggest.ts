import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { loadSlashes, slashes, unslashed } from "./slash";
import { running } from "./state";

// What the box offers while you type, as Paseo's composer does: a message that starts with / lists the agent's own
// commands and the plugins'; a word that starts with @ lists files of the agent's folder (the daemon's fuzzy search).
// Nothing shows until you type one. The files a search found are kept, so the same words show at once, then fresh.

/** One thing to put in the box: what the list shows, and the text it puts in place of the typed word. */
export type Hint = { key: string; text: string; about: string; insert: string };

/** The list over the box: for which agent, the typed word it replaces (from, to), the one chosen, and why it is short. */
export type Offer = {
  agent: string;
  server?: string;
  from: number;
  to: number;
  hints: readonly Hint[];
  at: number;
  error: string;
  /** The search this list waits on: a later key's search makes an earlier answer old. */
  want: string;
};

export const offer = data<Offer | null>({ label: "paseo.composer.offer", initial: null });

/** The files each search found, by folder and words. */
export const seen = data<Readonly<Record<string, readonly Hint[]>>>({
  label: "paseo.composer.seen",
  initial: {},
});

/** The daemon's answer to a file search. */
const found = z.custom<{
  entries: readonly { path: string; kind: "file" | "directory" }[];
  error: string | null;
}>();

/** Lists the commands that start with or hold the typed word: the agent's own (read once), then the plugins'. */
export const offerCommands = operation({
  label: "paseo.composer.commands",
  input: z.object({ agent: z.string(), query: z.string(), to: z.number() }),
  depends: {
    load: loadSlashes,
    slashes: slashes.controller,
    unslashed: unslashed.controller,
    running: running.controller,
    offer: offer.controller,
  },
  run: async ({ load, slashes, unslashed, running, offer }, { input: { agent, query, to } }) => {
    if (slashes.get()[agent] === undefined) {
      const want = JSON.stringify([agent, to, query]);
      offer.set({ agent, from: 0, to, hints: [], at: 0, error: "", want });
      await load.run({ input: { agent } });
      // a later key asked again, or the list closed: this answer is old
      if (offer.get()?.want !== want) return { kind: "stale" } as const;
    }

    const own = (slashes.get()[agent] ?? []).map((command) => ({
      key: command.name,
      text: `/${command.name}`,
      about: command.description,
      insert: `/${command.name} `,
    }));
    const plugins = Object.values(running.get()).flatMap((one) =>
      one.items.flatMap((item) =>
        item.slot === "slash"
          ? [
              {
                key: item.name,
                text: `/${item.name}`,
                about: one.installation.i18n.resolve(item.description),
                insert: `/${item.name} `,
              },
            ]
          : [],
      ),
    );
    const word = query.toLowerCase();
    const hints = [...own, ...plugins]
      .filter((hint) => hint.key.toLowerCase().includes(word))
      .sort((a, b) => Number(!a.key.startsWith(word)) - Number(!b.key.startsWith(word)));
    offer.set({ agent, from: 0, to, hints, at: 0, error: unslashed.get()[agent] ?? "", want: "" });
    return { kind: "commands", count: hints.length } as const;
  },
});

/** A linked host may have a different checkout under the very same path. */
const fileKey = operation({
  label: "paseo.composer.files.key",
  run: (
    _,
    { input: { server, cwd, query } }: { input: { server?: string; cwd: string; query: string } },
  ) => (server ? JSON.stringify([server, cwd, query]) : cwd + "\n" + query),
});

/** Searches the folder's files and folders for the words, and keeps what it found. */
export const readFiles = operation({
  label: "paseo.composer.files.read",
  input: z.object({ cwd: z.string(), server: z.optional(z.string()), query: z.string() }),
  depends: { call: bridge.api["daemon.call"], fileKey, seen: seen.controller },
  run: async ({ call, seen, fileKey }, { input: { cwd, query, server } }) => {
    const answer = await call.run({
      input: {
        method: "getDirectorySuggestions",
        server,
        args: [
          {
            query,
            cwd,
            includeFiles: true,
            includeDirectories: true,
            matchMode: "fuzzy",
            limit: 20,
          },
        ],
      },
    });
    if (answer.kind === "failed") return answer;

    const read = found.parse(answer.value);
    if (read.error) return { kind: "failed", error: read.error } as const;

    const hints = read.entries.map((entry) => ({
      key: entry.path,
      text: entry.kind === "directory" ? `${entry.path}/` : entry.path,
      about: "",
      insert: `@${entry.path} `,
    }));
    seen.set({ ...seen.get(), [fileKey.run({ input: { cwd, query, server } })]: hints });
    return { kind: "read", hints } as const;
  },
});

/** Lists the files for the typed @word: what an earlier search found at once, then the daemon's answer. */
export const offerFiles = operation({
  label: "paseo.composer.files",
  input: z.object({
    agent: z.string(),
    cwd: z.string(),
    server: z.optional(z.string()),
    query: z.string(),
    to: z.number(),
  }),
  depends: { read: readFiles, fileKey, seen: seen.controller, offer: offer.controller },
  run: async ({ read, seen, offer, fileKey }, { input: { agent, cwd, query, to, server } }) => {
    const want = JSON.stringify([agent, server, cwd, to, query]);
    const shown = { agent, server, from: to - query.length - 1, to, at: 0, error: "", want };
    const kept = seen.get()[fileKey.run({ input: { cwd, query, server } })];
    const prior = () => {
      const previous = offer.get();
      return previous?.agent === agent && previous.server === server ? previous.hints : [];
    };
    offer.set({ ...shown, hints: kept ?? prior() });

    const answer = await read.run({ input: { cwd, query, server } });
    // a later key asked again, or the list closed: this answer is old
    if (offer.get()?.want !== want) return { kind: "stale" } as const;

    if (answer.kind === "failed") {
      const stale = server ? kept : undefined;
      offer.set({
        ...shown,
        hints: stale ?? [],
        error: stale ? "Stale · " + answer.error : answer.error,
      });
      return answer;
    }

    offer.set({ ...shown, hints: answer.hints });
    return { kind: "files", count: answer.hints.length } as const;
  },
});

/** Moves the chosen line of the list up or down, round at the ends. */
export const stepOffer = operation({
  label: "paseo.composer.step",
  input: z.number(),
  depends: { offer: offer.controller },
  run: ({ offer }, { input: by }) => {
    const now = offer.get();
    if (!now?.hints.length) return { kind: "none" } as const;

    const at = (now.at + by + now.hints.length) % now.hints.length;
    offer.set({ ...now, at });
    return { kind: "moved", at } as const;
  },
});

/** Closes the list. */
export const unoffer = operation({
  label: "paseo.composer.unoffer",
  depends: { offer: offer.controller },
  run: ({ offer }) => {
    offer.set(null);
  },
});
