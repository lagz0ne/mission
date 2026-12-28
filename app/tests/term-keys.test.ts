import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { encodeKey, heldData, holdTerminal, routeKey, terminalHeld } from "@/paseo/term-keys";
import { pastedText } from "@/paseo/term-send";

// A terminal's keys, as Paseo's terminal routes them: the bytes a key sends, where a key press goes on a Mac and off
// one, and Ctrl or Alt held from the phone's key bar for the next key, typed or tapped.

const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] });

const key = (input: {
  key: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  appCursor?: boolean;
}) => scope.run(encodeKey, { input });

/** A key press: none of Ctrl, Alt, Shift, ⌘; off a Mac; nothing selected; nothing held. */
const route = (
  key: string,
  more: Partial<{
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    meta: boolean;
    mac: boolean;
    ios: boolean;
  }> & {
    selection?: boolean;
    held?: { ctrl: boolean; alt: boolean };
  } = {},
) =>
  scope.run(routeKey, {
    input: {
      key,
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
      mac: false,
      ios: false,
      selection: false,
      appCursor: false,
      held: { ctrl: false, alt: false },
      ...more,
    },
  });

const send = (data: string, disarm = false) => ({ kind: "send", data, disarm });

test("a key's bytes: Ctrl letters and signs, Alt as Esc before, arrows in both cursor modes, ~ keys, Shift+Tab", async () => {
  expect(await key({ key: "c", ctrl: true })).toBe("\x03");
  expect(await key({ key: "B", ctrl: true })).toBe("\x02");
  expect(await key({ key: " ", ctrl: true })).toBe("\x00");

  expect(await key({ key: "[", ctrl: true })).toBe("\x1b");
  expect(await key({ key: "/", ctrl: true })).toBe("\x1f");
  expect(await key({ key: "b", alt: true })).toBe("\x1bb");

  expect(await key({ key: "c", ctrl: true, alt: true })).toBe("\x1b\x03");
  expect(await key({ key: "Escape" })).toBe("\x1b");
  expect(await key({ key: "Tab", shift: true })).toBe("\x1b[Z");

  expect(await key({ key: "Backspace", alt: true })).toBe("\x1b\x7f");
  expect(await key({ key: "ArrowUp" })).toBe("\x1b[A");
  expect(await key({ key: "ArrowUp", appCursor: true })).toBe("\x1bOA");

  expect(await key({ key: "ArrowLeft", alt: true })).toBe("\x1bb");
  expect(await key({ key: "ArrowRight", ctrl: true, appCursor: true })).toBe("\x1b[1;5C");
  expect(await key({ key: "Home" })).toBe("\x1b[H");

  expect(await key({ key: "PageUp" })).toBe("\x1b[5~");
  expect(await key({ key: "Delete", shift: true })).toBe("\x1b[3;2~");
  expect(await key({ key: "F13" })).toBeNull();
});

test("off a Mac: Ctrl+V pastes, Ctrl+C copies a selection and is ^C without one; Ctrl+Shift+C copies here, never the inspector", async () => {
  expect(await route("v", { ctrl: true })).toEqual({ kind: "browser" });
  expect(await route("V", { ctrl: true, shift: true })).toEqual({ kind: "browser" });
  expect(await route("c", { ctrl: true, selection: true })).toEqual({ kind: "browser" });

  expect(await route("C", { ctrl: true, shift: true, selection: true })).toEqual({ kind: "copy" });
  expect(await route("c", { ctrl: true })).toEqual({ kind: "xterm" });
  expect(await route("C", { ctrl: true, shift: true })).toEqual({ kind: "none" });
  // the shell keeps its own Ctrl keys, and Alt or ⌘ with C or V is not copy or paste
  for (const one of ["w", "t", "k", "r", "d"]) {
    expect(await route(one, { ctrl: true })).toEqual({ kind: "xterm" });
  }
  expect(await route("v", { ctrl: true, alt: true })).toEqual({ kind: "xterm" });
  expect(await route("v")).toEqual({ kind: "xterm" });
});

test("on a Mac: ⌘ and ⌥ edit the line; ⌘C and ⌘V stay the browser's; ⌘⇧← stays the app's; an iPad's Ctrl+C is ^C", async () => {
  const mac = { mac: true };
  expect(await route("ArrowLeft", { ...mac, meta: true })).toEqual(send("\x01"));
  expect(await route("ArrowRight", { ...mac, meta: true })).toEqual(send("\x05"));
  expect(await route("Backspace", { ...mac, meta: true })).toEqual(send("\x15"));

  expect(await route("ArrowLeft", { ...mac, alt: true })).toEqual(send("\x1bb"));
  expect(await route("ArrowRight", { ...mac, alt: true })).toEqual(send("\x1bf"));
  expect(await route("ArrowLeft", { ...mac, meta: true, shift: true })).toEqual({ kind: "xterm" });

  expect(await route("c", { ...mac, meta: true })).toEqual({ kind: "xterm" });
  expect(await route("v", { ...mac, meta: true })).toEqual({ kind: "xterm" });
  expect(await route("c", { ...mac, ctrl: true })).toEqual({ kind: "xterm" });

  expect(await route("c", { ...mac, ios: true, ctrl: true })).toEqual(send("\x03"));
  expect(await route("c", { ...mac, ios: true, ctrl: true, shift: true })).toEqual({
    kind: "xterm",
  });
  expect(await route("c", { ios: true, ctrl: true })).toEqual(send("\x03"));
});

test("Ctrl or Alt held from the key bar goes with the next key and lets go; a lone modifier waits", async () => {
  const ctrl = { ctrl: true, alt: false };
  expect(await route("c", { held: ctrl })).toEqual(send("\x03", true));
  expect(await route("c", { mac: true, held: ctrl })).toEqual(send("\x03", true));
  expect(await route("ArrowUp", { held: { ctrl: false, alt: true } })).toEqual(
    send("\x1b[1;3A", true),
  );

  expect(await route("Shift", { held: ctrl })).toEqual({ kind: "xterm" });
  expect(await route("Unidentified", { held: ctrl })).toEqual({ kind: "xterm" });
  expect(await route("v", { mac: true, meta: true, held: ctrl })).toEqual({ kind: "xterm" });
  expect(await route("ArrowLeft", { held: { ctrl: false, alt: true } })).toEqual(
    send("\x1bb", true),
  );
});

test("what the soft keyboard types while Ctrl or Alt is held: one key goes with it; a word or a paste as it is; a mouse report keeps it held", async () => {
  const typed = (data: string, held = { ctrl: true, alt: false }) =>
    scope.run(heldData, { input: { data, held, appCursor: false } });
  expect(await typed("c")).toEqual({ data: "\x03", done: true });
  expect(await typed("\r", { ctrl: false, alt: true })).toEqual({ data: "\x1b\r", done: true });
  expect(await typed("hello")).toEqual({ data: "hello", done: true });

  expect(await typed("\x1b[<0;10;5M")).toEqual({ data: "\x1b[<0;10;5M", done: false });
  expect(await typed("\x1b[5;1R")).toEqual({ data: "\x1b[5;1R", done: false });
  expect(await typed("Home")).toEqual({ data: "Home", done: true });
});

test("a terminal's key bar holds Ctrl and Alt on its own, again lets go, and lets go of both", async () => {
  const hold = (terminal: string, change: "ctrl" | "alt" | "clear" | "read") =>
    scope.run(holdTerminal, { input: { terminal, change } });
  expect(await hold("t1", "ctrl")).toEqual({ ctrl: true, alt: false });
  expect(await hold("t1", "alt")).toEqual({ ctrl: true, alt: true });
  expect(await hold("t2", "read")).toEqual({ ctrl: false, alt: false });

  expect(await hold("t1", "ctrl")).toEqual({ ctrl: false, alt: true });
  expect(await hold("t1", "clear")).toEqual({ ctrl: false, alt: false });
  expect((await scope.resolve(terminalHeld)).t1).toEqual({ ctrl: false, alt: false });
});

test("a paste of line ends alone sends nothing to a password prompt, and all of it to a shell that asks for brackets", async () => {
  const paste = (brackets: boolean) =>
    scope.run(pastedText, { input: { text: "\r\n\n", brackets } });

  expect(await paste(false)).toEqual({ kind: "none" });
  expect(await paste(true)).toMatchObject({ kind: "text", data: "\x1b[200~\r\r\x1b[201~" });
});

test("a pasted text cannot end its brackets: its control signs are left out, tab and line ends stay", async () => {
  const paste = (text: string, brackets: boolean) =>
    scope.run(pastedText, { input: { text, brackets } });

  expect(await paste("one\x1b[201~two\x9b201~\tthree\n", true)).toEqual({
    kind: "text",
    data: "\x1b[200~one[201~two201~\tthree\r\x1b[201~",
    says: "Pasted 22 characters. Control signs left out: 2.",
  });
  expect(await paste("a\x03\x7fb\n", false)).toMatchObject({
    data: "ab",
    says: "Pasted 2 characters. The line end was left out: press Enter. Control signs left out: 2.",
  });
  expect(await paste("\x1b", true)).toEqual({ kind: "none" });
});

test("rule 12: a word with no held Ctrl or Alt goes as it is, and only real key names are keys", async () => {
  const typed = (data: string, held = { ctrl: true, alt: false }) =>
    scope.run(heldData, { input: { data, held, appCursor: false } });
  const none = { ctrl: false, alt: false };
  for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    expect.soft(await typed(word, none), "plain " + word).toEqual({ data: word, done: false });
    expect.soft(await typed(word), "ctrl " + word).toEqual({ data: word, done: true });
    expect.soft(await key({ key: word }), "encode " + word).toBeNull();
    expect.soft(await key({ key: word, ctrl: true }), "encode ctrl " + word).toBeNull();
    expect.soft(await key({ key: word, alt: true }), "encode alt " + word).toBeNull();
  }

  expect(await key({ key: "c", ctrl: true })).toBe("\x03");
  expect(await typed("c")).toEqual({ data: "\x03", done: true });
});
