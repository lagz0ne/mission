import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";

// What a tab types into a terminal, in its order, and what the page says about it (the human, 12-28: "I pressed paste
// already, doesnt seem to work. Also, enter doesnt seem to pick up"). What is typed is never in a note, a state or an
// error: it can be a secret.

/** What the page says about a terminal's keys, for a short time; "waits" until its answer comes. */
export type Note = { kind: "said" | "waits" | "failed"; text: string };

/** How long a note shows, in ms. */
const shownFor = { said: 4_000, failed: 10_000 };

/** Each terminal's note. */
export const terminalNote = data<Record<string, Note | undefined>>({
  label: "paseo.terminals.note",
  initial: {},
});

/** Says it over a terminal, or takes what is said away; it goes by itself, unless another took its place. */
export const noteTerminal = operation({
  label: "paseo.terminals.noteTerminal",
  input: z.object({ terminal: z.string(), note: z.optional(z.custom<Note>()) }),
  depends: { notes: terminalNote.controller },
  run: async ({ notes }, { input: { terminal, note }, clock, signal }) => {
    notes.set({ ...notes.get(), [terminal]: note });
    if (!note || note.kind === "waits") return;

    await clock.sleep(shownFor[note.kind], signal);
    if (notes.get()[terminal] === note) notes.set({ ...notes.get(), [terminal]: undefined });
  },
});

/** Why a terminal's paste box is open, by terminal; none: it is shut. */
export const pasteBox = data<Record<string, string | undefined>>({
  label: "paseo.terminals.pasteBox",
  initial: {},
});

/** Opens a terminal's paste box, with why, or shuts it. */
export const askPaste = operation({
  label: "paseo.terminals.askPaste",
  input: z.object({ terminal: z.string(), why: z.optional(z.string()) }),
  depends: { boxes: pasteBox.controller },
  run: ({ boxes }, { input: { terminal, why } }) => {
    boxes.set({ ...boxes.get(), [terminal]: why });
    return why !== undefined;
  },
});

/**
 * A pasted text as the terminal gets it, and what the page says of it: a count, never the text. A program that asks for
 * brackets (a shell's own prompt, an editor) takes it whole. One that does not (a password prompt) reads each line end
 * as Enter: the ones at the end are left out, as nobody pressed Enter.
 */
export const pastedText = operation({
  label: "paseo.terminals.pastedText",
  input: z.object({ text: z.string(), brackets: z.boolean() }),
  run: (_, { input: { text, brackets } }) => {
    const kept = brackets ? text : text.replace(/[\r\n]+$/, "");
    if (kept === "") return { kind: "none" } as const;

    const line = kept.replace(/\r?\n/g, "\r");
    const count = [...kept].length;
    const says = [
      `Pasted ${count} ${count === 1 ? "character" : "characters"}.`,
      ...(!brackets && line.includes("\r") ? ["Each line end inside was an Enter."] : []),
      ...(kept === text ? [] : ["The line end was left out: press Enter."]),
    ];
    return {
      kind: "text",
      data: brackets ? `\x1b[200~${line}\x1b[201~` : line,
      says: says.join(" "),
    } as const;
  },
});

/** One send: its bytes, and what the page says once it went. */
type Typed = { data: string; says?: string };

/** Letters and signs alone: typed while a send waits, they go together. A key of its own (Enter, an arrow) never does. */
const letters = /^[^\x00-\x1f\x7f]+$/;

/** How long a send waits for its answer before the page says so, in ms. */
const slow = 3_000;

/**
 * What a tab types, one send at a time for each terminal: Enter cannot come before the text it follows. When a send
 * fails, what was typed after it does not go, and the page says so: an Enter alone would submit an empty line. Nothing
 * goes again by itself, as the terminal can have it.
 */
export const termSend = resource({
  label: "paseo.terminals.send",
  depends: { input: bridge.api["terminal.input"], noteTerminal },
  factory: ({ input, noteTerminal }) => {
    // what waits behind the send on its way, by terminal; none: nothing is on its way
    const lines = new Map<string, Typed[]>();

    const say = (terminal: string, note?: Note) =>
      void noteTerminal.run({ input: { terminal, note } }).catch(() => undefined);

    const self = {
      type: (terminal: string, server: string | undefined, next: Typed) => {
        const line = lines.get(terminal);
        if (!line) {
          lines.set(terminal, []);
          void self.drain(terminal, server, next);
          return;
        }

        const last = line.at(-1);
        const joins = [last, next].every((one) => one && !one.says && letters.test(one.data));
        if (last && joins) last.data += next.data;
        else line.push(next);
      },
      drain: async (terminal: string, server: string | undefined, first: Typed) => {
        const line = lines.get(terminal) ?? [];
        for (let next: Typed | undefined = first; next; next = line.shift()) {
          const failed = await self.one(terminal, server, next.data);
          if (failed) {
            const more = line.length ? " What you typed after it was not sent." : "";
            say(terminal, { kind: "failed", text: failed + more });
            break;
          }
          if (next.says) say(terminal, { kind: "said", text: next.says });
        }
        lines.delete(terminal);
      },
      /** Sends once: why it did not go, or none. */
      one: async (terminal: string, server: string | undefined, data: string) => {
        let waits = false;
        const late = setTimeout(() => {
          waits = true;
          say(terminal, { kind: "waits", text: "The terminal has not answered yet." });
        }, slow);

        try {
          const message = { type: "input", data } as const;
          const sent = await input.run({ input: { terminal, server, message } });
          if (waits) say(terminal);
          return sent.kind === "failed" ? `Not sent: ${sent.error}.` : "";
        } catch {
          return "The link broke as this was sent. Look if the terminal has it.";
        } finally {
          clearTimeout(late);
        }
      },
    };
    return self;
  },
});
