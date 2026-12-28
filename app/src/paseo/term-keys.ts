import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

// A terminal's keys, as Paseo's terminal routes them (packages/app/src/utils/terminal-keys.ts and its runtime): xterm
// keeps most keys; Ctrl+V and Ctrl+C with a selection go to the browser's own paste and copy off a Mac; a Mac's edit
// keys (⌘←, ⌘→, ⌘⌫, ⌥←, ⌥→) move and kill as a shell reads them; Ctrl or Alt held from the phone's key bar goes with
// the next key, typed or tapped (the human, 12-20: "fix shortcut, check paseo ... add in shortcut that reasonable to
// use on mobile, for example, paste").

/** What a key press does: xterm's own, the browser's (paste, copy), a copy of the selection, nothing, or bytes. */
export type KeyRoute =
  | { kind: "xterm" }
  | { kind: "browser" }
  | { kind: "none" }
  | { kind: "copy" }
  | { kind: "send"; data: string; disarm: boolean };

/** Ctrl or Alt, held from the key bar for the next key. */
export type Held = { ctrl: boolean; alt: boolean };

/** A key that is xterm's or bytes to send: what a held key or a Mac's edit key can be. */
type KeyOrBytes = Extract<KeyRoute, { kind: "xterm" | "send" }>;

const none: Held = { ctrl: false, alt: false };

// the keys a CSI sequence ends with, the ones "~" ends, and the ones with a byte of their own
const csi = new Map<string, string>([
  ["ArrowUp", "A"],
  ["ArrowDown", "B"],
  ["ArrowRight", "C"],
  ["ArrowLeft", "D"],
  ["Home", "H"],
  ["End", "F"],
]);

const tilde = new Map<string, string>([
  ["Insert", "2"],
  ["Delete", "3"],
  ["PageUp", "5"],
  ["PageDown", "6"],
]);

const plain = new Map<string, string>([
  ["Escape", "\x1b"],
  ["Tab", "\t"],
  ["Enter", "\r"],
  ["Backspace", "\x7f"],
]);

// Ctrl and a key that is no letter, as xterm sends it
const ctrlSign = new Map<string, number>([
  ["@", 0],
  [" ", 0],
  ["2", 0],
  ["[", 27],
  ["\\", 28],
  ["]", 29],
  ["^", 30],
  ["6", 30],
  ["-", 31],
  ["_", 31],
  ["/", 31],
  ["7", 31],
  ["?", 127],
  ["8", 127],
]);

// a Mac's edit keys: ⌘ moves to the line's start and end and kills it; ⌥ moves a word
const macCommand = new Map<string, string>([
  ["ArrowLeft", "\x01"],
  ["ArrowRight", "\x05"],
  ["Backspace", "\x15"],
]);

const macOption = new Map<string, string>([
  ["ArrowLeft", "\x1bb"],
  ["ArrowRight", "\x1bf"],
]);

// what the soft keyboard types that is a key of its own
const typedKey = new Map<string, string>([
  ["\r", "Enter"],
  ["\x7f", "Backspace"],
  ["\b", "Backspace"],
  ["\t", "Tab"],
  ["\x1b", "Escape"],
]);

const press = z.object({
  key: z.string(),
  ctrl: z.optional(z.boolean()),
  alt: z.optional(z.boolean()),
  shift: z.optional(z.boolean()),
  appCursor: z.optional(z.boolean()),
});

/** A key that types one sign, with Ctrl: a letter's control byte, or a sign's (Ctrl+Space is NUL, Ctrl+/ is 0x1f). */
export const ctrlSignOf = operation({
  label: "paseo.terminals.ctrlSign",
  input: z.string(),
  run: (_, { input: key }): string => {
    if (/^[a-z]$/i.test(key)) return String.fromCharCode(key.toUpperCase().charCodeAt(0) - 64);

    const sign = ctrlSign.get(key);
    return sign === undefined ? key : String.fromCharCode(sign);
  },
});

/** One key's bytes with Ctrl and Shift, before Alt: none for a key the shell has no bytes for. */
export const keyBytes = operation({
  label: "paseo.terminals.keyBytes",
  input: z.object({ key: z.string(), ctrl: z.boolean(), shift: z.boolean() }),
  depends: { ctrlSignOf },
  run: ({ ctrlSignOf }, { input: { key, ctrl, shift } }): string | null => {
    if (key === "Tab" && shift) return "\x1b[Z";
    if (key === "Backspace" && ctrl) return "\b";
    const named = plain.get(key);
    if (named !== undefined) return named;
    if ([...key].length !== 1) return null;

    return ctrl ? ctrlSignOf.run({ input: key }) : key;
  },
});

/** An arrow, Home or End as CSI (SS3 in application cursor mode), or PgUp, PgDn, Del, Ins with "~". */
export const cursorKey = operation({
  label: "paseo.terminals.cursorKey",
  input: z.object({ key: z.string(), mod: z.number(), appCursor: z.boolean() }),
  run: (_, { input: { key, mod, appCursor } }): string | null => {
    // Alt and ← or → moves a word, as on a Mac: a shell prints a stray "D" for CSI 1;3D
    const option = macOption.get(key);
    if (mod === 3 && option !== undefined) return option;

    const end = csi.get(key);
    if (end !== undefined) {
      return mod > 1 ? `\x1b[1;${mod}${end}` : `${appCursor ? "\x1bO" : "\x1b["}${end}`;
    }

    const code = tilde.get(key);
    return code !== undefined ? `\x1b[${code}${mod > 1 ? `;${mod}` : ""}~` : null;
  },
});

/** A key as a terminal reads it, with its Ctrl, Alt and Shift; Alt is an Esc before. None: no bytes for it. */
export const encodeKey = operation({
  label: "paseo.terminals.encodeKey",
  input: press,
  depends: { keyBytes, cursorKey },
  run: ({ keyBytes, cursorKey }, { input }): string | null => {
    const [ctrl, alt, shift] = [!!input.ctrl, !!input.alt, !!input.shift];
    const mod = 1 + Number(shift) + 2 * Number(alt) + 4 * Number(ctrl);
    const seq = cursorKey.run({ input: { key: input.key, mod, appCursor: !!input.appCursor } });
    if (seq) return seq;

    const bytes = keyBytes.run({ input: { key: input.key, ctrl, shift } });
    return bytes === null ? null : `${alt ? "\x1b" : ""}${bytes}`;
  },
});

const event = z.object({
  key: z.string(),
  ctrl: z.boolean(),
  alt: z.boolean(),
  shift: z.boolean(),
  meta: z.boolean(),
  /** A Mac (an iPad says it is one too). */
  mac: z.boolean(),
  /** An iPad or iPhone: its Ctrl+C reaches xterm as Enter (xterm.js#5721), so it is sent here. */
  ios: z.boolean(),
  /** The screen has text selected. */
  selection: z.boolean(),
  appCursor: z.boolean(),
  held: z.object({ ctrl: z.boolean(), alt: z.boolean() }),
});

// a modifier pressed alone, or a key the browser cannot name: xterm's, and what is held stays
export const lone = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "Dead", "Unidentified", "Process"]);

/** A key while Ctrl or Alt is held from the key bar: it goes with them, and they let go. */
export const heldKey = operation({
  label: "paseo.terminals.heldKey",
  input: event,
  depends: { encodeKey },
  run: ({ encodeKey }, { input }): KeyOrBytes => {
    // ⌘ with what is held is the browser's (⌘V on an iPad pastes): what is held waits
    if (lone.has(input.key) || input.meta) return { kind: "xterm" };

    const data = encodeKey.run({
      input: {
        key: input.key,
        ctrl: input.ctrl || input.held.ctrl,
        alt: input.alt || input.held.alt,
        shift: input.shift,
        appCursor: input.appCursor,
      },
    });
    return data === null ? { kind: "xterm" } : { kind: "send", data, disarm: true };
  },
});

/** A Mac's key: ⌘ and ⌥ with an arrow or ⌫ edit the line; Ctrl+C on an iPad is ^C; the rest is xterm's. */
export const macKey = operation({
  label: "paseo.terminals.macKey",
  input: event,
  run: (_, { input }): KeyOrBytes => {
    const only = (one: boolean) =>
      one && [input.ctrl, input.alt, input.meta, input.shift].filter(Boolean).length === 1;
    const data = only(input.meta)
      ? macCommand.get(input.key)
      : only(input.alt)
        ? macOption.get(input.key)
        : only(input.ctrl) && input.ios && input.key.toLowerCase() === "c"
          ? "\x03"
          : undefined;
    return data ? { kind: "send", data, disarm: false } : { kind: "xterm" };
  },
});

/**
 * A key off a Mac: Ctrl+V and Ctrl+Shift+V paste (the browser's paste, which xterm reads); Ctrl+C copies what is
 * selected (the browser's copy), and is ^C when nothing is; Ctrl+Shift+C copies here (the browser would open its
 * inspector), and does nothing with nothing selected. The rest is xterm's, so the shell keeps Ctrl+W, Ctrl+T and the like.
 */
export const pcKey = operation({
  label: "paseo.terminals.pcKey",
  input: event,
  run: (_, { input }): KeyRoute => {
    const key = input.key.toLowerCase();
    const chord = [input.ctrl, !input.alt, !input.meta, ["c", "v"].includes(key)].every(Boolean);
    if (!chord) return { kind: "xterm" };
    if (key === "v") return { kind: "browser" };
    if (input.selection) return input.shift ? { kind: "copy" } : { kind: "browser" };
    if (input.shift) return { kind: "none" };

    return input.ios ? { kind: "send", data: "\x03", disarm: false } : { kind: "xterm" };
  },
});

/** Where a key press goes: with what the key bar holds, then as a Mac or a PC reads it. */
export const routeKey = operation({
  label: "paseo.terminals.routeKey",
  input: event,
  depends: { heldKey, macKey, pcKey },
  run: ({ heldKey, macKey, pcKey }, { input }): KeyRoute => {
    if (input.held.ctrl || input.held.alt) return heldKey.run({ input });
    return (input.mac ? macKey : pcKey).run({ input });
  },
});

/**
 * What the soft keyboard typed while Ctrl or Alt is held: one key goes with them; more (a word, a paste) goes as it
 * is. A mouse report or a reply of the screen is no key: it goes as it is, and what is held stays. `done`: let go of what is held.
 */
export const heldData = operation({
  label: "paseo.terminals.heldData",
  input: z.object({
    data: z.string(),
    held: z.object({ ctrl: z.boolean(), alt: z.boolean() }),
    appCursor: z.boolean(),
  }),
  depends: { encodeKey },
  run: ({ encodeKey }, { input }): { data: string; done: boolean } => {
    // a word with nothing held goes as it is, with no key lookup or encoding
    if (!input.held.ctrl && !input.held.alt) return { data: input.data, done: false };

    // a mouse report or the screen's own reply (cursor place, colours, focus): no key, so what is held waits
    if (/^\x1b[[\]PO]/.test(input.data)) return { data: input.data, done: false };

    // one key: one the soft keyboard has (Enter, ⌫), or one sign; a word ("Home" too) is no key
    const named = typedKey.get(input.data);
    const key = named ?? ([...input.data].length === 1 ? input.data : null);
    const data = key && encodeKey.run({ input: { key, ...input.held, appCursor: input.appCursor } });
    return { data: data ?? input.data, done: true };
  },
});

/** What each terminal's key bar holds. */
export const terminalHeld = data<Record<string, Held>>({
  label: "paseo.terminals.held",
  initial: {},
});

/** Hold Ctrl or Alt for a terminal's next key (again: let go), let go of both, or read what it holds. */
export const holdTerminal = operation({
  label: "paseo.terminals.hold",
  input: z.object({ terminal: z.string(), change: z.enum(["ctrl", "alt", "clear", "read"]) }),
  depends: { held: terminalHeld.controller },
  run: ({ held }, { input: { terminal, change } }): Held => {
    const now = held.get()[terminal] ?? none;
    if (change === "read") return now;

    const next = change === "clear" ? none : { ...now, [change]: !now[change] };
    if (next.ctrl !== now.ctrl || next.alt !== now.alt) held.set({ ...held.get(), [terminal]: next });
    return next;
  },
});
