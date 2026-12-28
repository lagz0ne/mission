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

/** A place for the clipboard or a composed word. Null releases a cancelled composition. */
type Later = { kind: "later"; get: () => Promise<Typed | Nothing | null> };

/** What waits behind the send on its way; shut: its terminal closed. */
type Line = { waits: (Typed | Later)[]; words: Word[]; shut: boolean };

/** The modifier state at compositionstart belongs to that word, even after a timeout. */
type WordKeys = { touched: Set<"ctrl" | "alt">; encode: (data: string) => string; restore: () => void };

/** xterm may deliver one text for several already committed words. */
type Word = {
  slot: Later;
  keys: WordKeys;
  committed: boolean;
  wait: () => void;
  touch: () => void;
  finish: (text: string) => void;
  enter: (source: "bar" | "native", data: string) => void;
};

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
          const made: Line = { waits: [], words: [], shut: false };
          lines.set(terminal, made);
          void self.drain(terminal, server, made, next);
          return made;
        }

        // A pause in composition is harmless until something actually waits behind it.
        for (const word of line.words) word.wait();
        const last = line.waits.at(-1);
        const joins = [last, next].every(
          (one) => one?.kind === "text" && !one.says && letters.test(one.data),
        );
        if (joins && last?.kind === "text" && next.kind === "text") last.data += next.data;
        else line.waits.push(next);
        return line;
      },
      /** Reserve the word at compositionstart. Each following act takes a separate place in this same line. */
      start: (terminal: string, server: string | undefined, keys: WordKeys) => {
        const ready = Promise.withResolvers<string>();
        const reserve = (key?: string): Later => {
          const get = async (): Promise<Typed | null> => {
            const text = await ready.promise;
            return text ? { kind: "text", data: key ?? text } : null;
          };
          return { kind: "later", get };
        };

        const slot = reserve();
        const line = self.type(terminal, server, slot);
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Unpaired Enters can only be from one source at a time. Keep the earlier place of each pair.
        let unmatched = 0;
        const word: Word = {
          slot,
          keys,
          committed: false,
          wait: () => {
            if (timer !== undefined) return;
            timer = setTimeout(() => {
              if (lines.get(terminal) !== line) return;
              // Drop every queued act, but the IME may still own the unfinished word.
              const open = line.words.find((one) => !one.committed);
              self.close(terminal);
              if (open) self.start(terminal, server, open.keys);
              say(terminal, {
                kind: "failed",
                text: "Not sent. Finish the word, then tap Enter again.",
              });
            }, 1500);
          },
          touch: () => {
            if (timer === undefined) return;
            clearTimeout(timer);
            timer = undefined;
            word.wait();
          },
          finish: (text) => {
            clearTimeout(timer);
            line.words.splice(line.words.indexOf(word), 1);
            ready.resolve(text);
          },
          enter: (source, data) => {
            const change = source === "bar" ? 1 : -1;
            if (unmatched * change >= 0) self.type(terminal, server, reserve(data));
            unmatched += change;
          },
        };
        line.words.push(word);
        return word;
      },
      /** Keyboard events refer to the newest word. Text from xterm fills the oldest committed place. */
      word: (terminal: string) => lines.get(terminal)?.words.at(-1),
      cancel: (terminal: string) => {
        const word = self.word(terminal);
        if (!word || word.committed) return false;
        word.keys.restore();
        word.finish("");
        return true;
      },
      deliver: (terminal: string, data: string) => {
        const line = lines.get(terminal);
        if (!line || !letters.test(data)) return false;
        const [first, ...rest] = line.words.filter((one) => one.committed);
        if (!first) return false;

        // xterm reads the textarea once for all commits in this turn. The text is indivisible.
        // The first slot may already be draining. After a gap, no queued Enter may submit the incomplete line.
        const last = rest.at(-1);
        if (last) {
          const from = line.waits.indexOf(first.slot) + 1;
          const through = line.waits.indexOf(last.slot) + 1;
          const removed = line.waits.splice(from, through - from);
          if (removed.length > rest.length) {
            line.waits.splice(from);
            const open = line.words.find((one) => !one.committed);
            if (open) line.waits.push(open.slot);
            say(terminal, {
              kind: "failed",
              text: "Not sent. The words arrived together. Check the line before pressing Enter.",
            });
          }
          for (const word of rest) word.finish(data);
        }

        first.finish(first.keys.encode(data));
        return true;
      },
      /** A protocol reply belongs to xterm, independent of the person's pending input. */
      reply: (terminal: string, server: string | undefined, data: string) => {
        const message = { type: "input", data } as const;
        void input.run({ input: { terminal, server, message } }).catch(() => undefined);
      },
      /** The terminal closed: what waits for it never goes. */
      close: (terminal: string, clearNote = true) => {
        const line = lines.get(terminal);
        if (!line) return;

        line.shut = true;
        line.waits = [];
        while (line.words.length) line.words[0]?.finish("");
        lines.delete(terminal);
        if (clearNote) say(terminal);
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
          if (!went) {
            // A failure is not a close: drop the line's waits, but keep a word still in composition.
            const open = line.words.find((one) => !one.committed);
            line.shut = true;
            line.waits = [];

            while (line.words.length) line.words[0]?.finish("");
            if (lines.get(terminal) === line) lines.delete(terminal);

            if (open) self.start(terminal, server, open.keys);
            return;
          }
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
        if (got === null) return true;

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
