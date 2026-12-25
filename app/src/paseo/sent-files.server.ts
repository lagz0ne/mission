import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { TimelineItem, TimelineMessage, TimelinePage } from "./daemon";
import { sentFile, type SentFile } from "./file-contract";
import { daemonEnv, fsModule, jsonOf, textOf } from "./own.server";

// The names of the files the human sent, by the message's id. Paseo's line of a message has its pictures and not its
// files, so the server puts them on the line, for every tab and after a reload. Names and places only, never a file's
// content. A line Paseo reads back from the provider's own log has them as text at its end; that text becomes them too.

const sentKept = z.object({
  messages: z.array(z.object({ id: z.string(), files: z.array(sentFile) })),
});

type Kept = z.infer<typeof sentKept>["messages"];

/** The newest messages with files it keeps; an older line shows without its files. */
const KEPT_MAX = 1000;

/** The file they are kept in, beside the server's other ones; "" with no home to put it in (then in memory only). */
const sentPath = operation({
  label: "paseo.server.sentFiles.path",
  depends: { env: daemonEnv },
  run: ({ env }) => {
    if (env.APP_STATE_DIR) return `${env.APP_STATE_DIR}/sent-files.json`;
    const home = env.XDG_DATA_HOME || (env.HOME ? `${env.HOME}/.local/share` : "");
    return home ? `${home}/mission/sent-files.json` : "";
  },
});

const sentRead = operation({
  label: "paseo.server.sentFiles.read",
  depends: { textOf, jsonOf },
  run: async ({ textOf, jsonOf }, { input }: { input: string }): Promise<Kept> => {
    const read = sentKept.safeParse(jsonOf.run({ input: await textOf.run({ input }) }));
    return read.success ? read.data.messages : [];
  },
});

/** A temp file, then a rename: a reader finds a whole file. */
const sentWrite = operation({
  label: "paseo.server.sentFiles.write",
  depends: { fs: fsModule },
  run: async ({ fs }, { input }: { input: { path: string; messages: Kept } }) => {
    const { path, messages } = input;
    await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true, mode: 0o700 });
    await fs.writeFile(`${path}.tmp`, `${JSON.stringify({ messages })}\n`, { mode: 0o600 });
    await fs.rename(`${path}.tmp`, path);
  },
});

/** One file as Paseo writes it for the provider (its prompt-attachment-text.js). */
const asText =
  /^Uploaded file: (?<fileName>[^\n]*)\nPath: (?<path>[^\n]+)\nMIME: (?<mimeType>[^\n]*)\nSize: (?<size>\d+) bytes$/;

const block = z.object({
  fileName: z.string(),
  path: z.string(),
  mimeType: z.string(),
  size: z.string(),
});

/** A message's words, and the files written as text at its end. */
const told = operation({
  label: "paseo.server.sentFiles.told",
  run: (_, { input }: { input: string }) => {
    const files: SentFile[] = [];
    let text = input;
    while (true) {
      // only a block on lines of its own
      const at = `\n${text}`.lastIndexOf("\nUploaded file: ");
      const read = block.safeParse(asText.exec(text.slice(Math.max(0, at)))?.groups);
      if (!read.success) return { text, files };

      const { path, size } = read.data;
      files.unshift({ ...read.data, type: "uploaded_file", id: path, size: Number(size) });
      text = text.slice(0, at).trimEnd();
    }
  },
});

/** Where each send that carries files has its options, and in them the message's id and its attachments. */
const optionsAt: Readonly<Record<string, number>> = { sendAgentMessage: 2, switchAgentProvider: 1 };

const carried = z.object({ messageId: z.string(), attachments: z.array(sentFile) });

export const sentFiles = resource({
  label: "paseo.server.sentFiles",
  depends: { sentPath, sentRead, sentWrite, told },
  factory: async ({ sentPath, sentRead, sentWrite, told }) => {
    const path = sentPath.run();
    const read = path ? await sentRead.run({ input: path }) : [];
    const kept = new Map(read.map((one) => [one.id, one.files]));
    let tail: Promise<unknown> = Promise.resolve();

    const save = () => {
      if (!path) return;

      const messages = [...kept].map(([id, files]) => ({ id, files }));
      // a disk that takes no file costs the names after a restart, never the message
      tail = tail.then(() => sentWrite.run({ input: { path, messages } })).catch(() => undefined);
    };

    const self = {
      /** Keeps the files of a send as it goes: its line can come before the daemon's answer. */
      keep: (method: string, args: readonly unknown[]) => {
        const send = carried.safeParse(args[optionsAt[method] ?? -1]);
        if (!send.success || !send.data.attachments.length) return;

        kept.set(send.data.messageId, send.data.attachments);
        for (const id of [...kept.keys()].slice(0, -KEPT_MAX)) kept.delete(id);
        save();
      },
      /** A line of the chat, with the files its message carried. */
      item: (item: TimelineItem): TimelineItem => {
        if (item.type !== "user_message") return item;

        const { text, files } = told.run({ input: item.text });
        const mine =
          kept.get(item.clientMessageId ?? "") ?? kept.get(item.messageId ?? "") ?? files;
        return mine.length ? { ...item, text, images: [...(item.images ?? []), ...mine] } : item;
      },
      page: (page: TimelinePage): TimelinePage => ({
        ...page,
        entries: page.entries.map((entry) => ({ ...entry, item: self.item(entry.item) })),
      }),
      message: (message: TimelineMessage): TimelineMessage => {
        if (message.type !== "agent_stream" || message.payload.event.type !== "timeline") {
          return message;
        }
        const event = { ...message.payload.event, item: self.item(message.payload.event.item) };
        return { ...message, payload: { ...message.payload, event } };
      },
      /** Once every write so far ended. */
      saved: () => tail,
    };
    return self;
  },
});
