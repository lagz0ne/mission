import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { capsule, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import type {} from "vite-plus/test/browser-playwright";
import { cdp, page, userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { paseo } from "@/paseo";
import type { TermInput, TermSeen } from "@/paseo/contract";
import type { Daemon } from "@/paseo/daemon";
import { termWaits } from "@/paseo/term-send";
import { TerminalScreen } from "@/paseo/terminal-screen";
import { shell } from "@/shell";
import { builds } from "@/shell/build";
import { connection } from "@/shell/connection";
import { Frame } from "@/shell/frame";

import { fakeLink, joining } from "./paseo-side";

import "@/style.css";

// A terminal on a phone, in the app's own frame (the human, 12-28: "I pressed paste already, doesnt seem to work. Also,
// enter doesnt seem to pick up. Also, when focus on the terminal, the dock should transition to hidden as other chat").
// A real finger, by the browser's own protocol; the keyboard is a stand-in: the frame takes --app-h, as cmds/browser.tsx
// sets it from the visual viewport. The text is a dummy. Safari cannot run here.

const full = 844;
const withKeyboard = 460;
const dummy = "dummy-text-0123456789";

const probes = capsule({
  label: "test.termTouch",
  exports: { ask: operation({ label: "test.termTouch.ask", run: async () => "ok" as const }) },
});

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

type Point = { x: number; y: number };

const finger = (type: "touchStart" | "touchMove" | "touchEnd", at: Point[] = []) =>
  cdp().send("Input.dispatchTouchEvent", {
    type,
    touchPoints: at.map((one, id) => ({ ...one, id })),
  });

const middle = (button: Element): Point => {
  const { x, y, width, height } = button.getBoundingClientRect();
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
};

const until = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The clipboard, as the browser gives it: its text, or a refusal. */
const clipboard = (read: () => Promise<string>) => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { readText: read },
  });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "clipboard"));
};

/**
 * A terminal of a linked host, whose every send is answered: `answer` says how ("later" waits for `told`). `typed`
 * keeps what reached the host, in order.
 */
async function open(
  answer: () => string | null | "later" = () => null,
  waits = { slow: 3_000, lost: 30_000, clipboard: 10_000 },
) {
  const typed: string[] = [];
  const waiting: ((error: string | null) => void)[] = [];
  const screens: ((seen: TermSeen) => void)[] = [];
  const fake = fakeLink([], false, {
    call: async () => ({ terminals: [], requestId: "r" }),
    term: (_terminal, listener) => {
      screens.push(listener);
      listener({ kind: "begin", rows: 24, cols: 40 });
      listener({ kind: "data", data: btoa("dummy secret: ") });
      listener({ kind: "ready" });
      return () => undefined;
    },
    input: (
      _terminal: string,
      message: TermInput,
      _server?: string,
      told?: (e: string | null) => void,
    ) => {
      if (message.type !== "input") return told?.(null);
      typed.push(message.data);
      const now = answer();
      if (now === "later") waiting.push((error) => told?.(error));
      else told?.(now);
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const { live } = await joining(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [
      board.live({ serve: true }),
      board.api({ remote: memory.client }),
      builds.live({ serve: true }),
      shell({ store: localStorage }),
      backend,
      probes(),
      connection({ probe: probes.ask }),
    ],
    presets: [preset(backend.daemon, async () => daemon), preset(termWaits, () => waits)],
  });

  const root = createRootRoute({
    component: () => (
      <Frame>
        <Outlet />
      </Frame>
    ),
  });
  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    component: () => <TerminalScreen {...terminal.useParams()} space="" host="far" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([terminal]),
    history: createMemoryHistory({ initialEntries: ["/terminals/t1"] }),
  });
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0 0 auto;height:var(--app-h)";
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  onTestFinished(async () => {
    await act(async () => view.unmount());
    host.remove();
    await live.close();
  });

  await expect
    .poll(() => host.querySelector("[data-terminal-state]")?.textContent, { timeout: 15_000 })
    .toBe("live");
  const field = host.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
  const dock = host.querySelector<HTMLElement>("footer[aria-label='Places']");
  if (!field || !dock) throw new Error("no terminal, or no dock");

  const key = (name: string) => {
    const found = host.querySelector<HTMLButtonElement>(`[role=toolbar] [aria-label='${name}']`);
    if (!found) throw new Error("no key " + name);
    found.scrollIntoView({ inline: "center", block: "nearest" });
    return found;
  };
  return {
    /** The terminal's page closes. */
    leave: () => act(async () => view.render(null)),
    host,
    field,
    dock,
    typed,
    waiting,
    key,
    end: async (error: string | null = null) => {
      await act(async () => screens.at(-1)?.({ kind: "end", error }));
      await expect
        .poll(() => host.querySelector("[data-terminal-state]")?.textContent)
        .toBe(error ?? "exited");
      expect(field.isConnected).toBe(true);
    },
    show: (data: string) => screens.at(-1)?.({ kind: "data", data: btoa(data) }),
    /** A finger on a key, still; `during` happens while it is down. */
    tap: async (name: string, during = () => undefined as void) => {
      const at = middle(key(name));
      await finger("touchStart", [at]);
      during();
      await until(60);

      await finger("touchEnd");
      await until(60);
    },
    /** What the page says about the keys. */
    says: () => host.querySelector("[data-terminal-note]")?.textContent ?? "",
    box: () => host.querySelector<HTMLTextAreaElement>("[data-terminal-paste] textarea"),
  };
}

const keyboard = (up: boolean) =>
  document.documentElement.style.setProperty("--app-h", (up ? withKeyboard : full) + "px");

beforeEach(async () => {
  await page.viewport(390, full);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  keyboard(false);
});

afterEach(async () => {
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
  document.documentElement.style.removeProperty("--app-h");
  await page.viewport(1024, 768);
});

test("the dock goes with the keyboard of a terminal and comes back with it, as in a chat", async () => {
  const { field, dock, key } = await open();
  field.blur();
  await until(400);
  const rest = dock.clientHeight;
  expect(rest).toBeGreaterThanOrEqual(44);

  field.focus();
  expect(dock.clientHeight).toBe(rest);
  keyboard(true);
  await expect.poll(() => dock.clientHeight).toBe(0);
  const bar = key("Enter").closest("[role=toolbar]");
  expect(bar?.getBoundingClientRect().bottom).toBe(withKeyboard);

  // the keyboard goes: the focus can leave first
  field.blur();
  keyboard(false);
  await expect.poll(() => dock.clientHeight).toBe(rest);
  await until(400);
  expect(dock.getBoundingClientRect().bottom).toBe(full);

  // a keyboard of its own takes no room: the dock stays
  field.focus();
  await until(400);
  expect(dock.clientHeight).toBe(rest);
});

for (const up of [true, false]) {
  const with_ = up ? "with the keyboard up" : "with the keyboard down";

  test(
    "one tap on Paste, then one on Enter: the text once, one Enter, in that order, " + with_,
    async () => {
      clipboard(async () => dummy);
      const { field, typed, tap, says } = await open();
      if (up) field.focus();
      else field.blur();
      keyboard(up);
      await until(400);

      await tap("Paste");
      await expect.poll(() => typed).toEqual([dummy]);
      await expect.poll(says).toBe("Pasted 21 characters.");
      await tap("Enter");
      await until(400);
      expect(typed).toEqual([dummy, "\r"]);
      // never the text itself
      expect(document.documentElement.outerHTML).not.toContain(dummy);
    },
  );
}

for (const name of ["Enter", "Paste"]) {
  test(`${name} takes one tap also when the terminal loses the focus and the bar moves in the middle of it`, async () => {
    clipboard(async () => dummy);
    const { field, typed, tap } = await open();
    field.focus();
    keyboard(true);
    await until(400);

    await tap(name, () => {
      field.blur();
      keyboard(false);
    });
    await until(500);
    expect(typed).toEqual([name === "Enter" ? "\r" : dummy]);
  });
}

test("a slide over the keys scrolls them and presses none", async () => {
  const { typed, key } = await open();
  const at = middle(key("Enter"));

  await finger("touchStart", [at]);
  for (const by of [15, 40, 80]) await finger("touchMove", [{ x: at.x - by, y: at.y }]);
  await finger("touchEnd");
  await until(400);
  expect(typed).toEqual([]);
});

test("a clipboard with no text says so and opens a box; what is pasted there goes to the terminal, once", async () => {
  clipboard(async () => "");
  const { field, typed, tap, says, box, host } = await open();
  field.focus();
  await tap("Paste");
  await expect
    .poll(() => host.querySelector("[data-terminal-paste]")?.textContent)
    .toContain("The clipboard has no text");
  expect(typed).toEqual([]);
  await expect.poll(() => document.activeElement === box()).toBe(true);

  const given = new DataTransfer();
  given.setData("text/plain", dummy);
  box()?.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: given, bubbles: true, cancelable: true }),
  );
  await expect.poll(() => typed).toEqual([dummy]);
  await expect.poll(box).toBeNull();
  await expect.poll(says).toBe("Pasted 21 characters.");
  await expect.poll(() => document.activeElement === field).toBe(true);
});

test("a clipboard the browser will not read says so and opens a box; text typed there goes with its button", async () => {
  clipboard(() => Promise.reject(new DOMException("no", "NotAllowedError")));
  const asked: unknown[] = [];
  const { prompt } = window;
  window.prompt = (words) => (asked.push(words), null);
  onTestFinished(() => void (window.prompt = prompt));
  const { typed, tap, box, host } = await open();

  await tap("Paste");
  await expect
    .poll(() => host.querySelector("[data-terminal-paste]")?.textContent)
    .toContain("did not give the clipboard");
  expect(asked).toEqual([]);
  await userEvent.fill(box() ?? host, dummy);
  const button = host.querySelector("[data-terminal-paste] button[type=submit]");
  await finger("touchStart", [middle(button ?? host)]);
  await finger("touchEnd");
  await expect.poll(() => typed).toEqual([dummy]);
  await expect.poll(box).toBeNull();

  // Cancel sends nothing
  await tap("Paste");
  await expect.poll(box).not.toBeNull();
  await userEvent.click([...host.querySelectorAll("[data-terminal-paste] button")].at(-1) ?? host);
  await expect.poll(box).toBeNull();
  expect(typed).toEqual([dummy]);
});

test("a line end at the end of a paste does not press Enter by itself; the page says so", async () => {
  clipboard(async () => dummy + "\r\n");
  const { typed, tap, says, host } = await open();
  await tap("Paste");
  await expect.poll(() => typed).toEqual([dummy]);
  await expect.poll(says).toBe("Pasted 21 characters. The line end was left out: press Enter.");
  // the prompt stands on the first line: the words lie under it
  const note = host.querySelector("[data-terminal-note]")?.getBoundingClientRect();
  expect(note?.top).toBeGreaterThan(full / 2);

  await tap("Enter");
  await expect.poll(() => typed).toEqual([dummy, "\r"]);
});

test("a paste of many lines says what its line ends did; a shell that takes a paste whole gets it whole", async () => {
  clipboard(async () => "one\ntwo\n");
  const { typed, tap, says, show } = await open();
  await tap("Paste");
  await expect.poll(() => typed).toEqual(["one\rtwo"]);
  await expect.poll(says).toContain("Each line end inside was an Enter.");

  // zsh asks for brackets at its own prompt, and takes them back before a program runs
  show("\x1b[?2004h");
  await until(100);
  await tap("Paste");
  await expect.poll(() => typed.at(-1)).toBe("\x1b[200~one\rtwo\r\x1b[201~");
  show("\x1b[?2004l");
  await until(100);
  await tap("Paste");
  await expect.poll(() => typed.at(-1)).toBe("one\rtwo");
});

test("the browser's own paste goes the same way", async () => {
  const { field, typed, says } = await open();
  const given = new DataTransfer();
  given.setData("text/plain", dummy + "\n");
  const paste = { clipboardData: given, bubbles: true, cancelable: true };

  field.dispatchEvent(new ClipboardEvent("paste", paste));
  await expect.poll(() => typed).toEqual([dummy]);
  await expect.poll(says).toContain("Pasted 21 characters.");
});

test("Enter waits for the paste before it, and does not go when that paste failed: the page says both", async () => {
  clipboard(async () => dummy);
  let how: null | "later" = "later";
  const { typed, waiting, tap, says } = await open(() => how);
  await tap("Paste");
  await tap("Enter");
  await until(300);
  expect(typed).toEqual([dummy]);

  how = null;
  waiting.shift()?.(null);
  await expect.poll(() => typed).toEqual([dummy, "\r"]);

  // the error can hold what was typed: it is not on the page, and not in a log
  const logs: unknown[] = [];
  for (const name of ["log", "info", "warn", "error", "debug"] as const) {
    const was = console[name];
    console[name] = (...words: unknown[]) => void logs.push(...words);
    onTestFinished(() => void (console[name] = was));
  }

  how = "later";
  await tap("Paste");
  await tap("Enter");
  waiting.shift()?.("cannot write " + dummy);
  await expect.poll(says).toContain("Not sent: the terminal cannot be reached.");
  expect(says()).toContain("after it");
  await until(300);
  expect(typed).toEqual([dummy, "\r", dummy]);
  expect(document.documentElement.outerHTML).not.toContain(dummy);
  expect(logs.map(String).join()).not.toContain(dummy);

  // nothing goes again by itself, and the next key goes
  how = null;
  await tap("Enter");
  await expect.poll(() => typed).toEqual([dummy, "\r", dummy, "\r"]);
});

test("a send with no answer yet says that it waits; letters typed meanwhile go together, in order", async () => {
  let how: null | "later" = "later";
  const { field, typed, waiting, says } = await open(() => how);
  field.focus();
  await userEvent.keyboard("abc{Enter}d");
  await expect.poll(says, { timeout: 5_000 }).toContain("not answered yet");
  expect(typed).toEqual(["a"]);

  how = null;
  waiting.shift()?.(null);
  await expect.poll(() => typed).toEqual(["a", "bc", "\r", "d"]);
  await expect.poll(says).toBe("");
});

test("the soft keyboard's Enter is one Enter: as a key, with no name, and after a word it still composes", async () => {
  const { field, typed, tap } = await open();
  field.focus();
  const nameless = async () => {
    const named = { key: "Unidentified", windowsVirtualKeyCode: 229 };
    // Android's keyboard: a key with no name, and the field's own line break
    await cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      ...named,
      commands: ["insertNewline"],
    });
    await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...named });
    await until(100);
  };

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => typed).toEqual(["\r"]);

  await nameless();
  await expect.poll(() => typed).toEqual(["\r", "\r"]);

  // a word still composed goes first, once
  await cdp().send("Input.imeSetComposition", { text: "ls", selectionStart: 2, selectionEnd: 2 });
  await cdp().send("Input.insertText", { text: "ls" });
  await nameless();
  await expect.poll(() => typed.slice(2).join("")).toBe("ls\r");

  // with Alt held on the bar it is Alt+Enter, once
  await tap("Alt");
  await nameless();
  await until(200);
  expect(typed.slice(2).join("")).toBe("ls\r\x1b\r");
});

test("Enter after a paste waits for a slow clipboard", async () => {
  let give: (text: string) => void = () => undefined;
  clipboard(() => new Promise((done) => (give = done)));
  const { typed, tap } = await open();
  await tap("Paste");
  await tap("Enter");
  await until(200);
  expect(typed).toEqual([]);

  give(dummy);
  await expect.poll(() => typed).toEqual([dummy, "\r"]);
});

test("a clipboard with nothing, or with no answer: Enter after it does not go, and the box says so", async () => {
  let give: (text: string) => void = () => undefined;
  clipboard(() => new Promise((done) => (give = done)));
  const waits = { slow: 3_000, lost: 30_000, clipboard: 1_000 };
  const { typed, tap, box, host } = await open(undefined, waits);
  const why = () => host.querySelector("[data-terminal-paste] p")?.textContent;
  await tap("Paste");
  await tap("Enter");
  give("");
  await expect.poll(why).toContain("no text. What you typed after it was not sent.");
  await userEvent.click([...host.querySelectorAll("[data-terminal-paste] button")].at(-1) ?? host);
  await expect.poll(box).toBeNull();

  await tap("Paste");
  await tap("Enter");
  await expect
    .poll(why, { timeout: 3_000 })
    .toContain("did not answer. What you typed after it was not sent.");

  // too late: it does not go behind the human's back
  give(dummy);
  await until(200);
  expect(typed).toEqual([]);
});

test("a send with no answer for long counts as failed: what is behind it does not go, also when the answer comes", async () => {
  let how: null | "later" = "later";
  const waits = { slow: 100, lost: 1_000, clipboard: 10_000 };
  const { typed, waiting, tap, says } = await open(() => how, waits);
  clipboard(async () => dummy);
  await tap("Paste");
  await tap("Enter");
  await expect
    .poll(says, { timeout: 3_000 })
    .toBe(
      "The terminal did not answer. Look if it has what you sent. What you typed after it was not sent.",
    );

  waiting.shift()?.(null);
  await until(200);
  expect(typed).toEqual([dummy]);

  how = null;
  await tap("Tab");
  await expect.poll(() => typed).toEqual([dummy, "\t"]);
});

test("a closed terminal gets nothing more: not what waits for a send, and not a late clipboard", async () => {
  clipboard(async () => dummy);
  const sent = await open(() => "later");
  await sent.tap("Paste");
  await sent.tap("Enter");
  await sent.leave();
  sent.waiting.shift()?.(null);
  await until(200);
  expect(sent.typed).toEqual([dummy]);

  let give: (text: string) => void = () => undefined;
  clipboard(() => new Promise((done) => (give = done)));
  const read = await open();
  await read.tap("Paste");
  await read.leave();
  give(dummy);
  await until(200);
  expect(read.typed).toEqual([]);
});

test("a line break while a word is composed waits for the word", async () => {
  const { field, typed } = await open();
  field.focus();
  await cdp().send("Input.imeSetComposition", { text: "ls", selectionStart: 2, selectionEnd: 2 });
  const how = { inputType: "insertLineBreak", isComposing: true, bubbles: true, cancelable: true };
  field.dispatchEvent(new InputEvent("beforeinput", how));
  await until(150);
  expect(typed).toEqual([]);

  await cdp().send("Input.insertText", { text: "ls" });
  await expect.poll(() => typed.join("")).toBe("ls\r");
});

const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

// Simulate a browser that refuses the focus change. Chromium still drives the IME and xterm.
// Only tests of the pending-word path use this. Rule 4a exercises the unmodified field.
function refuseBlur(field: HTMLTextAreaElement) {
  Object.defineProperty(field, "blur", { configurable: true, value: () => undefined });
}

function keyboardEnter(field: HTMLTextAreaElement) {
  const how = { inputType: "insertLineBreak", isComposing: true, bubbles: true, cancelable: true };
  field.dispatchEvent(new InputEvent("beforeinput", how));
}

for (const order of ["bar only", "keyboard first", "bar first"]) {
  test("word in progress: bar Enter waits and submits once, " + order, async () => {
    const { field, tap, typed } = await open();
    refuseBlur(field);
    field.focus();
    await compose("vie");
    if (order === "keyboard first") keyboardEnter(field);
    await tap("Enter");
    if (order === "bar first") keyboardEnter(field);
    expect.soft(typed.slice()).toEqual([]);

    await cdp().send("Input.insertText", { text: "viết" });
    await until(200);
    expect(typed).toEqual(["viết", "\r"]);
  });
}

test("word in progress: cancellation drops the pending Enter but a fresh Enter works", async () => {
  const { field, tap, typed } = await open();
  refuseBlur(field);
  field.focus();
  await compose("vie");
  await tap("Enter");
  keyboardEnter(field);
  await compose("");
  await until(200);
  expect(typed).toEqual([]);

  await tap("Enter");
  await expect.poll(() => typed).toEqual(["\r"]);
});

test("stream end drops queued keys behind an unanswered send on a mounted screen", async () => {
  let how: null | "later" = "later";
  const { tap, end, waiting, typed } = await open(() => how);
  await tap("Tab");
  await tap("Enter");
  await tap("Escape");
  expect(typed).toEqual(["\t"]);
  await end();

  how = null;
  waiting.shift()?.(null);
  await until(200);
  expect(typed).toEqual(["\t"]);
});

test("stream end drops a late paste and the Enter behind it on a mounted screen", async () => {
  let give: (text: string) => void = () => undefined;
  clipboard(() => new Promise((done) => (give = done)));
  const { tap, end, typed } = await open();
  await tap("Paste");
  await tap("Enter");
  await end("link ended");

  give(dummy);
  await until(200);
  expect(typed).toEqual([]);
});

test("stream end drops a word and keyboard Enter still pending on a mounted screen", async () => {
  const { field, typed, end } = await open();
  field.focus();
  await compose("vie");
  keyboardEnter(field);
  await end();

  await cdp().send("Input.insertText", { text: "viết" });
  await until(200);
  expect(typed).toEqual([]);
});

// xterm can flush its textarea synchronously on a native keydown. The second order dispatches
// in the same turn as compositionend, after it bubbles through the screen and before xterm's timer.
for (const order of ["before", "after"]) {
  test("pending bar Enter: native keydown " + order + " compositionend", async () => {
    const { field, host, tap, typed } = await open();
    refuseBlur(field);
    field.focus();
    await compose("viết");
    await tap("Enter");
    let presses = 0;
    const enter = () => {
      presses++;
      const key = { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true };
      field.dispatchEvent(new KeyboardEvent("keydown", key));
      field.dispatchEvent(new KeyboardEvent("keyup", key));
    };

    if (order === "before") enter();
    else host.addEventListener("compositionend", enter, { once: true });
    await cdp().send("Input.insertText", { text: "viết" });
    await until(200);
    expect(presses).toBe(1);
    expect(typed).toEqual(["viết", "\r"]);
  });
}

test("pending bar Enter: a later Paste waits for the word and Enter", async () => {
  clipboard(async () => dummy);
  const { field, tap, typed } = await open();
  refuseBlur(field);
  field.focus();
  await compose("vie");
  await tap("Enter");
  await tap("Paste");
  expect.soft(typed.slice()).toEqual([]);

  await cdp().send("Input.insertText", { text: "viết" });
  await until(200);
  expect(typed).toEqual(["viết", "\r", dummy]);
});

// Control the order in a single turn. xterm itself still reads the textarea on its next turn.
function composition(field: HTMLTextAreaElement) {
  let start = field.value.length;
  const fire = (type: string, data: string) =>
    field.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  return {
    begin: (text: string) => {
      start = field.value.length;
      fire("compositionstart", "");
      fire("compositionupdate", text);
      field.value += text;
    },
    commit: () => fire("compositionend", field.value.slice(start)),
    cancel: () => {
      field.value = field.value.slice(0, start);
      fire("compositionend", "");
    },
  };
}

test("input order: an unfinished word times out without sending the waiting line", async () => {
  clipboard(async () => "A");
  const { field, tap, typed, says } = await open();
  refuseBlur(field);
  field.focus();
  await compose("vie");
  await tap("Enter");
  await tap("Paste");
  await tap("Tab");
  await until(1550);

  expect.soft(typed.slice()).toEqual([]);
  expect.soft(field.value).toContain("vie");
  expect.soft(says()).toBe("Not sent. Finish the word, then tap Enter again.");
  await compose("");
  await tap("Tab");
  expect(typed).toEqual(["\t"]);
});

test("input order: a second word starts before xterm delivers the first", async () => {
  clipboard(async () => "A");
  const { field, tap, typed } = await open();
  const word = composition(field);
  word.begin("W");
  await tap("Enter");
  await tap("Paste");

  word.commit();
  word.begin("Z");
  await until(100);
  word.commit();
  await until(150);
  expect(typed).toEqual(["W", "\r", "A", "Z"]);
});

test("input order: each of two bar taps 250 ms apart gets its own Enter", async () => {
  const { field, tap, typed } = await open();
  field.focus();
  await compose("W");
  await tap("Enter");
  await until(130);
  await tap("Enter");

  await until(150);
  expect(typed).toEqual(["W", "\r", "\r"]);
});

// Each action takes its place immediately. Only "deliver" yields to xterm's pending timer.
const orders = [
  ["W bar native commit deliver", "W\r"],
  ["W bar commit native deliver", "W\r"],
  ["W bar commit deliver native", "W\r\r"],
  ["W native paste bar commit deliver", "W\rA"],
  ["W paste tab bar commit deliver", "WA\t\r"],
  ["W bar paste bar native commit deliver", "W\rA\r"],
  ["W bar native native commit deliver", "W\r\r"],
  ["W bar paste commit Z deliver tab bar commit deliver", "W\rAZ\t\r"],
  ["W bar paste cancel tab", "A\t"],
  ["W bar paste commit Z deliver bar cancel", "W\rA"],
  ["W bar paste tab end commit deliver", ""],
  ["bar native bar", "\r\r\r"],
] as const;

for (const [order, expected] of orders) {
  test("ordered input: " + order, async () => {
    clipboard(async () => "A");
    const { field, tap, typed, end } = await open();
    field.focus();
    const word = composition(field);
    const actions: Record<string, () => unknown> = {
      W: () => word.begin("W"),
      Z: () => word.begin("Z"),
      commit: word.commit,
      cancel: word.cancel,
      deliver: () => until(100),
      bar: () => tap("Enter"),
      paste: () => tap("Paste"),
      tab: () => tap("Tab"),
      end: () => end(),
      native: () => {
        const key = { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true };
        field.dispatchEvent(new KeyboardEvent("keydown", key));
        field.dispatchEvent(new KeyboardEvent("keyup", key));
      },
    };

    for (const action of order.split(" ")) {
      const run = actions[action];
      if (!run) throw Error("Unknown test action");
      await run();
    }
    await until(150);
    expect(typed.join("")).toBe(expected);
  });
}

test("input order: another composition update restarts the wait", async () => {
  const { field, tap, typed, says } = await open();
  refuseBlur(field);
  field.focus();
  await compose("vi");
  await tap("Enter");
  await until(800);
  await compose("vie");
  await until(800);

  expect(says()).toBe("");
  expect(typed).toEqual([]);
  await cdp().send("Input.insertText", { text: "viết" });
  await until(150);
  expect(typed).toEqual(["viết", "\r"]);
});

test("input order: timeout drops even a late clipboard result ahead of the word", async () => {
  const read = Promise.withResolvers<string>();
  clipboard(() => read.promise);
  const { field, tap, typed, says } = await open();
  await tap("Paste");
  refuseBlur(field);
  field.focus();
  await compose("vie");
  await tap("Enter");
  await until(1550);

  expect(says()).toContain("Not sent.");
  await compose("");
  await tap("Tab");
  read.resolve("A");
  await until(150);
  expect(typed).toEqual(["\t"]);
});

test("input order: editing resumes after timeout without a new compositionstart", async () => {
  const { field, tap, typed, says } = await open();
  refuseBlur(field);
  field.focus();
  await compose("vi");
  await tap("Enter");
  await until(1550);
  expect(says()).toContain("Not sent.");

  await compose("vie");
  await tap("Enter");
  expect.soft(typed.slice()).toEqual([]);
  await cdp().send("Input.insertText", { text: "viết" });
  await until(150);
  expect(typed).toEqual(["viết", "\r"]);
});

for (const [key, data] of [
  ["Enter", "\r"],
  ["Tab", "\t"],
  ["Paste", "A"],
] as const) {
  test(
    "rule 4a: Chromium IME holds ls until the bar's " + key + " tap and keeps focus",
    async () => {
      clipboard(async () => "A");
      const { field, tap, typed } = await open();
      const seen: string[] = [];
      field.addEventListener("compositionstart", () => seen.push("start"));
      field.addEventListener("compositionend", () => seen.push("end"));
      field.focus();
      await compose("ls");

      expect(field.value).toContain("ls");
      expect(seen).toEqual(["start"]);
      expect(typed).toEqual([]);
      await tap(key);
      await until(150);

      expect.soft(seen).toEqual(["start", "end"]);
      expect.soft(document.activeElement === field).toBe(true);
      expect(typed).toEqual(["ls", data]);
    },
  );
}

test("rule 4b: the first waiting act starts the fallback even after a long pause", async () => {
  const { field, tap, typed, says } = await open();
  const word = composition(field);
  word.begin("W");
  await until(1000);
  await tap("Enter");
  await until(750);
  expect.soft(says()).toBe("");
  expect.soft(typed.slice()).toEqual([]);

  await until(850);
  expect(says()).toContain("Not sent.");
  expect(typed).toEqual([]);
  word.cancel();
  await tap("Tab");
  expect(typed).toEqual(["\t"]);
});

test("rule 4c: a three second pause in Chromium IME with nothing waiting is silent", async () => {
  const { field, typed, says } = await open();
  field.focus();
  await compose("vie");
  await until(3000);
  expect.soft(says()).toBe("");
  expect.soft(typed.slice()).toEqual([]);

  await cdp().send("Input.insertText", { text: "viết" });
  await until(150);
  expect(typed).toEqual(["viết"]);
});

test("rule 4d: xterm answers cursor and status queries before a stalled word times out", async () => {
  const { field, tap, typed, show, says } = await open();
  composition(field).begin("W");
  await tap("Enter");
  show("\x1b[3;5H\x1b[6n\x1b[5n");
  await until(150);
  expect.soft(typed.slice()).toEqual(["\x1b[3;5R", "\x1b[0n"]);

  await until(1500);
  expect(says()).toContain("Not sent.");
  expect(typed).toEqual(["\x1b[3;5R", "\x1b[0n"]);
});

test("rule 4a: consecutive Chromium compositions keep their own text and focus", async () => {
  const { field, tap, typed, show } = await open();
  field.focus();
  // An internal focus change must not look like a user leaving a focus-reporting program.
  show("\x1b[?1004h");
  await expect.poll(() => typed).toEqual(["\x1b[I"]);

  await compose("viết");
  await tap("Enter");
  await until(150);

  await compose("tiếp");
  await tap("Tab");
  await until(150);
  expect(document.activeElement === field).toBe(true);
  expect(typed).toEqual(["\x1b[I", "viết", "\r", "tiếp", "\t"]);
});

test("rule 4b: another bar key cannot keep a stalled word waiting indefinitely", async () => {
  const { field, tap, typed, says } = await open();
  composition(field).begin("W");
  await tap("Tab");
  await until(850);
  await tap("Enter");
  await until(700);

  expect(says()).toContain("Not sent.");
  expect(typed).toEqual([]);
});

for (const [modifier, expected] of [
  ["Control", "\x03"],
  ["Alt", "\x1bc"],
] as const) {
  test("rule 5: " + modifier + " belongs to the Chromium-composed c only", async () => {
    const { field, tap, typed } = await open();
    field.focus();
    await tap(modifier);
    await compose("c");
    expect(field.value).toContain("c");
    await cdp().send("Input.insertText", { text: "c" });

    await until(150);
    await userEvent.keyboard("d");
    await until(100);
    expect(typed).toEqual([expected, "d"]);
  });
}

test("rule 5: Control tapped inside a Chromium word goes to the next key", async () => {
  const { field, tap, typed } = await open();
  field.focus();
  await compose("c");
  await tap("Control");
  await until(100);

  await userEvent.keyboard("d");
  await until(100);
  expect(typed).toEqual(["c", "\x04"]);
});

test("rule 5: a cancelled Chromium word leaves Control for d", async () => {
  const { field, tap, typed } = await open();
  field.focus();
  await tap("Control");
  await compose("c");
  await compose("");
  await until(100);

  await userEvent.keyboard("d");
  await until(100);
  expect(typed).toEqual(["\x04"]);
});

for (const [key, data] of [
  ["Enter", "\r"],
  ["Paste", "A"],
  ["Tab", "\t"],
] as const) {
  test("rule 6: " + key + " retries the same unfinished Chromium word after timeout", async () => {
    clipboard(async () => "A");
    const { field, tap, typed, says } = await open();
    field.focus();
    refuseBlur(field);
    await compose("ls");
    await tap("Enter");
    await until(1550);
    expect(says()).toContain("Not sent.");

    Reflect.deleteProperty(field, "blur");
    await tap(key);
    await until(150);
    expect(typed).toEqual(["ls", data]);
    expect(document.activeElement === field).toBe(true);
  });
}

test("rule 6: two failed Enter taps leave the word free to finish by itself", async () => {
  const { field, tap, typed, says } = await open();
  field.focus();
  refuseBlur(field);
  await compose("ls");
  await tap("Enter");
  await until(1550);
  expect(says()).toContain("Not sent.");

  await tap("Enter");
  await until(1550);
  expect.soft(typed.slice()).toEqual([]);
  expect(says()).toContain("Not sent.");
  await cdp().send("Input.insertText", { text: "ls" });
  await until(150);
  expect(typed).toEqual(["ls"]);
});

for (const between of ["nothing", "Enter", "Paste", "Tab"]) {
  test("rule 7: xterm delivers WZ together with " + between + " between", async () => {
    clipboard(async () => "A");
    const { field, tap, typed, says } = await open();
    const word = composition(field);
    word.begin("W");
    if (between !== "nothing") await tap(between);
    word.commit();
    word.begin("Z");
    word.commit();

    await until(150);
    expect.soft(typed.slice()).toEqual(["WZ"]);
    if (between === "nothing") expect.soft(says()).toBe("");
    else expect.soft(says()).toContain("Not sent.");
    await tap("Tab");
    expect(typed).toEqual(["WZ", "\t"]);
  });
}

test("rule 8: four plain keys after a lost end arrive immediately, late text arrives once", async () => {
  const { field, tap, typed, says } = await open();
  field.focus();
  const word = composition(field);
  word.begin("W");
  await tap("Enter");
  await until(1550);
  expect(says()).toContain("Not sent.");

  await userEvent.keyboard("abcd");
  await until(100);
  expect.soft(typed.join("")).toBe("abcd");
  word.commit();
  await until(150);
  expect(typed.join("")).toBe("abcdW");
});

test("rule 8: ordinary input without keydown frees a word with no end", async () => {
  const { field, tap, typed } = await open();
  field.focus();
  composition(field).begin("W");
  await tap("Enter");

  for (const data of "abcd") {
    field.dispatchEvent(new InputEvent("input", { inputType: "insertText", data, bubbles: true }));
  }
  await until(100);

  expect(typed.join("")).toBe("abcd");
});

test("rule 8: a second composition cancels an unfinished word and its Enter", async () => {
  const { field, tap, typed } = await open();
  const word = composition(field);
  word.begin("W");
  await tap("Enter");

  word.begin("Z");
  word.commit();
  await until(150);

  expect(typed).toEqual(["Z"]);
});

test("rule 8: composing keys, 229 and modifiers do not abandon a word", async () => {
  const { field, tap, typed } = await open();
  const word = composition(field);
  word.begin("W");
  await tap("Enter");
  for (const key of [
    { key: "Shift", keyCode: 16 },
    { key: "a", keyCode: 229 },
    { key: "Process", keyCode: 229, isComposing: true },
  ]) {
    field.dispatchEvent(new KeyboardEvent("keydown", { ...key, bubbles: true }));
  }

  word.commit();
  await until(150);
  expect(typed).toEqual(["W", "\r"]);
});

test("rule 9: joined words drop the trailing Enter and Tab, then a new Enter works", async () => {
  const { field, tap, typed, key, says } = await open();
  const word = composition(field);
  word.begin("W");
  await tap("Enter");
  word.commit();
  word.begin("Z");
  word.commit();
  key("Tab").click();
  keyboardEnter(field);

  await until(150);
  expect(says()).toContain("Not sent.");
  expect.soft(typed.slice()).toEqual(["WZ"]);
  await tap("Enter");
  expect(typed).toEqual(["WZ", "\r"]);
});

for (const modifier of ["Control", "Alt"]) {
  test("rule 10: cancel respects two taps that turn " + modifier + " back off", async () => {
    const { field, tap, typed, key } = await open();
    refuseBlur(field);
    field.focus();
    await tap(modifier);
    await compose("c");
    await tap(modifier);
    await tap(modifier);

    await compose("");
    await until(100);
    expect.soft(key(modifier).getAttribute("aria-pressed")).toBe("false");
    await userEvent.keyboard("d");
    await until(100);
    expect(typed).toEqual(["d"]);
  });
}

test("rule 11: a late failed send keeps the open word ahead of the next bar Enter", async () => {
  clipboard(async () => "A");
  let how: null | "later" = "later";
  const { field, tap, typed, waiting, says } = await open(() => how);
  field.focus();
  await tap("Paste");
  await expect.poll(() => typed).toEqual(["A"]);
  await compose("W");

  how = null;
  waiting.shift()?.("cannot write A");
  await expect.poll(says).toContain("Not sent: the terminal cannot be reached.");
  expect.soft(typed).toEqual(["A"]);

  await tap("Enter");
  await until(200);
  expect(typed).toEqual(["A", "W", "\r"]);
});

test("rule 11: a paste with nothing to give keeps the open word ahead of the next bar Enter", async () => {
  let give: (text: string) => void = () => undefined;
  clipboard(() => new Promise((done) => (give = done)));
  const { field, tap, typed, says } = await open();
  field.focus();
  await tap("Paste");
  await compose("W");

  give("\n");
  await expect.poll(says).toContain("Nothing to paste");
  expect.soft(typed).toEqual([]);

  await tap("Enter");
  await until(200);
  expect(typed).toEqual(["W", "\r"]);
});

test("rule 11: a word open during a failure goes once when it ends later with nothing waiting", async () => {
  let give: (text: string) => void = () => undefined;
  clipboard(() => new Promise((done) => (give = done)));
  const { field, tap, typed, says } = await open();
  field.focus();
  await tap("Paste");
  await compose("W");

  give("\n");
  await expect.poll(says).toContain("Nothing to paste");
  expect.soft(typed).toEqual([]);

  await cdp().send("Input.insertText", { text: "W" });
  await until(200);
  expect(typed).toEqual(["W"]);
});

test("rule 11: a send with no answer times out and keeps the open word ahead of the next bar Enter", async () => {
  clipboard(async () => "A");
  let how: null | "later" = "later";
  const waits = { slow: 100, lost: 600, clipboard: 10_000 };
  const { field, tap, typed, says, waiting } = await open(() => how, waits);
  field.focus();
  await tap("Paste");
  await expect.poll(() => typed).toEqual(["A"]);
  await compose("W");

  await expect.poll(() => says(), { timeout: 3_000 }).toContain("did not answer");
  expect.soft(typed).toEqual(["A"]);

  waiting.shift()?.(null);
  how = null;
  await tap("Enter");
  await until(200);
  expect(typed).toEqual(["A", "W", "\r"]);
});

for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
  test("rule 12: composed word " + word + " with Enter and a plain key arrives once", async () => {
    const { field, tap, typed } = await open();
    field.focus();
    await compose(word);

    await tap("Enter");
    await userEvent.keyboard("d");
    await until(200);

    expect(typed).toEqual([word, "\r", "d"]);
  });

  test("rule 12: composed word " + word + " with Ctrl held goes as it is and uses the hold once", async () => {
    const { field, tap, typed, key } = await open();
    field.focus();
    await tap("Control");
    await compose(word);

    await tap("Enter");
    await userEvent.keyboard("d");

    await until(200);
    expect(typed).toEqual([word, "\r", "d"]);
    expect(key("Control").getAttribute("aria-pressed")).toBe("false");
  });
}
