import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { chatPlace } from "./chat-place";
import { FILE_MAX, FILE_MAX_MB, type SentFile } from "./file-contract";
import { homes } from "./homes";

// The files on the human's messages that are no picture (pictures go inside the message: feed.ts, attach). Each goes up
// at once to the Paseo that holds the agent, by Mission's server (file-contract.ts), and the message names it. A
// message sent before its files are up stands in the chat and waits for them (sending.ts): it never goes without one.

export type MessageFile = {
  agent: string;
  id: string;
  /** the order they were added in */
  at: number;
  name: string;
  size: number;
  mimeType: string;
  /** the message it goes with (its id in the outbox); "": the next one, in the box */
  message: string;
  stand: "going" | "ready" | "failed";
  /** why it failed, in plain words */
  why: string;
  /** the raw reason, for the title */
  reason: string;
  /** this tab can send it up again; not a folder, one too large, or one a reload took from the tab */
  again: boolean;
  /** the host it went to; none: home */
  server?: string;
  /** where its Paseo has it, once it is up */
  file?: SentFile;
};

export const messageFiles = data({
  label: "paseo.chat.files",
  mode: "keyed",
  key: (one: MessageFile) => ({ agent: one.agent, id: one.id }),
});

const fileKey = z.object({ agent: z.string(), id: z.string() });

/** How many go up at once: the server takes a few from all tabs together. */
const LANES = 3;

/** The files themselves, by id, while the tab may send them: never in a cell, a store or a log. */
export const heldFiles = resource({
  label: "paseo.chat.files.held",
  factory: () => {
    const held = new Map<string, { file: File; stop?: AbortController }>();
    const waiting: (() => void)[] = [];
    let going = 0;
    return {
      put: (id: string, file: File) => void held.set(id, { file }),
      get: (id: string) => held.get(id)?.file,
      /** A new try of this file: the one before it stops. Its signal. */
      start: (id: string, file: File) => {
        held.get(id)?.stop?.abort();
        const stop = new AbortController();
        held.set(id, { file, stop });
        return stop.signal;
      },
      forget: (id: string) => {
        held.get(id)?.stop?.abort();
        held.delete(id);
      },
      /** Runs `work` once one of the lanes is free. */
      lane: async <T>(work: () => Promise<T>): Promise<T> => {
        if (going >= LANES) await new Promise<void>((free) => waiting.push(free));
        going += 1;
        try {
          return await work();
        } finally {
          going -= 1;
          waiting.shift()?.();
        }
      },
    };
  },
});

/** Plain words for what a host's Paseo, or the way to it, said; the raw words go in the title. */
const refusals: readonly (readonly [RegExp, string])[] = [
  [/permission|not allowed|forbidden/i, "Its server does not let the app add files."],
  [/no space|ENOSPC/i, "The disk of its server is full."],
  [
    /connect|route|closed|timeout|no response|offline|not reachable/i,
    "Its server does not answer.",
  ],
];

type Went = { file: SentFile } | { why: string; reason: string; gone?: boolean };

/** One try of one file: the POST, and its answer or why not. */
const sendUp = operation({
  label: "paseo.chat.files.send",
  input: z.object({
    ...fileKey.shape,
    server: z.optional(z.string()),
    file: z.custom<File>((one) => one instanceof File),
    signal: z.custom<AbortSignal>(),
  }),
  depends: { send: bridge.api["file.send"] },
  run: async ({ send }, { input: { agent, server, file, signal } }): Promise<Went> => {
    try {
      const answer = await send.run({
        input: { agent, server, name: encodeURIComponent(file.name), mimeType: file.type, file },
        signal,
      });
      if (answer.kind === "taken") return { file: answer.file };

      const said = refusals.find(([shape]) => shape.test(answer.error))?.[1];
      return { why: said ?? "Paseo did not take it.", reason: answer.error };
    } catch (failed) {
      const reason = failed instanceof Error ? failed.message : String(failed);
      // the browser says the same of a lost link and of a file changed on the disk since it was added
      const reads = await file
        .slice(0, 1)
        .arrayBuffer()
        .then(
          () => true,
          () => false,
        );
      if (!reads) return { why: "The file changed or is gone. Add it again.", reason, gone: true };
      return { why: "No connection.", reason };
    }
  },
});

/** Sends a held file up, again or for the first time; it says so at once. A newer try, or its end, drops this one. */
export const upload = operation({
  label: "paseo.chat.files.upload",
  input: z.object({ ...fileKey.shape, server: z.optional(z.string()) }),
  depends: { files: messageFiles.controller, held: heldFiles, sendUp },
  run: ({ files, held, sendUp }, { input: { server, ...key } }) => {
    const row = files.of(key);
    const file = held.get(key.id);
    const one = row.get();
    if (!file || !one) return;

    const signal = held.start(key.id, file);
    files.set({ ...one, stand: "going", why: "", reason: "", server, file: undefined });
    void held
      .lane(async () => {
        if (signal.aborted) return;
        const went = await sendUp.run({ input: { ...key, server, file, signal } });
        const now = row.get();
        if (signal.aborted || !now) return;

        if ("file" in went) files.set({ ...now, stand: "ready", file: went.file });
        else {
          const { why, reason, gone } = went;
          files.set({ ...now, stand: "failed", why, reason, again: !gone });
        }
      })
      // the tab closed under it
      .catch(() => undefined);
  },
});

/** Puts files on the agent's next message, and sends each up. A folder or one too large says why, and does not go. */
export const addFiles = operation({
  label: "paseo.chat.files.add",
  input: z.object({
    agent: z.string(),
    files: z.array(z.custom<File>((one) => one instanceof File)),
    /** the names of the folders among what was dropped or pasted */
    folders: z.optional(z.array(z.string())),
  }),
  depends: { files: messageFiles.controller, homes: homes.controller, held: heldFiles, upload },
  run: (
    { files, homes, held, upload },
    { input: { agent, files: given, folders = [] }, random },
  ) => {
    const mine = files.where({ agent });
    const server = Object.hasOwn(homes.get(), agent) ? homes.get()[agent] : undefined;
    const put = (name: string, size: number, mimeType: string, why = "") => {
      const id = random.uuid();
      // one a reload took from the tab comes back in its place
      const lost = mine
        .get()
        .find((one) => !one.message && !one.again && one.name === name && one.size === size);
      if (lost) files.delete({ agent, id: lost.id });

      const at = Math.max(0, ...mine.get().map((one) => one.at)) + 1;
      const stand = why ? ("failed" as const) : ("going" as const);
      const said = { why, reason: "", again: !why, message: "", server };
      files.set({ agent, id, at, name, size, mimeType, stand, ...said });
      return id;
    };

    for (const file of given) {
      const large = file.size > FILE_MAX ? `Over ${FILE_MAX_MB} MB, the most the app takes.` : "";
      const id = put(file.name, file.size, file.type, large);
      if (large) continue;

      held.put(id, file);
      upload.run({ input: { agent, id, server } });
    }
    for (const name of folders) put(name, 0, "", "A folder can’t go. Add its files, or a zip.");
  },
});

/** Takes a file off its message: its upload stops. */
export const dropFile = operation({
  label: "paseo.chat.files.drop",
  input: fileKey,
  depends: { files: messageFiles.controller, held: heldFiles },
  run: ({ files, held }, { input }) => {
    held.forget(input.id);
    files.delete(input);
  },
});

/** Gives the files of one message to another: "" is the box, so a sent message takes the box's, and Edit gives them back. */
export const moveFiles = operation({
  label: "paseo.chat.files.move",
  input: z.object({ agent: z.string(), from: z.string(), to: z.string() }),
  depends: { files: messageFiles.controller },
  run: ({ files }, { input: { agent, from, to } }) => {
    for (const one of files.where({ agent }).get()) {
      if (one.message === from) files.set({ ...one, message: to });
    }
  },
});

/** Drops the files of the messages that are done: `left` are the ones still in the outbox. */
export const sweepFiles = operation({
  label: "paseo.chat.files.sweep",
  input: z.object({ left: z.custom<ReadonlySet<string>>() }),
  depends: { files: messageFiles.controller, dropFile },
  run: ({ files, dropFile }, { input: { left } }) => {
    for (const { agent, id, message } of [...files.get()]) {
      if (message && !left.has(message)) dropFile.run({ input: { agent, id } });
    }
  },
});

/**
 * The files of a message, all up on its agent's server: what a send takes. It waits for the ones on their way, and
 * sends one that failed, or that went to another server, up again. One that is not up after that: which, and why.
 */
export const filesUp = operation({
  label: "paseo.chat.files.up",
  input: z.object({ agent: z.string(), message: z.string(), server: z.optional(z.string()) }),
  depends: { files: messageFiles.controller, held: heldFiles, upload, place: chatPlace },
  run: async ({ files, held, upload, place }, { input: { agent, message, server }, signal }) => {
    const cell = files.where({ agent });
    const mine = () =>
      cell
        .get()
        .filter((one) => one.message === message)
        .toSorted((a, b) => a.at - b.at);
    const good = (one: MessageFile) => one.stand !== "failed" && place(one) === place({ agent, server });
    for (const one of mine()) {
      if (!good(one) && held.get(one.id)) upload.run({ input: { agent, id: one.id, server } });
    }

    const busy = () => !signal.aborted && mine().some((one) => one.stand === "going");
    if (busy()) {
      await new Promise<void>((done) => {
        const end = () => {
          if (busy()) return;
          stop();
          signal.removeEventListener("abort", end);
          done();
        };
        const stop = cell.watch(end);
        signal.addEventListener("abort", end);
      });
    }

    const bad = mine().find((one) => one.stand !== "ready" || !good(one));
    if (bad) {
      const why = bad.why || "It is on another server. Add it again.";
      return { kind: "failed", plain: `${bad.name}: ${why}`, error: bad.reason || why } as const;
    }
    return { kind: "ready", files: mine().flatMap((one) => one.file ?? []) } as const;
  },
});
