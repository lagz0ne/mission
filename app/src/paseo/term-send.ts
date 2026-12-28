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

/** The control signs, of 7 and of 8 bits, but a tab and the line ends. */
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/**
 * A pasted text as the terminal gets it, and what the page says of it: a count, never the text. A program that asks for
 * brackets (a shell's own prompt, an editor) takes it whole. One that does not (a password prompt) reads each line end
 * as Enter: the ones at the end are left out, as nobody pressed Enter. A control sign that is no tab and no line end
 * never goes: an end sign of the brackets inside the text would let the rest of it run as typed.
 */
export const pastedText = operation({
  label: "paseo.terminals.pastedText",
  input: z.object({ text: z.string(), brackets: z.boolean() }),
  run: (_, { input: { text, brackets } }) => {
    const plain = text.replace(controls, "");
    const kept = brackets ? plain : plain.replace(/[\r\n]+$/, "");
    if (kept === "") return { kind: "none" } as const;

    const line = kept.replace(/\r?\n/g, "\r");
    const count = [...kept].length;
    const signs = text.length - plain.length;
    const says = [
      { so: true, words: `Pasted ${count} ${count === 1 ? "character" : "characters"}.` },
      { so: !brackets && line.includes("\r"), words: "Each line end inside was an Enter." },
      { so: kept !== plain, words: "The line end was left out: press Enter." },
      { so: signs > 0, words: `Control signs left out: ${signs}.` },
    ].filter((one) => one.so);
    return {
      kind: "text",
      data: brackets ? `\x1b[200~${line}\x1b[201~` : line,
      says: says.map((one) => one.words).join(" "),
    } as const;
  },
});

/** One send: its bytes, and what the page says once it went. */
type Typed = { kind: "text"; data: string; says?: string };

/** Nothing came to send: `tell` says why, with `more` when what was typed after it is dropped. */
type Nothing = { kind: "none"; tell: (more: string) => void };

/** A place in the line, for a text that is still on its way (the clipboard's). */
type Later = { kind: "later"; get: () => Promise<Typed | Nothing> };

/** What waits behind the send on its way; shut: its terminal closed. */
type Line = { waits: (Typed | Later)[]; shut: boolean };

const dropped = " What you typed after it was not sent.";

/** Letters and signs alone: typed while a send waits, they go together. A key of its own (Enter, an arrow) never does. */
const letters = /^[^\x00-\x1f\x7f]+$/;

/** How long, in ms: a send with no answer before the page says so, and before it counts as failed; the clipboard. */
export const termWaits = resource({
  label: "paseo.terminals.waits",
  factory: () => ({ slow: 3_000, lost: 30_000, clipboard: 10_000 }),
});

/**
 * What a tab types, one send at a time for each terminal: Enter cannot come before the text it follows. When a send
 * fails, or gets no answer, or a paste has nothing to give, what was typed after it does not go, and the page says so:
 * an Enter alone would submit an empty line. Nothing goes again by itself, as the terminal can have it. What the page
 * says of a failure is its own words, never the error's: that one can hold what was typed.
 */
export const termSend = resource({
  label: "paseo.terminals.send",
  depends: { input: bridge.api["terminal.input"], noteTerminal, termWaits },
  factory: ({ input, noteTerminal, termWaits }) => {
    // none: nothing is on its way
    const lines = new Map<string, Line>();

    const say = (terminal: string, note?: Note) =>
      void noteTerminal.run({ input: { terminal, note } }).catch(() => undefined);

    const self = {
      type: (terminal: string, server: string | undefined, next: Typed | Later) => {
        const line = lines.get(terminal);
        if (!line) {
          const made = { waits: [], shut: false };
          lines.set(terminal, made);
          void self.drain(terminal, server, made, next);
          return;
        }

        const last = line.waits.at(-1);
        const joins = [last, next].every(
          (one) => one?.kind === "text" && !one.says && letters.test(one.data),
        );
        if (joins && last?.kind === "text" && next.kind === "text") last.data += next.data;
        else line.waits.push(next);
      },
      /** The terminal closed: what waits for it never goes. */
      close: (terminal: string) => {
        const line = lines.get(terminal);
        if (!line) return;

        line.shut = true;
        line.waits = [];
        lines.delete(terminal);
        say(terminal);
      },
      drain: async (
        terminal: string,
        server: string | undefined,
        line: Line,
        first: Typed | Later,
      ) => {
        for (let next: Typed | Later | undefined = first; next; next = line.waits.shift()) {
          const went = await self.step(terminal, server, line, next);
          if (line.shut) return;
          if (!went) break;
        }
        lines.delete(terminal);
      },
      /** One place of the line: false when what is behind it must not go. */
      step: async (
        terminal: string,
        server: string | undefined,
        line: Line,
        next: Typed | Later,
      ) => {
        const got = next.kind === "later" ? await next.get() : next;
        if (line.shut) return false;

        const more = () => (line.waits.length ? dropped : "");
        if (got.kind === "none") {
          got.tell(more());
          return false;
        }

        const failed = await self.one(terminal, server, line, got.data);
        if (line.shut) return false;

        if (failed) say(terminal, { kind: "failed", text: failed + more() });
        else if (got.says) say(terminal, { kind: "said", text: got.says });
        return !failed;
      },
      /** Sends once: why it did not go, or none. */
      one: async (terminal: string, server: string | undefined, line: Line, data: string) => {
        let waits = false;
        const late = setTimeout(() => {
          waits = !line.shut;
          if (waits) say(terminal, { kind: "waits", text: "The terminal has not answered yet." });
        }, termWaits.slow);
        let lost: ReturnType<typeof setTimeout> | undefined;
        const silence = new Promise<"lost">((done) => {
          lost = setTimeout(() => done("lost"), termWaits.lost);
        });

        try {
          const message = { type: "input", data } as const;
          const sent = await Promise.race([
            input.run({ input: { terminal, server, message } }),
            silence,
          ]);
          if (sent === "lost") return "The terminal did not answer. Look if it has what you sent.";
          if (waits && !line.shut) say(terminal);
          return sent.kind === "failed" ? "Not sent: the terminal cannot be reached." : "";
        } catch {
          return "The link broke as this was sent. Look if the terminal has it.";
        } finally {
          clearTimeout(late);
          clearTimeout(lost);
        }
      },
    };
    return self;
  },
});
