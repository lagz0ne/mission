import { data, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { leaving } from "@/shell/stale";
import { sendsHeld } from "@/shell/update";

import { humanMessageId } from "./contract";
import type { Picture } from "./feed";
import { picture, sentFile } from "./file-contract";
import { messageFiles, sweepFiles } from "./send-files";
import { selection } from "./tune";

// The messages the human sent that are not yet lines of their chat, in the tab's scope: the chat shows each at once,
// in its place and look, until its line comes and takes that place (sending.ts sends them; feed.ts lands them).

/**
 * Where a message stands until its line is in the chat: waiting (behind one sent before it, or about to go), sending
 * (on its way to the daemon), sent (the daemon took it), queued (the daemon took it for after the running turn),
 * unsent (surely not sent), unclear (maybe sent: the human looks before sending it again).
 */
export type Stand = "waiting" | "sending" | "sent" | "queued" | "unsent" | "unclear";

/** A message on its way, by its agent and id. */
export type Outgoing = {
  /** A ledger answer has its own recovery. Never restore it as a bare chat message. */
  answer?: boolean;
  /** The ask this reply answers, as its panel key. */
  ask?: string;
  /** The pin this reply answers, as its panel key. */
  pin?: string;
  agent: string;
  /** the id the daemon gets for it (humanMessageId): its line comes back with it */
  id: string;
  /** the order the human sent in: a message to an agent goes once all before it went */
  at: number;
  stand: Stand;
  /** the link never carried this try (fault sent: false): it waits for the link, not for a person */
  waitingLink?: boolean;
  /** its question changed: it never goes again and holds no later message */
  over?: boolean;
  /** when the wait for the link began, by the tab's clock (ms) */
  waitingAt?: number;
  /** sent after the running turn (Ctrl+Enter), as Paseo queues it */
  queue: boolean;
  /** Send now acts on this queue entry, never a second send. */
  promotion?: "sending" | "missing" | "dispatching" | "unknown" | "moved";
  /** a plugin's slash command: no line comes, so it shows only if it fails */
  command: boolean;
  /** why it failed, in plain words for the human (may be empty) */
  error: string;
  /** the raw reason of a failure, for the message's title */
  reason?: string;
  /** its line is in the chat: that line shows it from now on */
  landed: boolean;
  /** whether it steers a running turn, fixed at its first try: a retry asks the daemon the same */
  steer?: boolean;
  /** an earlier try with this id may have reached the agent: a later try that sent nothing does not make it unsent */
  priorUnclear?: boolean;
  /** the profile picked for it before it was sent: it goes with this message, not a later one */
  profile?: z.infer<typeof selection>;
  /** the server of its agent when it was written: it goes there or not at all */
  server?: string;
  /** a reload brought it back: its chat shows it, whatever server it was for */
  restored?: boolean;
  /** one retry holds this row through its question check; a late result must not touch another row */
  hold?: string;
  /** when the daemon took it, by the tab's clock; 0: not yet */
  took: number;
  /** the words and pictures, behind a reader, so an inspection of the cell does not print them */
  body: () => { text: string; images: readonly Picture[]; cardArgs?: unknown[] };
};

/** The words in a chat's box, and how many pictures are still being read for it. */
export type Draft = { text: string; reading?: number; dropped?: boolean };

// Keep drafts in the tab's scope across remounts. A reader keeps unsent text out of serialized cell inspections.
export const drafts = data<ReadonlyMap<string, () => Draft>>({
  label: "paseo.chat.drafts",
  initial: new Map(),
});

export const outbox = data({
  label: "paseo.chat.outbox",
  mode: "keyed",
  key: (one: Outgoing) => ({ agent: one.agent, id: one.id }),
});

// Keep Stop out of the Send target briefly, independent of how fast the reply comes.
export const justSent = data<Readonly<Record<string, string>>>({
  label: "paseo.chat.justSent",
  initial: {},
});

const saved = z.object({
  id: humanMessageId,
  agent: z.string(),
  ask: z.optional(z.string()),
  pin: z.optional(z.string()),
  server: z.optional(z.string()),
  at: z.number(),
  queue: z.boolean(),
  command: z.boolean(),
  steer: z.optional(z.boolean()),
  cardArgs: z.optional(z.array(z.unknown())),
  profile: z.optional(selection),
  text: z.string(),
  images: z.array(picture),
  /** its files, by name: one that was up, with where its Paseo has it; a file's content is never kept here */
  files: z.optional(
    z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        size: z.number(),
        mimeType: z.string(),
        server: z.optional(z.string()),
        file: z.optional(sentFile),
      }),
    ),
  ),
  uncertain: z.boolean(),
  over: z.optional(z.boolean()),
  /** its pictures did not fit in the store: only its words were kept */
  dropped: z.optional(z.boolean()),
});

/** On its way or about to go: a reload now would lose it, and a self update waits for it. */
const going = new Set(["waiting", "sending"]);

/**
 * A reload keeps the messages that are not done, for this tab only (sessionStorage), and shows them again after it,
 * each for the human to send again: never sent by itself. Before a reload the browser asks only while a message is
 * waiting, on its way or not sent; one that could not be confirmed is kept and shown, so it does not ask. A reload of
 * the app's own (a new build: stale.ts, update.ts) never asks: it waits while a message is on its way (sendsHeld).
 */
export const protectSends = resource({
  label: "paseo.chat.protectSends",
  depends: {
    outbox: outbox.controller,
    held: sendsHeld.controller,
    leaving: leaving.controller,
    files: messageFiles.controller,
    sweepFiles,
  },
  factory: ({ outbox, held, leaving, files, sweepFiles }, { defer }) => {
    if (typeof window === "undefined") return;

    const key = "mission.pending-sends";
    // not done: its line has not come and the daemon did not take it
    const kept = () =>
      [...outbox.get()].filter(
        (one) => !one.landed && one.stand !== "sent" && one.stand !== "queued",
      );
    const warn = (event: BeforeUnloadEvent) => {
      if (leaving.get()) return;
      const asks = kept().some((one) => going.has(one.stand) || one.stand === "unsent");
      if (asks) event.preventDefault();
    };
    const filesOf = (one: Outgoing) =>
      files
        .where({ agent: one.agent })
        .get()
        .filter((file) => file.message === one.id)
        .toSorted((a, b) => a.at - b.at)
        .map(({ id, name, size, mimeType, server, file }) => ({
          id,
          name,
          size,
          mimeType,
          server,
          file,
        }));
    // with its pictures if the store takes them, else its words alone; a store that takes neither: the question only
    const write = (withPictures: boolean) => {
      const items = kept()
        .filter((one) => !one.answer)
        .map((one) => {
          const { text, images, cardArgs } = one.body();
          return {
            id: one.id,
            agent: one.agent,
            ask: one.ask,
            pin: one.pin,
            server: one.server,
            at: one.at,
            queue: one.queue,
            command: one.command,
            steer: one.steer,
            cardArgs,
            profile: one.profile,
            text,
            images: withPictures ? images : [],
            files: filesOf(one),
            uncertain: !!one.priorUnclear || one.stand === "sending" || one.stand === "unclear",
            ...(one.over ? { over: true } : {}),
            ...(!withPictures && images.length ? { dropped: true } : {}),
          };
        });
      try {
        sessionStorage.setItem(key, JSON.stringify(items));
        return true;
      } catch {
        return false;
      }
    };
    const save = (event: PageTransitionEvent) => {
      if (event.persisted) return;

      if (!kept().length) return;
      if (!write(true)) write(false);
    };
    // each entry on its own: one that does not read is skipped, the others come back; the store goes once they are in
    const restoreOne = (one: unknown) => {
      const read = saved.safeParse(one);
      if (!read.success) return;

      const {
        text,
        images,
        cardArgs,
        uncertain,
        dropped,
        files: carried = [],
        ...item
      } = read.data;
      carried.forEach((file, at) => {
        const why = file.file ? "" : "It was not up before the reload. Add it again.";
        files.set({
          ...file,
          agent: item.agent,
          at: at + 1,
          message: item.id,
          stand: file.file ? "ready" : "failed",
          why,
          reason: "",
          again: false,
        });
      });
      const said = dropped ? "Page reloaded. Its pictures were too big to keep." : "Page reloaded.";

      outbox.set({
        ...item,
        stand: uncertain ? "unclear" : "unsent",
        landed: false,
        restored: true,
        took: 0,
        error: item.over ? "The question changed." : said,
        reason: "",
        body: () => ({ text, images, cardArgs }),
      });
    };
    const restore = () => {
      const raw = sessionStorage.getItem(key);
      const list: unknown = raw ? JSON.parse(raw) : [];
      for (const one of Array.isArray(list) ? list : []) {
        restoreOne(one);
      }
      sessionStorage.removeItem(key);
    };
    try {
      restore();
    } catch {
      /* An unreadable store must not keep the chat from opening. */
    }

    const busy = () => held.set([...outbox.get()].some((one) => going.has(one.stand)));
    busy();
    // the files of a message that is done go with it
    const sweep = () =>
      sweepFiles.run({ input: { left: new Set([...outbox.get()].map((one) => one.id)) } });
    const stops = [outbox.watch(busy), outbox.watch(sweep)];
    window.addEventListener("beforeunload", warn);
    // Keep these first, before a draft can fill the store (chat-box.ts).
    window.addEventListener("pagehide", save, true);
    defer(() => {
      stops.forEach((stop) => stop());
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", save, true);
    });
  },
});
