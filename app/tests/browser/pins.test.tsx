import { makeTestClock, preset } from "@tinkered/core/testing";
import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import type {} from "vite-plus/test/browser-playwright";
import { cdp, page as browser, userEvent } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import { board } from "@/board";
import { answerNoteCall } from "@/board/answer";
import type { ChatPins, Mission } from "@/board/contract";
import { questionCheck } from "@/board/question-stands";
import { tapWaits } from "@/components/tap";
import { bridge } from "@/paseo/bridge";
import { cardCall, openPanel } from "@/paseo/card-sends";
import { say } from "@/paseo/feed";
import { filePanel } from "@/paseo/files";
import { homes } from "@/paseo/homes";
import { outbox } from "@/paseo/outbox";
import { pongRounds } from "@/shell/wake";

import { fence, offered } from "./genui-mount";
import { genuis, type Genui } from "./genui/bundles";
import { click, leg, memoryStore, mission, openMission } from "./mission-screen";

// The pins of a chat (the human, 12-25: "I'd like it to be pinned"): one chip over the message box with the newest pin's
// line; it opens in place to the card, drawn as a chat message; it stays until someone takes it off.

type Given = Parameters<typeof openMission>[1];

type OnePin = ChatPins["pins"][number];

/** A pin of the lead, at a minute of 12-25. */
const pin = (name: string, text: string, minute: number, more: Partial<OnePin> = {}): OnePin => ({
  pin: name,
  text,
  card: "",
  leg: "",
  by: "paseo-lead-ap",
  at: `2026-12-25T10:${String(minute).padStart(2, "0")}:00Z`,
  ...more,
});

const pinned = (...pins: OnePin[]): ChatPins => ({ project: "mission", slug: "app", pins });

const said = Array.from({ length: 12 }, (_, at) => ({
  seqStart: at + 1,
  timestamp: `2026-12-25T09:${String(at).padStart(2, "0")}:00Z`,
  item: {
    type: "assistant_message",
    text: `Line ${at + 1} of the chat, with a few more words in it.`,
  },
}));

const plain: Mission[] = [mission("app", [leg("menu", "now")])];

async function open(given: Partial<Given>, size: readonly [number, number] = [390, 844]) {
  await browser.viewport(...size);
  // the plugin keeps a card's answer by its pin: the next test has the same one
  for (const key of Object.keys(localStorage)) {
    if (key.includes("genui:")) localStorage.removeItem(key);
  }
  const screen = await openMission("/m/mission/app", {
    missions: plain,
    leads: { app: "idle" },
    timelines: { "lead-app": said },
    store: memoryStore(),
    fill: true,
    ...given,
  });
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await screen.close();
    }
  };
  onTestFinished(close);

  const { element } = screen;
  await expect
    .poll(() => element.querySelector("[data-chat-scroll]")?.textContent, { timeout: 10_000 })
    .toContain(given.timelines?.["lead-app"] ? "three options below" : "Line 12");

  const find = (selector: string) => element.querySelector<HTMLElement>(selector);
  return {
    ...screen,
    close,
    find,
    chip: () => find("[data-pin-chip] button"),
    /** the open panel, or none */
    panel: () => find("[data-pin-panel]:not([hidden])"),
    /** what the open panel holds there: its text, or null when it is not there */
    says: (selector: string) =>
      find(`[data-pin-panel]:not([hidden]) ${selector}`)?.textContent ?? null,
    /** an attribute of the chip's button */
    chipSays: (name: string) => find("[data-pin-chip] button")?.getAttribute(name),
    button: (words: string, within = "[data-over-box]") =>
      [...element.querySelectorAll<HTMLElement>(`${within} button`)].find(
        (one) => one.textContent?.trim() === words,
      ),
    pins: async (...pins: OnePin[]) => {
      await act(async () => screen.writePins.set(pinned(...pins)));
    },
  };
}

const shot = async (name: string) => {
  if (!import.meta.env.VITE_SHOT) return;
  await browser.screenshot({ path: `../../.shots/${name}.png` });
};

test("no pin, no row; one that comes or goes moves no line of the chat; two say how many, the newest first", async () => {
  const { find, chip, pins, element } = await open({});
  expect(find("[data-pin-chip]")).toBeNull();
  const last = () =>
    [...element.querySelectorAll("[data-at]")].at(-1)?.getBoundingClientRect().bottom;
  const before = last();

  await pins(pin("menu", "Which menu do you want?", 1));
  await expect.poll(() => chip()?.textContent).toBe("Which menu do you want?");
  expect(chip()?.getAttribute("aria-label")).toBe("Pinned: Which menu do you want?");
  expect(chip()?.checkVisibility()).toBe(true);
  expect(last()).toBe(before);
  // over the message box, in the strip where the asks are
  expect(chip()?.closest("[data-work-line]")).toBeTruthy();

  await pins(pin("down", "The server is down", 2), pin("menu", "Which menu do you want?", 1));
  await expect.poll(() => chip()?.textContent).toBe("The server is down2");
  expect(chip()?.getAttribute("aria-label")).toBe("Pinned: The server is down, 2 pins");
  expect(last()).toBe(before);

  await pins();
  await expect.poll(() => find("[data-pin-chip]")).toBeNull();
  expect(last()).toBe(before);
});

test("a tap opens the card in place, with who and when; the chip, Esc and a tap outside shut it", async () => {
  const card = "Two ways:\n\n- **Left**, as today\n- Right";
  const { chip, panel, find, element, says, chipSays } = await open({
    pins: [pinned(pin("menu", "Which menu do you want?", 1, { card }))],
  });
  await expect.poll(chip).toBeTruthy();
  expect(panel()).toBeNull();

  await click(chip());
  expect(chipSays("aria-expanded")).toBe("true");
  expect(panel()?.id).toBe(chipSays("aria-controls"));
  expect(says("p")).toBe("Which menu do you want?");
  // drawn as a message: markdown, with nothing to do under it
  expect(says("[data-pin-card] li strong")).toBe("Left");
  expect(says("[aria-label='Copy reply']")).toBeNull();
  expect(says("[data-pin-foot]")).toMatch(/^Pinned by the lead · \d+[mhd]Unpin$/);

  await click(chip());
  expect(panel()).toBeNull();

  await click(chip());
  await userEvent.keyboard("{Escape}");
  await expect.poll(panel).toBeNull();

  // a tap outside only shuts it; one in the panel does not
  await click(chip());
  await click(find("[data-pin-panel] p"));
  expect(panel()).not.toBeNull();
  await click(find("[data-scroller]"));
  await expect.poll(panel).toBeNull();

  // The composer keeps its place underneath. Fold to return to its chip.
  await click(chip());
  const composer = element.querySelector("[data-composer] textarea");
  expect(composer?.checkVisibility({ visibilityProperty: true })).toBe(false);
  await click(find("[data-question-sheet] button[aria-label='Close']"));
  await expect.poll(panel).toBeNull();
  expect(document.activeElement).toBe(chip());
  expect(composer?.checkVisibility({ visibilityProperty: true })).toBe(true);
});

test("a swipe right shuts it, and moves nothing else; the next one opens the missions menu", async () => {
  const { chip, panel, find } = await open({ pins: [pinned(pin("menu", "Which menu?", 1))] });
  await expect.poll(chip).toBeTruthy();
  const strip = find("[data-swipe]");
  const text = find("[data-scroller]");
  if (!strip || !text) throw new Error("no chat");

  const finger = (x: number, y: number) =>
    new Touch({ identifier: 1, target: text, clientX: x, clientY: y });
  const fire = (kind: string, ...touches: Touch[]) =>
    act(async () => text.dispatchEvent(new TouchEvent(kind, { bubbles: true, touches })));
  const swipe = async (x: number, y: number) => {
    await fire("touchstart", finger(40, 300));
    for (const step of [0.25, 0.5, 1]) {
      await new Promise((done) => setTimeout(done, 40));
      await fire("touchmove", finger(40 + (x - 40) * step, 300 + (y - 300) * step));
      if (panel()) expect(strip.style.transform).toBe("");
    }
    await fire("touchend");
  };

  await click(chip());
  // a scroll is not a swipe
  await swipe(60, 500);
  expect(panel()).not.toBeNull();
  await swipe(300, 304);
  await expect.poll(panel).toBeNull();
  expect(strip.hasAttribute("data-menu")).toBe(false);
  expect(strip.style.transform).toBe("");

  await swipe(300, 304);
  expect(strip.hasAttribute("data-menu")).toBe(true);
});

for (const width of [390, 1280]) {
  test(`several pins at ${width}: a list, one open at a time, the newest first`, async () => {
    const { chip, panel } = await open(
      {
        pins: [
          pinned(
            pin("down", "The server is down", 2, { card: "Port 8080 is **shut**.", by: "human" }),
            pin("menu", "Which menu do you want?", 1, { card: "Left or right?" }),
          ),
        ],
      },
      [width, 844],
    );
    await expect.poll(chip).toBeTruthy();
    await shot(`pins-two-closed-${width}`);
    await click(chip());
    const rows = () => [...(panel()?.querySelectorAll("li[data-pin-row]") ?? [])];
    const cards = () =>
      rows().map((one) => one.querySelector("[data-pin-card]")?.textContent ?? "");
    expect(rows().map((one) => one.getAttribute("data-pin-row"))).toEqual(["down", "menu"]);
    expect(cards()).toEqual(["Port 8080 is shut.", ""]);
    expect(panel()?.querySelector("[data-pin-foot]")?.textContent).toContain("Pinned by you");
    await shot(`pins-two-${width}`);

    await click(rows()[1]?.querySelector("button"));
    expect(cards()).toEqual(["", "Left or right?"]);
    await click(rows()[1]?.querySelector("button"));
    expect(cards()).toEqual(["", ""]);
  });
}

test("Unpin takes it off at once; Undo brings it back and writes nothing; after 5 s it is written once", async () => {
  const { chip, button, find, unpins } = await open({
    pins: [pinned(pin("menu", "Which menu do you want?", 1))],
  });
  await expect.poll(chip).toBeTruthy();
  await click(chip());
  await click(button("Unpin"));
  await expect.poll(chip).toBeNull();
  expect(find("[data-pin-undo]")?.textContent).toBe("UnpinnedUndo");
  await shot("pin-undo-390");
  await click(button("Undo"));
  await expect.poll(chip).toBeTruthy();
  expect(find("[data-pin-undo]")).toBeNull();
  expect(unpins).toEqual([]);

  // held, its menu has the same
  await act(async () =>
    chip()?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const item = () => document.querySelector<HTMLElement>("[role=menuitem]");
  await expect.poll(() => item()?.textContent).toBe("Unpin");
  await click(item());
  await expect.poll(chip).toBeNull();
  expect(unpins).toEqual([]);
  await expect.poll(() => unpins, { timeout: 8000 }).toEqual(["mission/app menu"]);
  expect(find("[data-pin-undo]")).toBeNull();
  expect(chip()).toBeNull();
});

test("the agent changes a pin while the human takes it off: its new line shows; the page goes: it is written at once", async () => {
  const { chip, panel, button, pins, unpins } = await open({
    pins: [pinned(pin("menu", "Which menu?", 1), pin("down", "The server is down", 0))],
  });
  await expect.poll(chip).toBeTruthy();
  await click(chip());
  await click(button("Unpin"));
  await expect.poll(() => chip()?.textContent).toBe("The server is down");
  await pins(pin("menu", "Left or right?", 2), pin("down", "The server is down", 0));
  await expect.poll(() => chip()?.textContent).toBe("Left or right?2");

  // the page goes out of sight: it does not wait for Undo, and the changed pin stays
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  onTestFinished(() => void Reflect.deleteProperty(document, "visibilityState"));
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => button("Undo")).toBeUndefined();
  expect(unpins).toEqual([]);
  expect(chip()?.textContent).toBe("Left or right?2");

  if (!panel()) await click(chip());
  await click(button("Unpin"));
  await expect.poll(() => button("Undo")).toBeTruthy();
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => unpins, { timeout: 2000 }).toEqual(["mission/app menu"]);
});

test("one the server cannot take off shows again, with the reason", async () => {
  const { chip, panel, button } = await open({
    pins: [pinned(pin("menu", "Which menu?", 1))],
    unpinRefuses: "the ledger is busy. Try again.",
  });

  await expect.poll(chip).toBeTruthy();
  await click(chip());
  await click(button("Unpin"));
  await expect.poll(chip).toBeNull();
  await expect.poll(chip, { timeout: 8000 }).toBeTruthy();

  if (!panel()) await click(chip());
  expect(panel()?.querySelector("[role=alert]")?.textContent).toBe(
    "Not unpinned: the ledger is busy. Try again.",
  );
});

test("a pin about a leg that asks shows once, in its question: the card in place of the words, with the answer box", async () => {
  const { chip, find, panel, answers, sends, button } = await open({
    missions: [mission("app", [leg("menu", "ask", "Which menu? Left is my pick.")])],
    pins: [
      pinned(
        pin("menu", "Which menu do you want?", 1, { leg: "menu", card: "**Left** or right" }),
        pin("later", "Not asked yet", 0, { leg: "other" }),
      ),
    ],
  });
  await expect.poll(() => find("[data-ask='menu'] button")).toBeTruthy();
  const normal = find("[data-composer] textarea");
  if (!(normal instanceof HTMLTextAreaElement)) throw Error("Missing composer");
  await userEvent.fill(normal, "Keep this draft");

  // the pin of the leg that asks is not in the row; one of a leg that does not ask is
  expect(chip()?.textContent).toBe("Not asked yet");

  await click(find("[data-ask='menu'] button"));
  const ask = () => find("[data-ask-panel='menu']:not([hidden])");
  const inside = (selector: string) => ask()?.querySelector(selector);
  expect(inside("[data-pin-card] strong")?.textContent).toBe("Left");
  expect(inside("[data-ask-text]")).toBeNull();
  // one panel at a time
  await click(chip());
  expect(ask()).toBeNull();
  expect(panel()).not.toBeNull();
  await click(find("[data-ask='menu'] button"));
  expect(panel()).toBeNull();

  const box = ask()?.querySelector("textarea");
  if (!box) throw new Error("no answer box");
  await userEvent.fill(box, "Left");
  await pressSend(ask(), true);
  await expect.poll(() => answers).toEqual(["menu: Left"]);
  await expect.poll(() => sends).toEqual([expect.stringMatching(/^lead-app home: .*Left/)]);

  expect(normal.value).toBe("Keep this draft");
  await expect.poll(ask).toBeNull();
  await click(find("[data-ask='menu'] button"));
  expect(inside("textarea")).toBeNull();
  // unpinned, the question is back in its own words
  await click(button("Unpin", "[data-ask-panel]"));
  await expect
    .poll(() => ask()?.querySelector("[data-ask-text]")?.textContent)
    .toContain("Which menu?");
});

test("a card whose file is gone says so", async () => {
  const { chip, panel } = await open({
    pins: [pinned(pin("menu", "Which menu?", 1, { gone: true }))],
  });
  await expect.poll(chip).toBeTruthy();
  await click(chip());
  expect(panel()?.textContent).toContain("Which menu?Its card is gone.");
});

const question = [
  "Both keep the Accounts page as it is.",
  "",
  `${fence}ui`,
  'Card("Which menu?", [',
  '  Table(["Way", "What you get"], [["Left", "As today, one tap less"], ["Right", "Close to your thumb"]]),',
  '  Row([Button("Take left", Send("Menu: left")), Button("Take right", Send("Menu: right"))])',
  "])",
  fence,
].join("\n");

const pressable = (within: ParentNode | null | undefined, words: string) =>
  [...(within?.querySelectorAll<HTMLElement>('[role="button"], button, [tabindex]') ?? [])].find(
    (one) => one.textContent?.trim() === words,
  );

for (const width of [390, 1280]) {
  test.each(genuis)(
    "$version: a question card at " +
      width +
      ": a button sends to the lead, the panel shuts, the pin stays",
    async (genui) => {
      const sent: unknown[][] = [];
      const { chip, panel, unpins } = await open(
        {
          // the tab's own daemon client: a card's Send goes the whole way to the server
          daemon: null,
          calls: {
            getPluginCatalog: () => offered(genui).catalog(),
            listPlugins: () => offered(genui).plugins(),
            sendAgentMessage: (args) => void sent.push([...args]),
          },
          pins: [pinned(pin("menu", "Which menu do you want?", 1, { card: question }))],
        },
        [width, 844],
      );
      await expect.poll(chip).toBeTruthy();
      await shot(`pin-closed-${genui.version}-${width}`);
      await click(chip());
      await expect.poll(() => pressable(panel(), "Take left"), { timeout: 15_000 }).toBeTruthy();
      expect(panel()?.querySelector("[data-genui]")).toBeTruthy();
      await shot(`pin-open-${genui.version}-${width}`);

      await click(pressable(panel(), "Take left"));
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]?.slice(0, 2)).toEqual(["lead-app", "Menu: left"]);
      await expect.poll(panel).toBeNull();
      expect(chip()?.textContent).toBe("Which menu do you want?");
      expect(unpins).toEqual([]);
      // it opens again after a send
      await click(chip());
      expect(panel()).not.toBeNull();
      expect(panel()?.querySelector("textarea")?.placeholder).toBe("Reply");
    },
  );
}

test("a lead on a linked host: a button in the card sends to that host, and the panel shuts", async () => {
  const [genui] = genuis.slice(-1);
  if (!genui) throw new Error("no plugin");
  const sent: unknown[][] = [];
  const { chip, panel, routed } = await open({
    leads: {},
    farLeads: { app: "idle" },
    timelines: { "far-app": said },
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: (args) => void sent.push([...args]),
    },
    pins: [
      pinned(pin("menu", "Which menu do you want?", 1, { card: question, by: "paseo-far-app" })),
    ],
  });
  await expect.poll(chip).toBeTruthy();
  await click(chip());
  await expect.poll(() => pressable(panel(), "Take right"), { timeout: 15_000 }).toBeTruthy();
  expect(panel()?.querySelector("[data-pin-foot]")?.textContent).toContain("Pinned by the lead");

  await click(pressable(panel(), "Take right"));
  await expect
    .poll(() => sent.map((args) => args.slice(0, 2)))
    .toEqual([["far-app", "Menu: right"]]);
  expect(routed).toContain("sendAgentMessage srv-far");
  await expect.poll(panel).toBeNull();
});

test.each(genuis)("$version: a card open when the plugin starts is drawn then", async (genui) => {
  const ready = Promise.withResolvers<void>();
  onTestFinished(() => ready.resolve());
  const { chip, panel, find } = await open({
    daemon: {
      ...offered(genui),
      catalog: async () => {
        await ready.promise;
        return offered(genui).catalog();
      },
    },
    pins: [pinned(pin("menu", "Which menu do you want?", 1, { card: question }))],
  });
  await expect.poll(chip).toBeTruthy();
  await click(chip());
  expect(find("[data-pin-card]")?.textContent).toContain('Card("Which menu?"');

  ready.resolve();
  await expect.poll(() => pressable(panel(), "Take left"), { timeout: 15_000 }).toBeTruthy();
});

test.each(genuis)(
  "$version: a broken ui block says so and the rest of the pin works; a file link opens the file, a picture is read from the server",
  async (genui) => {
    const asked: string[] = [];
    const card = [
      "See [the notes](docs/notes.md) first.",
      "",
      `${fence}ui`,
      'Card("Broken", [Button("Take',
      fence,
      "",
      `${fence}ui`,
      'Card("Picture", [Image("shots/menu.png", "The menu")])',
      fence,
    ].join("\n");
    const { chip, panel, tab, backend, button } = await open({
      daemon: {
        ...offered(genui),
        invoke: async (...args) => {
          asked.push(JSON.stringify(args));
          return { ok: false, error: "no such file" };
        },
      },
      calls: {
        invokePluginRpc: (args) => {
          asked.push(JSON.stringify(args));
          return { ok: false, error: "no such file" };
        },
      },
      pins: [pinned(pin("menu", "Which menu?", 1, { card }))],
    });
    await tab.run(backend.launch, { input: [{ id: "genui", ...genui }] });
    await expect.poll(chip).toBeTruthy();
    await click(chip());
    await expect
      .poll(() => panel()?.querySelectorAll("[data-genui]").length ?? 0, { timeout: 15_000 })
      .toBeGreaterThan(0);
    expect(button("Unpin")).toBeTruthy();
    // the picture goes through the server's checks, for this chat's agent
    await expect
      .poll(() => asked.filter((one) => one.includes("shots/menu.png")).join())
      .toContain("lead-app");

    const link = [...(panel()?.querySelectorAll<HTMLElement>("a") ?? [])].find((one) =>
      one.textContent?.includes("the notes"),
    );
    await click(link);
    await expect.poll(() => tab.controller(filePanel).get()?.agent).toBe("lead-app");
    // the file lies over the page: the pin is still open under it
    expect(panel()).not.toBeNull();
  },
);

async function projectPins(
  rows: OnePin[],
  width = 390,
  status = "idle",
  height = 844,
  guard?: number,
  send?: (args: readonly unknown[], server?: string) => unknown,
  morePresets: NonNullable<Parameters<typeof openMission>[1]["presets"]> = [],
) {
  await browser.viewport(width, height);
  const sent: unknown[][] = [];
  const presets = [
    ...(guard === undefined ? [] : [preset(tapWaits, () => ({ guard }))]),
    ...morePresets,
  ];
  const screen = await openMission("/m/mission/app#missions", {
    missions: plain,
    leads: { app: "idle" },
    store: memoryStore(),
    fill: true,
    timelines: { "full-id": said },
    daemon: null,
    presets,
    calls: {
      sendAgentMessage: (args, server) => (send ? send(args, server) : void sent.push([...args])),
    },
    reporters: [
      {
        agent: {
          id: "full-id",
          title: "Project chat",
          status,
          provider: "claude",
          workspaceId: "w1",
          cwd: "/repo",
          createdAt: "2026-12-11T10:00:00Z",
          updatedAt: "2026-12-11T12:00:00Z",
          labels: { role: "lead", project: "mission", mission: "reporter" },
          metadata: { mission: { key: "mission/reporter" } },
          pendingPermissions: [],
        },
        project: { projectName: "mission" },
      },
    ],
    pins: [{ project: "mission", slug: "reporter", pins: rows }],
  });
  onTestFinished(screen.close);

  const { element } = screen;
  await expect.poll(() => element.querySelector('a[data-project-chat="mission"]')).toBeTruthy();
  // not in the mission's own chat
  expect(element.querySelector("[data-pin-chip]")).toBeNull();

  await click(element.querySelector<HTMLElement>('a[data-project-chat="mission"]'));
  const chip = () => element.querySelector<HTMLElement>("[data-pin-chip] button");
  await expect.poll(chip, { timeout: 10_000 }).toBeTruthy();
  return { ...screen, chip, sent };
}

test("the Project chat has its pins too, and takes them off", async () => {
  const { element, chip, unpins } = await projectPins([pin("plan", "Pick the next mission", 1)]);
  expect(chip()?.textContent).toBe("Pick the next mission");

  await click(chip());
  const off = [...element.querySelectorAll<HTMLElement>("[data-pin-panel] button")].find(
    (one) => one.textContent === "Unpin",
  );
  await click(off);
  await expect.poll(chip).toBeNull();
  await expect.poll(() => unpins, { timeout: 8000 }).toEqual(["mission/reporter plan"]);
});

const choice = [
  "How should the journal open on a phone?",
  "Pick: A. The next blank line is one tap away.",
  "A: Open the last entry, with the cursor at the end. Keep the date and a link to the archive above the text.",
  "B: Show the week first. Give each entry a short preview and its date, with a small mark for an unfinished draft.",
  "C: Start with a blank page. The last entry stays in the archive and a draft stays on this device until it is sent.",
  "Reason: Most entries are short notes made on the way home. The review of the week can wait until the weekend.",
  "Cost: The archive takes one extra tap. A reader who has never written an entry will see a blank page.",
].join("\n");

async function pair(element: HTMLElement, name: string) {
  if (!import.meta.env.VITE_SHOT) return;
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  onTestFinished(() => {
    root.classList.toggle("dark", dark);
  });

  await document.fonts.ready;
  for (const theme of ["light", "dark"]) {
    root.classList.toggle("dark", theme === "dark");
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    await Promise.all(
      element
        .querySelector("[data-question-sheet]")
        ?.getAnimations()
        .map((a) => a.finished) ?? [],
    );

    await shot(`question-${name}-${theme}`);
  }
}

for (const [width, height] of [
  [320, 360],
  [390, 420],
  [390, 844],
  [1400, 900],
] as const) {
  test(`answer sheet at ${width} by ${height}: the chat stays put and only the question scrolls`, async () => {
    const { element, find, answers, write } = await open(
      {
        timelines: {
          "lead-app": said.map((row, index) => ({
            ...row,
            item:
              index < 6
                ? row.item
                : {
                    type: index % 2 ? "assistant_message" : "user_message",
                    text: [
                      "Can we keep the journal private?",
                      "Entries stay on the device. The archive works offline too.",
                      "Show the date above each note.",
                      "The date is in place. A new note starts with today’s date.",
                      "What will I see when I open the journal tomorrow?",
                      "I’ve put the three options below.",
                    ][index - 6],
                  },
          })),
        },
        places: height > 500,
        missions: [
          mission("app", [leg("journal", "ask", choice), leg("date", "ask", "Show the day too?")]),
        ],
      },
      [width, height],
    );

    const required = (selector: string) => {
      const node = find(selector);
      if (!node) throw Error("Missing " + selector);
      return node;
    };
    const first = () => required("[data-ask='journal'] button");
    const second = () => required("[data-ask='date'] button");
    const pane = required("[data-ask-panel='journal']");
    const normal = required("[data-composer] textarea");
    const lines = required("[data-scroller]");
    if (!(normal instanceof HTMLTextAreaElement)) throw Error("Missing chat");

    await userEvent.fill(normal, "Keep the archive open");
    lines.scrollTop = -90;
    const before = () =>
      [lines.scrollTop, lines.clientHeight, lines.getBoundingClientRect().top] as const;
    const place = before();
    const anchor = required('[data-scroller] [data-at="10"]');
    const yBefore = anchor.getBoundingClientRect().top;
    await click(first());
    const field = pane.querySelector("textarea");
    if (!field) throw Error("Missing answer");

    if (height < 500) await userEvent.fill(field, "A, with the date above it.");
    await pair(element, `${width}${height < 500 ? "-keyboard" : ""}`);
    expect(before()).toEqual(place);
    expect(normal.checkVisibility({ visibilityProperty: true })).toBe(false);
    const sheet = required("[data-question-sheet]");
    expect(sheet.contains(document.activeElement)).toBe(true);

    await Promise.all(sheet.getAnimations().map((animation) => animation.finished));
    const bounds = sheet.getBoundingClientRect();
    expect(bounds.top).toBeGreaterThanOrEqual(place[2]);
    expect(bounds.width).toBe(required("[data-chat-column]").getBoundingClientRect().width);
    expect(sheet.scrollWidth).toBe(sheet.clientWidth);
    expect(bounds.bottom).toBeLessThanOrEqual(height);

    const scroll = required("[data-ask-panel]:not([hidden]) [data-question-scroll]");
    if (height < 500) expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    const send = required("[data-ask-panel]:not([hidden]) button[aria-label=Send]");
    const y = field.getBoundingClientRect().top;
    scroll.scrollTop = scroll.scrollHeight;
    expect(field.getBoundingClientRect().top).toBe(y);
    expect(send.getBoundingClientRect().bottom).toBeLessThanOrEqual(height);

    await userEvent.fill(field, "The last entry");
    await act(async () =>
      write.set(
        mission("app", [
          leg("journal", "ask", choice),
          leg("date", "ask", "Show the day too?"),
          leg("more", "ask", "Keep the year?"),
        ]),
      ),
    );

    expect(document.activeElement).toBe(field);
    await click(second());
    expect(pane.hidden).toBe(true);
    expect(sheet.clientHeight).toBeLessThan(height / 2);
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(second());
    expect(normal.value).toBe("Keep the archive open");

    await click(first());
    expect(field.value).toBe("The last entry");
    await click(find("[data-question-sheet] button[aria-label='Close']"));
    expect(document.activeElement).toBe(first());

    await click(first());
    await act(async () => field.form?.requestSubmit());
    await expect.poll(() => answers).toEqual(["journal: The last entry"]);
    await expect.poll(() => pane.hidden).toBe(true);
    expect(document.activeElement).toBe(first());
    expect(normal.value).toBe("Keep the archive open");
    // A new bubble increases scrollHeight. Hold the actual line, not the offset from the newest end.
    await expect.poll(() => anchor.getBoundingClientRect().top).toBe(yBefore);
    expect(lines.clientHeight).toBe(place[1]);
  });
}

test("a pinned form in the sheet keeps its words on fold and has room for its buttons", async () => {
  const genui = genuis.at(-1);
  if (!genui) throw Error("No plugin");

  const card = [
    fence + "ui",
    '$notes = ""',
    'Card("A new entry", [Form([TextArea($notes, label: "Notes")], submit: "Send answers"), Button("Skip", Send("Skip"))])',
    fence,
  ].join("\n");
  const { chip, panel, element } = await open(
    { daemon: offered(genui), pins: [pinned(pin("notes", "What should we keep?", 1, { card }))] },
    [390, 420],
  );
  await click(chip());
  await expect.poll(() => pressable(panel(), "Skip")).toBeTruthy();

  const notes = () => panel()?.querySelector<HTMLTextAreaElement>("textarea");
  const field = notes();
  if (!field) throw Error("Missing notes");

  expect(panel()?.querySelector("form > textarea[name=text]")?.checkVisibility()).toBe(false);
  await userEvent.fill(field, "Keep the first line");
  await pair(element, "pin-keyboard");
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(chip());
  await click(chip());
  await expect.poll(() => notes()?.value).toBe("Keep the first line");
  expect(pressable(panel(), "Send answers")).toBeTruthy();
});

/** Hold the note, not the tab. Every test ends the hold even on a failed assertion. */
async function answering(
  failure = "",
  wide = false,
  answerNotes?: string[],
  owner = true,
  presets: NonNullable<Given["presets"]> = [],
) {
  const gate = Promise.withResolvers<void>();

  const chat = await open(
    {
      presets,
      missions: [
        mission("app", [leg("date", "ask", "Show the date?"), leg("title", "ask", "Which title?")]),
      ],
      brief: "first",
      timelines: {
        "lead-app": said.slice(-4).map((row, i) => ({
          ...row,
          item: {
            type: i % 2 ? "assistant_message" : "user_message",
            text: [
              "Let’s make a journal for the trip.",
              "The first page is ready. Each entry has a title and a few lines for your notes.",
              "Keep the layout simple.",
              "I’ve put the three options below. Should I show the date above each entry?",
            ][i],
          },
        })),
      },
      answerHold: { held: gate.promise },
      answerRefuses: failure,
      answerNotes,
      answerMoves: answerNotes && owner ? "Building" : undefined,
      places: true,
    },
    wide ? [1400, 900] : [390, 844],
  );
  onTestFinished(() => gate.resolve());
  const chip = (name: string) => chat.find(`[data-ask-bar] [data-ask="${name}"] button`);
  const field = (name: string) =>
    chat.element.querySelector<HTMLTextAreaElement>(`[data-ask-panel="${name}"] textarea`);
  const send = async (name: string, text: string) => {
    await click(chip(name));
    const box = field(name);
    if (!box) throw Error("Missing answer");
    await userEvent.fill(box, text);
    await act(async () => {
      box.form?.requestSubmit();
      box.form?.requestSubmit();
    });
  };
  return { ...chat, chip, field, send, release: gate.resolve };
}

test("before the first note returns, two answers leave the counts and stand in chat order", async () => {
  const chat = await answering("", true);
  const { send, field, chip, answers, sends, find, release, element } = chat;
  await send("date", "Use today");
  expect(field("date")?.value).toBe("");
  expect(chip("date")?.textContent).toContain("Answered");
  expect(find("[data-question-sheet]")).toBeNull();
  expect(find("[data-strip-asks]")?.textContent).toBe("1");

  await send("title", "My journal");
  expect(find("[data-strip-asks]")).toBeNull();
  expect(find("[aria-label='Missions menu'] [data-lead-of=app]")?.className).not.toContain(
    "text-signal-text",
  );

  expect(answers).toEqual(["date: Use today"]);
  expect(element.querySelectorAll("[data-outgoing] [data-sending]")).toHaveLength(2);

  const normal = find("[data-composer] textarea");
  if (!normal) throw Error("Missing normal box");
  await userEvent.fill(normal, "Continue");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => element.querySelectorAll("[data-outgoing]").length).toBe(3);
  expect(sends).toEqual([]);

  release();
  await expect
    .poll(() => sends.map((text) => text.split(": ").at(-1)))
    .toEqual(["Use today", "My journal", "Continue"]);
  expect(answers).toEqual(["date: Use today", "title: My journal"]);

  await landFirst(chat);
});

async function landFirst(chat: Awaited<ReturnType<typeof answering>>) {
  const { find, element } = chat;

  const messageId = find("[data-outgoing]")?.dataset.outgoing;
  const text = "Answer to ask date (on the leg as a human: note): Use today";
  chat.stream.get("lead-app")?.(
    JSON.parse(
      JSON.stringify({
        type: "agent_stream",
        payload: {
          agentId: "lead-app",
          seq: 13,
          epoch: "e1",
          timestamp: said[0]?.timestamp,
          event: {
            type: "timeline",
            provider: "claude",
            item: { type: "user_message", text, messageId },
          },
        },
      }),
    ),
  );
  await expect.poll(() => element.querySelectorAll("[data-outgoing]").length).toBe(2);
  expect(find("[data-chat-scroll]")?.textContent?.split("Use today")).toHaveLength(2);
}

test("a refusal restores the first answer under a newer draft and one press retries only the first", async () => {
  const { send, field, chip, find, release, element, answers, button } = await answering(
    "The road is busy. Try again.",
  );
  await send("date", "Yes, above the title.");
  await pair(element, "sending");
  expect(find("[data-sending]")).toBeTruthy();

  await click(chip("date"));

  const box = field("date");
  if (!box) throw Error("Missing answer");
  await userEvent.fill(box, "Another idea");

  release();
  await expect.poll(() => find("[data-question-sheet]")?.textContent).toContain("The road is busy");
  expect(chip("date")?.textContent).not.toContain("Answered");
  expect(box.value).toBe("Another idea");
  expect(find("[data-question-sheet]")?.textContent).toContain("Yes, above the title.");

  expect(find("[data-outgoing]")).toBeNull();

  await pair(element, "failure");

  await click(button("Try again"));
  await expect.poll(() => answers.length).toBe(2);
  expect(answers[1]).toBe(answers[0]);
  expect(box.value).toBe("Another idea");
});

test("reloading behind the lock keeps the answer on its question and never sends a bare message", async () => {
  const { send, release, close } = await answering("The road is busy.");
  await send("date", "Yes, please.");
  window.dispatchEvent(new PageTransitionEvent("pagehide"));

  release();
  await close();

  const fresh = await answering();
  await click(fresh.chip("date"));
  expect(fresh.field("date")?.value).toBe("Yes, please.");
  expect(fresh.find("[data-question-sheet]")?.textContent).toContain("Page reloaded");
  expect(fresh.find("[data-outgoing]")).toBeNull();
  expect(fresh.answers).toEqual([]);
});

test("a failed lead send retries without writing a second note", async () => {
  const { send, release, find, answers, chip, button, field } = await answering();
  await send("date", "Yes, unsent");

  release();
  await expect
    .poll(() => find("[data-ask-panel=date]")?.textContent)
    .toContain("On the leg; not sent");

  await click(chip("date"));
  expect(field("date")?.value).toBe("Yes, unsent");

  await click(button("Try again"));
  expect(find("[data-question-sheet]")).toBeNull();
  await expect
    .poll(() => find("[data-ask-panel=date]")?.textContent)
    .toContain("On the leg; not sent");
  expect(answers).toEqual(["date: Yes, unsent"]);
});

test("the ledger wins after refusal and a fresh question never takes the previous answer", async () => {
  const { write, send, release, chip, field, find } = await answering("Already answered");
  await send("date", "Yes");

  await send("title", "Diary");
  const at = "2026-12-26T00:00:00Z";

  await act(async () =>
    write.set(
      mission("app", [
        leg("date", "ask", "Show the date?", { answered: at }),
        leg("title", "ask", "Which colour?", { since: at }),
      ]),
    ),
  );

  release();
  await expect.poll(() => find("[data-outgoing]")).toBeNull();
  expect(chip("date")?.textContent).toContain("Answered");
  expect(chip("title")?.textContent).not.toContain("Answered");
  expect(field("title")?.value).toBe("");
});

async function heldCard(label: string) {
  const genui = lastGenui();
  const held = Promise.withResolvers<void>();

  const sent: unknown[][] = [];
  const card =
    label === "Take left"
      ? question
      : [
          fence + "ui",
          '$notes = ""',
          'Card("Notes", [Form([TextArea($notes, label: "Notes")], submit: "Send answers")])',
          fence,
        ].join("\n");
  const asAsk = label === "Send answers";
  const { chip, panel, find } = await open({
    missions: asAsk ? [mission("app", [leg("menu", "ask", "Which menu?")])] : plain,
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: async (args) => {
        sent.push([...args]);
        await held.promise;
      },
    },
    pins: [pinned(pin("menu", "Which menu?", 1, { card, leg: asAsk ? "menu" : "" }))],
  });
  onTestFinished(() => held.resolve());
  const opener = () => (asAsk ? find("[data-ask-bar] [data-ask=menu] button") : chip());
  const inside = () =>
    asAsk ? find("[data-ask-panel=menu]:not([hidden]) [data-pin-card]") : panel();
  return { held, sent, find, opener, inside, asAsk };
}

test.each(["Take left", "Send answers"])(
  "a pinned %s lands in the chat once and folds before the daemon answers",
  async (label) => {
    const { held, sent, find, opener, inside, asAsk } = await heldCard(label);
    await click(opener());
    await expect.poll(() => pressable(inside(), label), { timeout: 15000 }).toBeTruthy();
    const notes = inside()?.querySelector<HTMLTextAreaElement>("[data-genui] textarea");
    if (notes) await userEvent.fill(notes, "Use the left side");

    const control = pressable(inside(), label);
    await act(async () => {
      control?.click();
      control?.click();
    });

    await expect.poll(() => sent.length).toBe(1);
    expect(inside()).toBeNull();
    if (asAsk) await expect.poll(() => opener()?.textContent).toContain("Answered");
    expect(find("[data-outgoing]")?.textContent).toContain(
      notes ? "Use the left side" : "Menu: left",
    );
    expect(find("[data-sending]")).toBeTruthy();

    held.resolve();
    await expect.poll(() => find("[data-sending]")).toBeNull();
    expect(sent).toHaveLength(1);
    if (asAsk) expect(opener()?.textContent).not.toContain("Answered");
  },
);

test.each(["since", "textAt"])(
  "a re-ask while the first note is in flight must still need an answer (%s)",
  async (stamp) => {
    const { send, release, write, chip, find, sends, field } = await answering("", true);
    const chipText = () => chip("date")?.textContent;
    const asksText = () => find("[data-strip-asks]")?.textContent;
    const old = () => find("[data-outgoing]");
    const oldText = () => old()?.textContent;
    const fieldValue = () => field("date")?.value;

    await send("date", "Yes to date");
    await act(async () =>
      write.set(
        mission("app", [leg("date", "ask", "Publish now?", { [stamp]: "2026-12-11T10:30:00Z" })]),
      ),
    );

    expect(chipText()).not.toContain("Answered");
    expect(asksText()).toBe("1");
    release();

    await expect.poll(() => old()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(oldText()).toContain("Not sent.");
    expect(oldText()).toContain("The question changed.");
    expect(oldText()).toContain("Yes to date");
    expect(sends).toHaveLength(0);
    expect.soft(chipText()).not.toContain("Answered");
    expect(asksText()).toBe("1");

    expect(fieldValue()).toBe("");
    await send("date", "Yes to date");
    await expect.poll(() => sends.length, { timeout: 3000 }).toBe(1);
    expect(oldText()).toContain("The question changed.");
  },
);

test("fresh answer after other device answered while this tab was queued", async () => {
  const { send, release, write, chip, find, answers, field } = await answering();
  await send("date", "Yes");
  await send("title", "old draft");
  await act(async () =>
    write.set(
      mission("app", [
        leg("date", "ask", "Show the date?"),
        leg("title", "ask", "Which title?", { answered: "2026-12-11T10:30:00Z" }),
      ]),
    ),
  );
  release();
  await expect
    .poll(() => find("[data-ask-panel=title]")?.textContent)
    .toContain("Another answer came first");
  expect(chip("title")?.textContent).toContain("Answered");

  await send("title", "new title");
  await expect.poll(() => field("title")?.form?.querySelector("button")?.disabled).toBe(false);
  expect(field("title")?.value).toBe("");
  expect
    .soft(find("[data-ask-panel=title]")?.textContent)
    .not.toContain("Another answer came first");
  expect(answers).toContain("title: new title");
});

test("reload while ledger commits before its response does not note twice on retry", async () => {
  const notes: string[] = [];
  const a = await answering("", false, notes);
  await a.send("date", "Use today");
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  a.release();
  await expect.poll(() => notes.length).toBe(1);
  await a.close();

  const b = await answering("", false, notes);
  await act(async () =>
    b.write.set(
      mission("app", [leg("date", "now", "Building", { since: "2026-12-11T10:30:00Z" })]),
    ),
  );
  await click(b.chip("date"));
  expect(b.field("date")?.value).toBe("Use today");
  await click(b.button("Try again"));
  b.release();
  await expect.poll(() => b.sends.length).toBe(1);
  expect(notes).toHaveLength(1);
  expect(b.sends[0]).toContain("Use today");
});

test("same leg on two missions counts separately", async () => {
  const chat = await open(
    {
      missions: [
        mission("app", [leg("check", "ask", "Publish?")]),
        mission("orders", [leg("check", "ask", "Keep?")]),
      ],
      leads: { app: "idle", orders: "idle" },
    },
    [1400, 900],
  );
  await click(chat.find("[data-ask-bar] [data-ask=check] button"));
  const box = chat.element.querySelector<HTMLTextAreaElement>("[data-ask-panel=check] textarea");
  if (!box) throw Error("Missing answer");

  await userEvent.fill(box, "Yes");
  await act(async () => box.form?.requestSubmit());
  await expect.poll(() => chat.sends.length).toBe(1);
  expect(chat.find("[data-ask-bar] [data-ask=check]")?.textContent).toContain("Answered");
  expect(
    chat
      .find("[aria-label='Missions menu'] [data-lead-of=orders]")
      ?.classList.contains("text-signal-text"),
  ).toBe(true);
});

test("retry delivers a saved answer when the lead asked without a doer", async () => {
  const notes: string[] = [];
  const a = await answering("", false, notes, false);
  await a.send("date", "Use today");
  const first = a.find("[data-outgoing]")?.dataset.outgoing;
  expect(first).toBeTruthy();

  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  a.release();
  await expect.poll(() => notes.length).toBe(1);
  await expect
    .poll(() => a.find("[data-ask-panel=date]")?.textContent)
    .toContain("Note not confirmed");
  expect(a.sends).toHaveLength(0);
  await a.close();

  const b = await answering("", false, notes, false);
  await act(async () =>
    b.write.set(
      mission("app", [leg("date", "ask", "Show the date?", { answered: "2026-12-11T11:00:00Z" })]),
    ),
  );
  await click(b.chip("date"));
  expect(b.field("date")?.value).toBe("Use today");
  await click(b.button("Try again"));
  b.release();
  await expect.poll(() => b.field("date")?.form?.querySelector("button")?.disabled).toBe(false);

  expect(notes).toHaveLength(1);
  expect.soft(b.find("[data-ask-panel=date]")?.textContent).not.toContain("question changed");
  expect.soft(b.answers).toHaveLength(1);
  expect(b.sends).toHaveLength(1);
  expect(b.sendIds).toEqual([first]);
});

async function pressSend(panel: HTMLElement | null, twice: boolean, shift = 0) {
  const send = panel?.querySelector<HTMLButtonElement>("button[aria-label=Send]");
  if (!send) throw Error("Missing Send");
  await Promise.all(
    (send.closest("[data-question-sheet]")?.getAnimations() ?? []).map((a) =>
      a.finished.catch(() => undefined),
    ),
  );

  const { x, y, width, height } = send.getBoundingClientRect();

  const before = matchMedia("(hover: hover)").matches;

  for (let i = 0; i < (twice ? 2 : 1); i++) {
    const touchPoints = [{ x: x + width / 2 + i * shift, y: y + height / 2, id: 0 }];
    await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints });
    await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  expect(matchMedia("(hover: hover)").matches).toBe(before);
}

async function projectDecision(many: boolean, width: number) {
  const decision = pin("journal", "Q78 · Journal layout", 2, { card: choice });
  const rows = many
    ? [pin("news", "FYI: The journal is ready", 3), decision, pin("date", "Show the date?", 1)]
    : [decision];
  const { element, chip, sent, answers } = await projectPins(rows, width);

  const normal = element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
  if (!normal) throw Error("Missing composer");
  await userEvent.fill(normal, "Chat draft");
  await click(chip());

  const panel = element.querySelector<HTMLElement>("[data-pin-panel]:not([hidden])");
  if (!panel) throw Error("Missing pin panel");
  return { element, chip, sent, answers, normal, panel };
}

async function aboveKeyboard(
  element: HTMLElement,
  panel: HTMLElement,
  name: string,
  width: number,
) {
  const field = () => panel.querySelector("textarea");
  const height = width === 320 ? 360 : 420;
  await browser.viewport(width, height);
  field()?.focus();
  await pair(element, name + "-keyboard");

  const send = panel.querySelector<HTMLButtonElement>("button[aria-label=Send]");
  if (!send) throw Error("Missing Send");
  const scroll = panel.querySelector<HTMLElement>("[data-question-scroll]");
  if (!scroll) throw Error("Missing scroll");
  expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
  expect(scroll.clientHeight).toBeGreaterThan(0);

  const sheet = send.closest("[data-question-sheet]");
  if (!sheet) throw Error("Missing sheet");
  await Promise.all(sheet.getAnimations().map((animation) => animation.finished));
  const before = field()?.getBoundingClientRect().top;
  scroll.scrollTop = scroll.scrollHeight;
  expect(field()?.getBoundingClientRect().top).toBe(before);
  expect(send.getBoundingClientRect().bottom).toBeLessThanOrEqual(height);
  expect(send.getBoundingClientRect().right).toBeLessThanOrEqual(width);
}

async function fillDecision(panel: HTMLElement, many: boolean) {
  const field = () => panel.querySelector("textarea");
  const row = (id: string) => panel.querySelector<HTMLElement>(`[data-pin-row="${id}"] > button`);
  const box = field();
  if (!box) throw Error("Missing answer for the open decision");
  await userEvent.fill(box, "A, with the date");

  if (many) {
    await click(row("date"));
    const other = field();
    if (!other) throw Error("Missing second answer");
    expect(other.value).toBe("");

    await userEvent.fill(other, "Other draft");
    await click(row("journal"));
  }

  expect(field()?.value).toBe("A, with the date");
}

for (const width of [320, 390]) {
  test.each([false, true])(
    "Project pin at " + width + ", multiple %s, sends only the selected decision",
    async (many) => {
      const { element, chip, sent, answers, normal, panel } = await projectDecision(many, width);
      const row = (id: string) =>
        panel.querySelector<HTMLElement>(`[data-pin-row="${id}"] > button`);
      const field = () => panel.querySelector("textarea");
      if (many) {
        expect(field()).toHaveProperty("placeholder", "Reply");
        await click(row("journal"));
      }

      const name = "project-" + width + (many ? "-many" : "-one");
      await pair(element, name);
      await fillDecision(panel, many);
      await aboveKeyboard(element, panel, name, width);
      await pressSend(panel, many);

      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]?.slice(0, 2)).toEqual(["full-id", "Q78 (journal): A, with the date"]);
      expect(sent[0]?.[2]).toMatchObject({ messageId: expect.any(String) });
      expect(answers).toEqual([]);
      expect(normal.value).toBe("Chat draft");

      await click(chip());
      expect(field()?.value).toBe("");
      if (many) {
        await click(row("date"));
        expect(panel.querySelector("textarea")?.value).toBe("Other draft");
      }
      expect(sent).toHaveLength(1);
    },
  );
}

test("a loose decision follows its chat host, with a fresh draft for a replacement and no input on a gone pin", async () => {
  const sent: unknown[][] = [];
  const { chip, panel, pins, routed, answers } = await open({
    leads: {},
    farLeads: { app: "idle" },
    timelines: { "far-app": said },
    daemon: null,
    calls: { sendAgentMessage: (args) => void sent.push([...args]) },
    pins: [pinned(pin("plan", "Decision: next screen", 1))],
  });
  await click(chip());
  const field = () => panel()?.querySelector("textarea");
  const first = field();
  if (!first) throw Error("Missing decision");
  await userEvent.fill(first, "First draft");
  await pins(pin("plan", "Choose the next page", 2));
  const next = field();
  if (!next) throw Error("Missing new decision");
  expect(next.value).toBe("");
  await userEvent.fill(next, "Journal");
  await click(panel()?.querySelector("button[aria-label=Send]"));
  await expect
    .poll(() => sent.map((row) => row.slice(0, 2)))
    .toEqual([["far-app", "plan: Journal"]]);
  expect(routed).toContain("sendAgentMessage srv-far");
  expect(answers).toEqual([]);

  await click(chip());
  await pins(pin("plan", "Q78", 3, { gone: true }));
  expect(panel()).toBeTruthy();
  expect(field()).toBeNull();
});

const standing = [
  {
    id: "door-time",
    title: "Sign-in check · Say Go with Mission open for four minutes, or name a new time in UTC.",
    prefix: "door-time",
  },
  {
    id: "chats",
    title: "Q90 · Show closed chats in the list, or hide them?",
    prefix: "Q90 (chats)",
  },
  { id: "screen", title: "Chọn A hoặc B cho màn hình mới", prefix: "screen" },
];

for (const many of [false, true]) {
  test.each(standing)(
    "standing Project pin $id, multiple " + many,
    async ({ id, title, prefix }) => {
      const selected = pin(id, title, 1);
      const rows = many ? [pin("news", "FYI: The journal is ready", 2), selected] : [selected];
      const { element, chip, sent } = await projectPins(rows, many ? 320 : 390);
      await click(chip());
      const panel = element.querySelector<HTMLElement>("[data-pin-panel]:not([hidden])");
      if (!panel) throw Error("Missing panel");
      if (many) await click(panel.querySelector(`[data-pin-row="${id}"] > button`));

      await pair(element, "review-" + id + (many ? "-many" : "-one"));
      const field = panel.querySelector("textarea");
      if (!field) throw Error("No free-text field for " + id);
      await userEvent.fill(field, "More detail");
      await pressSend(panel, many);
      await expect
        .poll(() => sent.map((args) => args.slice(0, 2)))
        .toEqual([["full-id", prefix + ": More detail"]]);
    },
  );
}

test("a choice-only Form keeps a separate free-text reply", async () => {
  const genui = genuis.at(-1);
  if (!genui) throw Error("No plugin");
  const card = [
    fence + "ui",
    '$side = "Left"',
    'Card("Menu", [Form([Choice($side, ["Left", "Right"])], submit: "Choose side")])',
    fence,
  ].join("\n");
  const { chip, panel, element } = await open({
    daemon: offered(genui),
    pins: [pinned(pin("menu", "Which side?", 1, { card }))],
  });

  await click(chip());
  await expect.poll(() => pressable(panel(), "Choose side")).toBeTruthy();
  await pair(element, "review-choices");
  expect(panel()?.querySelector("textarea")?.checkVisibility()).toBe(true);
});

test.each([true, false])("can write again after delivery (failed: %s)", async (failure) => {
  const sent: unknown[][] = [];
  const { chip, panel, find } = await open({
    daemon: null,
    calls: {
      sendAgentMessage: (args) => {
        sent.push([...args]);
        if (failure) throw Error("Offline");
      },
    },
    pins: [pinned(pin("menu", "Q12 · Which menu?", 1))],
  });
  await click(chip());
  const field = panel()?.querySelector("textarea");
  if (!field) throw Error("Missing first field");
  await userEvent.fill(field, "First");
  await pressSend(panel(), true);
  await expect.poll(() => sent.length).toBe(1);

  await expect.poll(() => find("[data-sending]")).toBeNull();
  await click(chip());
  const next = panel()?.querySelector("textarea");
  if (!next) throw Error("Missing field after send");
  await userEvent.fill(next, "Another word");
  expect(next.value).toBe("Another word");
  if (!failure) {
    await pressSend(panel(), false);
    await expect
      .poll(() => sent.map((args) => args.slice(0, 2)))
      .toEqual([
        ["lead-app", "Q12 (menu): First"],
        ["lead-app", "Q12 (menu): Another word"],
      ]);
  }
});

test.each([320, 390])(
  "a shifted second tap protects the chat draft at %i until the sheet is gone",
  async (width) => {
    const { element, panel, normal, sent } = await projectDecision(false, width);
    await fillDecision(panel, false);
    await browser.viewport(width, width === 320 ? 360 : 420);
    await pressSend(panel, true, 11);
    await expect.poll(() => sent.length).toBe(1);
    expect(normal.value).toBe("Chat draft");

    await new Promise((resolve) => setTimeout(resolve, 450));
    await pressSend(element.querySelector("[data-composer]"), false);
    await expect.poll(() => normal.value).toBe("");
  },
);

async function answerSelected(panel: HTMLElement | null) {
  const field = panel?.querySelector("textarea");
  if (!field) throw Error("No text field");
  await userEvent.fill(field, "Left");
  await pressSend(panel, true);
}

test.each(["second pin", "new version"])(
  "same heading and reply while delivery is pending: %s",
  async (kind) => {
    const held = Promise.withResolvers<void>();
    onTestFinished(() => held.resolve());
    const sent: unknown[][] = [];
    const title = "Q90 · Which side?";
    const { chip, panel, find, pins } = await open({
      daemon: null,
      calls: {
        sendAgentMessage: async (args) => {
          sent.push([...args]);
          await held.promise;
        },
      },
      pins: [pinned(pin("first", title, 2), pin("second", title, 1))],
    });

    await click(chip());
    await answerSelected(panel());
    await expect.poll(() => sent.length).toBe(1);

    if (kind === "new version") await pins(pin("first", title, 3));
    await click(chip());
    if (kind === "second pin") await click(find('[data-pin-row="second"] > button'));

    await answerSelected(panel());
    expect.soft(panel()).toBeNull();
    held.resolve();
    await expect
      .poll(() => sent.map((row) => row.slice(0, 2)))
      .toEqual([
        ["lead-app", "Q90 (first): Left"],
        ["lead-app", kind === "second pin" ? "Q90 (second): Left" : "Q90 (first): Left"],
      ]);
    expect(sent[0]?.[2]).not.toEqual(sent[1]?.[2]);
  },
);

test("late failure then removal leaves the standing pin writable", async () => {
  const held = Promise.withResolvers<void>();
  onTestFinished(() => held.resolve());
  const { chip, panel, find } = await open({
    daemon: null,
    calls: {
      sendAgentMessage: async () => {
        await held.promise;
        throw Error("No reply");
      },
    },
    pins: [pinned(pin("menu", "Q90 · Which side?", 1))],
  });
  await click(chip());
  await answerSelected(panel());
  await expect.poll(() => find("[data-sending]")).toBeTruthy();

  held.resolve();
  await expect.poll(() => find("[data-trouble] [data-remove]")).toBeTruthy();
  await click(find("[data-trouble] [data-remove]"));
  await expect.poll(() => find("[data-outgoing]")).toBeNull();

  await click(chip());
  expect(panel()?.querySelector("textarea")?.checkVisibility()).toBe(true);
});

async function sendButtonAt(panel: HTMLElement) {
  const send = panel.querySelector<HTMLButtonElement>("button[aria-label=Send]");
  if (!send) throw Error("Missing Send");
  await Promise.all(
    (send.closest("[data-question-sheet]")?.getAnimations() ?? []).map((a) =>
      a.finished.catch(() => undefined),
    ),
  );
  const { x, y, width, height } = send.getBoundingClientRect();
  return { send, x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
}

async function touchStartAt(x: number, y: number) {
  await cdp().send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 0 }],
  });
}

async function touchEndAt() {
  await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function touchAt(x: number, y: number) {
  await touchStartAt(x, y);
  await touchEndAt();
}

async function mouseDownAt(x: number, y: number, clickCount = 1) {
  await cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount,
  });
}

async function mouseUpAt(x: number, y: number, clickCount = 1) {
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount,
  });
}

async function mouseClickAt(x: number, y: number, clickCount: number) {
  await mouseDownAt(x, y, clickCount);
  await mouseUpAt(x, y, clickCount);
}

/** The message-box button that comes out at a fixed place; else what is really there, with the place. */
async function boxButtonAt(x: number, y: number, why: string) {
  const start = performance.now();
  for (;;) {
    const node = document.elementFromPoint(x, y);
    const button =
      node instanceof Element ? node.closest<HTMLButtonElement>("[data-composer] button") : null;
    if (button) return button;
    if (performance.now() - start > 1000) {
      const here = node instanceof Element ? node.outerHTML.slice(0, 140) : String(node);
      throw new Error(`${why}: no message-box button at ${x},${y}; elementFromPoint gave ${here}`);
    }
    await new Promise((done) => setTimeout(done, 4));
  }
}

async function pinSheetAt(
  width: number,
  height: number,
  status: string,
  draft: string,
  guard = 3_000,
) {
  const chat = await projectPins(
    [pin("journal", "Q78 · Journal layout", 2, { card: choice })],
    width,
    status,
    height,
    guard,
  );

  const normal = chat.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
  if (!normal) throw Error("Missing composer");
  if (draft) await userEvent.fill(normal, draft);

  await click(chat.chip());
  const panel = chat.element.querySelector<HTMLElement>("[data-pin-panel]:not([hidden])");
  if (!panel) throw Error("Missing pin panel");

  const field = panel.querySelector<HTMLTextAreaElement>("textarea");
  if (!field) throw Error("Missing pin answer");
  await userEvent.fill(field, "A, with the date");

  return { ...chat, normal, panel, field };
}

async function askSheetAt(
  width: number,
  height: number,
  status: string,
  draft: string,
  guard = 3_000,
) {
  const chat = await open(
    {
      leads: { app: status },
      missions: [mission("app", [leg("menu", "ask", choice)])],
      daemon: null,
      presets: [preset(tapWaits, () => ({ guard }))],
    },
    [width, height],
  );

  const normal = chat.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
  if (!normal) throw Error("Missing composer");
  if (draft) await userEvent.fill(normal, draft);

  await expect.poll(() => chat.find("[data-ask='menu'] button")).toBeTruthy();
  await click(chat.find("[data-ask='menu'] button"));
  const panel = chat.element.querySelector<HTMLElement>("[data-ask-panel='menu']:not([hidden])");
  if (!panel) throw Error("Missing ask panel");

  const field = panel.querySelector<HTMLTextAreaElement>("textarea");
  if (!field) throw Error("Missing ask answer");
  await userEvent.fill(field, "Left");

  return { ...chat, normal, panel, field };
}

for (const width of [320, 390]) {
  test(`a second finger tap at ${width} after a pin Send does not stop the running lead`, async () => {
    const height = width === 320 ? 360 : 420;
    const chat = await pinSheetAt(width, height, "running", "");
    expect(chat.normal.value).toBe("");
    await aboveKeyboard(chat.element, chat.panel, `r49-pin-${width}`, width);

    const { x, y } = await sendButtonAt(chat.panel);
    await touchAt(x, y);

    const stop = await boxButtonAt(x, y, `pin ${width} finger`);
    expect(stop.getAttribute("aria-label"), `elementFromPoint at ${x},${y}`).toBe("Stop");
    await touchAt(x, y);

    await expect.poll(() => chat.sent.length).toBe(1);
    expect(chat.sent[0]?.slice(0, 2)).toEqual(["full-id", "Q78 (journal): A, with the date"]);
    expect(chat.sent[0]?.[2]).toMatchObject({ activeTurnBehavior: "steer" });

    await new Promise((done) => setTimeout(done, 150));
    expect(chat.stopped).toEqual([]);
    expect(chat.sent).toHaveLength(1);
  });
}

test("a mouse double-click after a pin Send keeps the chat draft", async () => {
  const chat = await pinSheetAt(1400, 900, "running", "Chat draft");

  const { x, y } = await sendButtonAt(chat.panel);
  await mouseClickAt(x, y, 1);

  const box = await boxButtonAt(x, y, "pin wide mouse");
  expect(box.closest("[data-composer]")).toBeTruthy();
  await mouseClickAt(x, y, 2);

  await expect.poll(() => chat.sent.length).toBe(1);
  expect(chat.sent[0]?.slice(0, 2)).toEqual(["full-id", "Q78 (journal): A, with the date"]);
  expect(chat.normal.value).toBe("Chat draft");

  await new Promise((done) => setTimeout(done, 150));
  expect(chat.sent).toHaveLength(1);
  expect(chat.normal.value).toBe("Chat draft");
});

for (const width of [320, 390]) {
  test(`a second finger tap at ${width} after an ask Send does not stop the running lead`, async () => {
    const height = width === 320 ? 360 : 420;
    const chat = await askSheetAt(width, height, "running", "");
    expect(chat.normal.value).toBe("");
    await aboveKeyboard(chat.element, chat.panel, `r49-ask-${width}`, width);

    const { x, y } = await sendButtonAt(chat.panel);
    await touchAt(x, y);

    const stop = await boxButtonAt(x, y, `ask ${width} finger`);
    expect(stop.getAttribute("aria-label"), `elementFromPoint at ${x},${y}`).toBe("Stop");
    await touchAt(x, y);

    await expect.poll(() => chat.answers).toEqual(["menu: Left"]);
    await new Promise((done) => setTimeout(done, 150));
    expect(chat.stopped).toEqual([]);
    expect(chat.answers).toHaveLength(1);
  });
}

test("a mouse double-click after an ask Send keeps the chat draft", async () => {
  const chat = await askSheetAt(1400, 900, "running", "Chat draft");

  const { x, y } = await sendButtonAt(chat.panel);
  await mouseClickAt(x, y, 1);

  const box = await boxButtonAt(x, y, "ask wide mouse");
  expect(box.closest("[data-composer]")).toBeTruthy();
  await mouseClickAt(x, y, 2);

  await expect.poll(() => chat.answers).toEqual(["menu: Left"]);
  expect(chat.normal.value).toBe("Chat draft");

  await new Promise((done) => setTimeout(done, 150));
  expect(chat.normal.value).toBe("Chat draft");
  expect(chat.sends.filter((one) => one.endsWith(": Chat draft"))).toEqual([]);
});

async function penPressAt(x: number, y: number, detail = 1) {
  const button = await boxButtonAt(x, y, "pen press");
  const init = {
    bubbles: true,
    cancelable: true,
    pointerType: "pen",
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: 1,
  };
  await act(async () => {
    button.dispatchEvent(new PointerEvent("pointerdown", init));
    button.dispatchEvent(new PointerEvent("pointerup", { ...init, buttons: 0 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  });
}

const guardSizes = [
  [320, 360, "320"],
  [390, 420, "390"],
  [1400, 900, "desktop"],
] as const;

async function guardChat(
  width: number,
  height: number,
  button: "Stop" | "Send",
  guard: number,
  name: string,
) {
  const chat = await pinSheetAt(
    width,
    height,
    "running",
    button === "Send" ? "Chat draft" : "",
    guard,
  );
  if (width < 1000) await aboveKeyboard(chat.element, chat.panel, name, width);

  const { x, y } = await sendButtonAt(chat.panel);
  return { ...chat, x, y };
}

async function expectGuarded(chat: Awaited<ReturnType<typeof guardChat>>, button: "Stop" | "Send") {
  await expect.poll(() => chat.sent.length).toBe(1);
  if (button === "Stop") expect(chat.stopped).toEqual([]);
  else expect(chat.normal.value).toBe("Chat draft");
}

async function expectFresh(chat: Awaited<ReturnType<typeof guardChat>>, button: "Stop" | "Send") {
  if (button === "Stop") await expect.poll(() => chat.stopped).toEqual(["full-id"]);
  else {
    await expect.poll(() => chat.sent.length).toBe(2);
    expect(chat.sent[1]?.slice(0, 2)).toEqual(["full-id", "Chat draft"]);
    await expect.poll(() => chat.normal.value).toBe("");
  }
}

for (const [width, height, name] of guardSizes) {
  for (const button of ["Stop", "Send"] as const) {
    test(`mouse press started inside the guard and released after it does not press ${button} at ${name}`, async () => {
      const chat = await guardChat(width, height, button, 1_000, `sg-mouse-in-${name}-${button}`);
      await mouseClickAt(chat.x, chat.y, 1);

      const box = await boxButtonAt(chat.x, chat.y, `mouse inside ${name} ${button}`);
      expect(box.closest("[data-composer]")).toBeTruthy();
      if (button === "Stop") expect(box.getAttribute("aria-label")).toBe("Stop");
      else expect(box.getAttribute("aria-label")).toMatch(/^Send/);

      await mouseDownAt(chat.x, chat.y, 1);
      await new Promise((done) => setTimeout(done, 1_200));
      await mouseUpAt(chat.x, chat.y, 1);
      await new Promise((done) => setTimeout(done, 100));
      await expectGuarded(chat, button);

      await mouseClickAt(chat.x, chat.y, 1);
      await expectFresh(chat, button);
    });
  }
}

for (const [width, height, name] of guardSizes) {
  for (const button of ["Stop", "Send"] as const) {
    test(`a slow second click of a double-click after the guard does not press ${button} at ${name}`, async () => {
      const chat = await guardChat(width, height, button, 200, `sg-slow-${name}-${button}`);
      await mouseClickAt(chat.x, chat.y, 1);

      const box = await boxButtonAt(chat.x, chat.y, `slow dbl ${name} ${button}`);
      expect(box.closest("[data-composer]")).toBeTruthy();

      await new Promise((done) => setTimeout(done, 500));
      await mouseClickAt(chat.x, chat.y, 2);
      await new Promise((done) => setTimeout(done, 100));
      await expectGuarded(chat, button);

      await mouseClickAt(chat.x, chat.y, 1);
      await expectFresh(chat, button);
    });
  }
}

for (const [width, height, name] of guardSizes) {
  for (const button of ["Stop", "Send"] as const) {
    test(`a finger down inside the guard that lifts after it does not press ${button} at ${name}`, async () => {
      const chat = await guardChat(width, height, button, 1_000, `sg-touch-in-${name}-${button}`);
      await touchAt(chat.x, chat.y);

      const box = await boxButtonAt(chat.x, chat.y, `touch inside ${name} ${button}`);
      expect(box.closest("[data-composer]")).toBeTruthy();
      if (button === "Stop") expect(box.getAttribute("aria-label")).toBe("Stop");
      else expect(box.getAttribute("aria-label")).toMatch(/^Send/);

      await touchStartAt(chat.x, chat.y);
      await new Promise((done) => setTimeout(done, 1_200));
      await touchEndAt();
      await new Promise((done) => setTimeout(done, 100));
      await expectGuarded(chat, button);

      await touchAt(chat.x, chat.y);
      await expectFresh(chat, button);
    });
  }
}

for (const [width, height, name] of guardSizes) {
  test(`keyboard and screen reader presses work during the guard at ${name}`, async () => {
    const stopChat = await guardChat(width, height, "Stop", 3_000, `sg-key-${name}`);
    await mouseClickAt(stopChat.x, stopChat.y, 1);
    await expect.poll(() => stopChat.sent.length).toBe(1);

    const stop = await boxButtonAt(stopChat.x, stopChat.y, `keyboard Stop ${name}`);
    expect(stop.getAttribute("aria-label")).toBe("Stop");
    stop.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => stopChat.stopped).toEqual(["full-id"]);

    const sendChat = await guardChat(width, height, "Send", 3_000, `sg-sr-${name}`);
    await mouseClickAt(sendChat.x, sendChat.y, 1);
    await expect.poll(() => sendChat.sent.length).toBe(1);

    const send = await boxButtonAt(sendChat.x, sendChat.y, `screen reader Send ${name}`);
    expect(send.getAttribute("aria-label")).toMatch(/^Send/);
    send.click();
    await expect.poll(() => sendChat.sent.length).toBe(2);
    expect(sendChat.sent[1]?.slice(0, 2)).toEqual(["full-id", "Chat draft"]);
  });
}

for (const button of ["Stop", "Send"] as const) {
  test(`a slow second pen click after the guard is stopped at desktop for ${button}`, async () => {
    const chat = await guardChat(1400, 900, button, 1_000, `sg-pen2-${button}`);
    await mouseClickAt(chat.x, chat.y, 1);

    const box = await boxButtonAt(chat.x, chat.y, `pen2 ${button}`);
    expect(box.closest("[data-composer]")).toBeTruthy();

    await new Promise((done) => setTimeout(done, 1_200));
    await penPressAt(chat.x, chat.y, 2);
    await expectGuarded(chat, button);

    await penPressAt(chat.x, chat.y, 1);
    await expectFresh(chat, button);
  });
}

for (const [width, height, name] of guardSizes) {
  for (const button of ["Stop", "Send"] as const) {
    test(`a pen press works only after the guard at ${name} for ${button}`, async () => {
      const chat = await guardChat(width, height, button, 1_000, `sg-pen-${name}-${button}`);
      await mouseClickAt(chat.x, chat.y, 1);

      const box = await boxButtonAt(chat.x, chat.y, `pen ${name} ${button}`);
      expect(box.closest("[data-composer]")).toBeTruthy();
      if (button === "Stop") expect(box.getAttribute("aria-label")).toBe("Stop");
      else expect(box.getAttribute("aria-label")).toMatch(/^Send/);

      await penPressAt(chat.x, chat.y);
      await expectGuarded(chat, button);

      await new Promise((done) => setTimeout(done, 1_200));
      await penPressAt(chat.x, chat.y);
      await expectFresh(chat, button);
    });
  }
}

test.each(["now", "next"] as const)(
  "a standing leg pin in %s replies in chat without answering an ask",
  async (state) => {
    const sent: unknown[][] = [];
    const { chip, panel, answers, find } = await open({
      missions: [mission("app", [leg("menu", state)])],
      pins: [pinned(pin("next-menu", "Menu update", 1, { leg: "menu" }))],
      daemon: null,
      calls: { sendAgentMessage: (args) => void sent.push([...args]) },
    });

    await click(chip());
    expect(find("[data-ask-panel=menu]")).toBeNull();
    await answerSelected(panel());
    await expect
      .poll(() => sent.map((row) => row.slice(0, 2)))
      .toEqual([["lead-app", "next-menu: Left"]]);
    expect(answers).toEqual([]);
  },
);

async function lostReceipt(far: boolean, running: boolean) {
  const genui = lastGenui();
  const sent: { args: readonly unknown[]; server?: string }[] = [];
  const status = running ? "running" : "idle";
  const where: Partial<Given> = far
    ? { leads: {}, farLeads: { app: status }, timelines: { "far-app": said } }
    : { leads: { app: status } };

  const chat = await open({
    ...where,
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: (args, server) => {
        sent.push({ args, server });
        if (sent.length === 1) throw Error("Receipt lost");
      },
    },
    pins: [pinned(pin("menu", "Which side?", 1, { card: question }))],
  });

  await click(chat.chip());
  await expect.poll(() => pressable(chat.panel(), "Take left")).toBeTruthy();
  return { ...chat, sent };
}

async function sendPinText(panel: HTMLElement | null) {
  const field = panel?.querySelector("textarea");
  if (!field) throw Error("No text field");
  await userEvent.fill(field, "Left");
  await click(panel?.querySelector("button[aria-label=Send]"));
}

for (const far of [false, true]) {
  test.each(["free text", "card"])(
    "pin delivery on " +
      (far ? "linked" : "home") +
      " running lead via %s steers on first try and after a lost receipt",
    async (how) => {
      const { sent, panel, find, pairNow, farNow, sends } = await lostReceipt(far, true);
      if (how === "card") await click(pressable(panel(), "Take left"));
      else await sendPinText(panel());

      await expect.poll(() => find("[data-again]")).toBeTruthy();
      const agent = far ? "far-app" : "lead-app";
      const text = how === "card" ? "Menu: left" : "menu: Left";
      expect
        .soft(sent[0]?.args)
        .toMatchObject([
          agent,
          text,
          { activeTurnBehavior: "steer", messageId: expect.stringMatching(/^mission-human-/) },
        ]);
      expect(sent[0]?.server).toBe(far ? "srv-far" : undefined);

      await act(async () => {
        if (far) farNow({ app: "idle" });
        else pairNow({ app: "idle" }, {});
      });
      await click(find("[data-again]"));
      await expect.poll(() => sent.length + sends.length).toBe(2);
      expect(sends).toEqual([]);
      expect(sent[1]).toEqual(sent[0]);
    },
  );
}

test("pin delivery on an idle home lead stays plain when retried during a turn", async () => {
  const { sent, panel, find, pairNow, sends } = await lostReceipt(false, false);
  await sendPinText(panel());
  await expect.poll(() => find("[data-again]")).toBeTruthy();
  expect(sent[0]?.args[2]).not.toHaveProperty("activeTurnBehavior");

  await act(async () => pairNow({ app: "running" }, {}));
  await click(find("[data-again]"));
  await expect.poll(() => sent.length + sends.length).toBe(2);
  expect(sent[1]).toEqual(sent[0]);
});

const lastGenui = (): Genui => {
  const genui = genuis.at(-1);
  if (!genui) throw Error("Missing plugin");
  return genui;
};

const need = <T extends Element>(node: T | null, what: string) => {
  if (!node) throw Error("Missing " + what);
  return node;
};

const outgoingRow = (host: HTMLElement, words: string) =>
  [...host.querySelectorAll<HTMLElement>("[data-outgoing]")].find((one) =>
    String(one.textContent).includes(words),
  ) ?? null;

const keptRows = () => {
  const Kept = z.object({
    id: z.string(),
    text: z.string(),
    pin: z.optional(z.string()),
    cardArgs: z.optional(z.array(z.unknown())),
  });
  return z
    .array(z.unknown())
    .parse(JSON.parse(sessionStorage.getItem("mission.pending-sends") ?? "[]"))
    .flatMap((one) => {
      const read = Kept.safeParse(one);
      return read.success ? [read.data] : [];
    });
};

function emptyOutbox(chat: Awaited<ReturnType<typeof open>>) {
  const rows = chat.tab.controller(outbox);
  for (const one of rows.get()) rows.delete({ agent: one.agent, id: one.id });
}

test("two open asks with the same words have separate card deliveries while the first receipt is late", async () => {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  const genui = lastGenui();
  const sent: unknown[][] = [];

  const chat = await open({
    daemon: null,
    missions: [mission("app", [leg("one", "ask", "First?"), leg("two", "ask", "Second?")])],
    leads: { app: "idle" },
    pins: [
      pinned(
        pin("a", "First?", 1, { card: question, leg: "one" }),
        pin("b", "Second?", 2, { card: question, leg: "two" }),
      ),
    ],
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: async (args) => {
        sent.push([...args]);
        if (sent.length === 1) await gate.promise;
      },
    },
  });
  try {
    const panel = (name: string) => chat.find(`[data-ask-panel='${name}']:not([hidden])`);
    const sendCard = async (name: string) => {
      await click(chat.find(`[data-ask='${name}'] button`));
      await expect
        .poll(() => pressable(panel(name), "Take left"), { timeout: 15_000 })
        .toBeTruthy();
      await click(pressable(panel(name), "Take left"));
    };

    await sendCard("one");
    await expect.poll(() => sent.length).toBe(1);

    await sendCard("two");
    expect(sent).toHaveLength(1);
    gate.resolve();

    await expect.poll(() => sent.length).toBe(2);
    expect(sent.map((row) => row.slice(0, 2))).toEqual([
      ["lead-app", "Menu: left"],
      ["lead-app", "Menu: left"],
    ]);
    expect(sent[0]?.[2]).not.toEqual(sent[1]?.[2]);
  } finally {
    gate.resolve();
    emptyOutbox(chat);
    await chat.close();
  }
});

test("a card reply waiting behind a message is not sent when the lead changes server", async () => {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  const genui = lastGenui();
  const sent: unknown[][] = [];

  const chat = await open({
    leads: { app: "running" },
    farLeads: {},
    daemon: null,
    pins: [pinned(pin("menu", "Which side?", 1, { card: question }))],
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: async (args) => {
        sent.push([...args]);
        if (sent.length === 1) await gate.promise;
      },
    },
  });
  try {
    const normal = chat.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
    const composerSend = chat.element.querySelector<HTMLButtonElement>(
      '[data-composer] button[aria-label="Send"]',
    );
    if (!normal || !composerSend) throw Error("Missing composer");

    await userEvent.fill(normal, "Earlier");
    await click(composerSend);
    await expect.poll(() => sent.length).toBe(1);

    await click(chat.chip());
    await expect.poll(() => pressable(chat.panel(), "Take left"), { timeout: 15_000 }).toBeTruthy();
    await click(pressable(chat.panel(), "Take left"));
    await expect.poll(() => chat.tab.controller(outbox).get().length).toBe(2);

    chat.leadsNow({});
    chat.farAssignedNow([
      { slug: "app", id: "lead-app", status: "running", created: "2026-12-11T11:00:00Z" },
    ]);
    await expect.poll(() => chat.tab.controller(homes).get()["lead-app"]).toBe("srv-far");
    gate.resolve();
    const cardRow = () =>
      chat.tab
        .controller(outbox)
        .get()
        .find((one) => one.body().text === "Menu: left");
    await expect
      .poll(() => ({ stand: cardRow()?.stand, sends: sent.length }))
      .toEqual({ stand: "unsent", sends: 1 });
    expect(cardRow()?.error).toBe("Its server is not the one it was written for.");
  } finally {
    gate.resolve();
    emptyOutbox(chat);
    await chat.close();
  }
});

test("a reload while a card waits behind another message keeps its pin and card options", async () => {
  sessionStorage.removeItem("mission.pending-sends");
  onTestFinished(() => sessionStorage.removeItem("mission.pending-sends"));
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  const genui = lastGenui();
  const first: unknown[][] = [];

  const chat = await open({
    leads: { app: "running" },
    daemon: null,
    pins: [pinned(pin("menu", "Which side?", 1, { card: question }))],
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: async (args) => {
        first.push([...args]);
        if (first.length === 1) await gate.promise;
      },
    },
  });
  let closed = false;
  const shut = async () => {
    if (closed) return;
    closed = true;
    gate.resolve();
    emptyOutbox(chat);
    await chat.close();
  };
  try {
    const normal = need(
      chat.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea"),
      "composer",
    );
    const composerSend = need(
      chat.element.querySelector<HTMLButtonElement>('[data-composer] button[aria-label="Send"]'),
      "composer Send",
    );

    await userEvent.fill(normal, "Earlier");
    await click(composerSend);
    await expect.poll(() => first.length).toBe(1);

    await click(chat.chip());
    await expect.poll(() => pressable(chat.panel(), "Take left"), { timeout: 15_000 }).toBeTruthy();
    await click(pressable(chat.panel(), "Take left"));
    await expect.poll(() => chat.tab.controller(outbox).get().length).toBe(2);

    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    const card = keptRows().find((one) => one.text === "Menu: left");
    if (!card) throw Error("Missing kept card row");
    expect(card.pin).toEqual(expect.any(String));
    expect(card.cardArgs).toEqual(expect.any(Array));
    expect(card.cardArgs?.[0]).toMatchObject({ messageId: card.id });
    await shut();

    const second: unknown[][] = [];
    const fresh = await open({
      leads: { app: "running" },
      daemon: null,
      pins: [pinned(pin("menu", "Which side?", 1, { card: question }))],
      calls: {
        getPluginCatalog: () => offered(genui).catalog(),
        listPlugins: () => offered(genui).plugins(),
        sendAgentMessage: (args) => void second.push([...args]),
      },
    });
    try {
      const earlier = outgoingRow(fresh.element, "Earlier");
      if (!earlier) throw Error("Missing restored Earlier row");
      await act(async () => earlier.querySelector<HTMLButtonElement>("[data-remove]")?.click());
      await expect.poll(() => outgoingRow(fresh.element, "Earlier")).toBeNull();
      const row = need(outgoingRow(fresh.element, "Menu: left"), "restored card row");
      await click(row.querySelector<HTMLButtonElement>("[data-again]"));

      await expect.poll(() => second.length).toBe(1);
      expect(second[0]?.slice(0, 2)).toEqual(["lead-app", "Menu: left"]);
      expect(second[0]?.[2]).toMatchObject({ messageId: card.id });
    } finally {
      emptyOutbox(fresh);
      await fresh.close();
    }
  } finally {
    await shut();
  }
});

const waitsForLink = (row: () => HTMLElement | null) =>
  expect
    .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
    .toBe("Waiting for the connection");

const linkCall = (genui: Genui | null, send: (args: readonly unknown[]) => unknown) =>
  preset(cardCall, async (_deps, { input }) => {
    if (input.method === "sendAgentMessage") {
      return { kind: "done", value: await send(input.args) } as const;
    }
    if (genui && input.method === "getPluginCatalog") {
      return { kind: "done", value: offered(genui).catalog() } as const;
    }
    if (genui && input.method === "listPlugins") {
      return { kind: "done", value: offered(genui).plugins() } as const;
    }
    return { kind: "failed", error: `no ${input.method} in this test` } as const;
  });

test("a Project pin reply that never left waits for the connection and sends once with the same id", async () => {
  let down = true;
  const attempts: { id?: string }[] = [];
  const sent: unknown[][] = [];
  const chat = await projectPins(
    [pin("plan", "Q78 · Which plan?", 1)],
    390,
    "idle",
    844,
    undefined,
    undefined,
    [
      linkCall(null, (args) => {
        const read = z.object({ messageId: z.string() }).safeParse(args[2]);
        const id = read.success ? read.data.messageId : "";
        attempts.push({ id });
        if (down) {
          throw Object.assign(
            bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "w1"),
            { sent: false },
          );
        }
        sent.push([...args]);
      }),
    ],
  );
  try {
    await click(chat.chip());
    const panel = need(
      chat.element.querySelector<HTMLElement>("[data-pin-panel]:not([hidden])"),
      "pin panel",
    );
    const field = need(panel.querySelector("textarea"), "reply field");
    await userEvent.fill(field, "Probe link");
    await click(need(panel.querySelector<HTMLButtonElement>("button[aria-label=Send]"), "Send"));

    const row = () => need(outgoingRow(chat.element, "Probe link"), "waiting row");
    await waitsForLink(row);

    expect(sent).toHaveLength(0);
    expect(row().textContent).not.toContain("Not sent");
    expect(row().textContent).not.toContain("Could not confirm");

    const id = row().getAttribute("data-outgoing");
    expect(id).toMatch(/^mission-human-/);
    expect(attempts.length).toBeGreaterThan(0);

    down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(1);
    expect(sent).toMatchObject([["full-id", "Q78 (plan): Probe link", { messageId: id }]]);
    await new Promise((done) => setTimeout(done, 500));
    expect(sent).toHaveLength(1);
  } finally {
    down = false;
  }
});

for (const how of ["closed", "replaced"] as const) {
  test(`a waiting pin answer does not go when its question is ${how}: Not sent. The question changed.`, async () => {
    const genui = lastGenui();
    let down = true;
    const sent: unknown[][] = [];
    const chat = await open({
      missions: [mission("app", [leg("menu", "ask", "Which side?")])],
      leads: { app: "idle" },
      daemon: null,
      calls: {
        getPluginCatalog: () => offered(genui).catalog(),
        listPlugins: () => offered(genui).plugins(),
      },
      presets: [
        linkCall(genui, (args) => {
          if (down) {
            throw Object.assign(
              bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "q1"),
              { sent: false },
            );
          }
          sent.push([...args]);
        }),
      ],
      pins: [pinned(pin("menu", "Which side?", 1, { card: question, leg: "menu" }))],
    });
    try {
      await click(chat.find("[data-ask='menu'] button"));
      const panel = () => chat.find("[data-ask-panel='menu']:not([hidden])");
      await expect.poll(() => pressable(panel(), "Take left"), { timeout: 15_000 }).toBeTruthy();
      await click(pressable(panel(), "Take left"));
      const row = () => outgoingRow(chat.element, "Menu: left");
      await expect
        .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
        .toBe("Waiting for the connection");
      expect(sent).toHaveLength(0);

      await act(async () => {
        chat.write.set(
          how === "closed"
            ? mission("app", [leg("menu", "done", "Done")])
            : mission("app", [
                leg("menu", "ask", "Which side?", { textAt: "2026-12-11T10:05:00Z" }),
              ]),
        );
      });
      down = false;
      await act(async () => chat.tab.controller(pongRounds).set(1));
      await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
      expect(row()?.textContent).toContain("Not sent.");
      expect(row()?.textContent).toContain("The question changed.");
      expect(row()?.textContent).toContain("Menu: left");
      await new Promise((done) => setTimeout(done, 500));
      expect(sent).toHaveLength(0);
    } finally {
      down = false;
    }
  });
}

test("a waiting Project pin reply does not go when its pin is taken off or replaced", async () => {
  let down = true;
  const sent: unknown[][] = [];
  const chat = await projectPins(
    [pin("plan", "Q78 · Which plan?", 1)],
    390,
    "idle",
    844,
    undefined,
    undefined,
    [
      linkCall(null, (args) => {
        if (down) {
          throw Object.assign(
            bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "w2"),
            { sent: false },
          );
        }
        sent.push([...args]);
      }),
    ],
  );
  try {
    await click(chat.chip());
    const panel = chat.element.querySelector<HTMLElement>("[data-pin-panel]:not([hidden])");
    const field = panel?.querySelector("textarea");
    if (!field) throw Error("No reply field");
    await userEvent.fill(field, "Probe pin change");
    await click(panel?.querySelector("button[aria-label=Send]"));
    const row = () => outgoingRow(chat.element, "Probe pin change");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");

    await act(async () =>
      chat.writePins.set({
        project: "mission",
        slug: "reporter",
        pins: [pin("plan", "Q78 · Which plan?", 2)],
      }),
    );
    down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(row()?.textContent).toContain("Not sent.");
    expect(row()?.textContent).toContain("The question changed.");
    expect(row()?.textContent).toContain("Probe pin change");
    await new Promise((done) => setTimeout(done, 500));
    expect(sent).toHaveLength(0);
  } finally {
    down = false;
  }
});

test("after the link returns a waiting answer is sending, not waiting, so Remove is gone", async () => {
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const chat = await open({
    missions: [mission("app", [leg("date", "ask", "Show the date?")])],
    leads: { app: "idle" },
    presets: [
      preset(answerNoteCall, async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(bridge.api.fault.make("ask.answer", "link", { sent: false }, "a1"), {
            sent: false,
          });
        }
        await gate.promise;
        return { kind: "noted" } as const;
      }),
    ],
  });
  try {
    await click(chat.find("[data-ask='date'] > button"));
    const box = chat.element.querySelector<HTMLTextAreaElement>("[data-ask-panel='date'] textarea");
    if (!box) throw Error("Missing answer field");
    await userEvent.fill(box, "Use today");
    await act(async () => box.form?.requestSubmit());

    const row = () => chat.find("[data-outgoing]");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => calls).toBe(2);
    expect(row()?.querySelector("[data-waits=link]")).toBeNull();
    expect(row()?.querySelector("[data-remove]")).toBeNull();
    gate.resolve();
    await expect.poll(() => row()?.querySelector("[data-waits=link]")).toBeNull();
  } finally {
    gate.resolve();
  }
});

test("a text answer given while the link is down goes once when it is back: one note, one message", async () => {
  let noteCalls = 0;
  let noted = 0;
  const chat = await open({
    missions: [mission("app", [leg("date", "ask", "Show the date?")])],
    leads: { app: "idle" },
    presets: [
      preset(answerNoteCall, async () => {
        noteCalls += 1;
        if (noteCalls === 1) {
          throw Object.assign(bridge.api.fault.make("ask.answer", "link", { sent: false }, "a1"), {
            sent: false,
          });
        }
        noted += 1;
        return { kind: "noted" } as const;
      }),
    ],
  });
  try {
    await click(chat.find("[data-ask='date'] > button"));
    const box = chat.element.querySelector<HTMLTextAreaElement>("[data-ask-panel='date'] textarea");
    if (!box) throw Error("Missing answer field");
    await userEvent.fill(box, "Use today");
    await act(async () => box.form?.requestSubmit());

    const row = () => chat.find("[data-outgoing]");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const first = row()?.getAttribute("data-outgoing");
    expect(first).toMatch(/^mission-human-/);

    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => chat.sends.length, { timeout: 3000 }).toBe(1);
    expect(noteCalls).toBe(2);
    expect(noted).toBe(1);
    expect(chat.sends).toHaveLength(1);
    expect(chat.sendIds[0]).toBe(first);
    expect(chat.element.textContent).not.toContain("Not sent");
  } finally {
    await chat.close();
  }
});

test("the link drops between the note and the telling: one note, one message", async () => {
  let noteCalls = 0;
  let sayCalls = 0;
  const ids: (string | undefined)[] = [];
  const chat = await open({
    missions: [mission("app", [leg("date", "ask", "Show the date?")])],
    leads: { app: "idle" },
    presets: [
      preset(answerNoteCall, async () => {
        noteCalls += 1;
        return { kind: "noted" } as const;
      }),
      preset(say, async (_, { input }) => {
        sayCalls += 1;
        ids.push(input.messageId);
        if (sayCalls === 1) {
          return { kind: "failed", error: "agent.send: link", link: true } as const;
        }
        return { kind: "sent" } as const;
      }),
    ],
  });
  try {
    await click(chat.find("[data-ask='date'] > button"));
    const box = chat.element.querySelector<HTMLTextAreaElement>("[data-ask-panel='date'] textarea");
    if (!box) throw Error("Missing answer field");
    await userEvent.fill(box, "Use today");
    await act(async () => box.form?.requestSubmit());

    const row = () => chat.find("[data-outgoing]");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const first = row()?.getAttribute("data-outgoing");

    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => sayCalls, { timeout: 3000 }).toBe(2);
    expect(noteCalls).toBe(1);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[0]).toBe(first);
  } finally {
    await chat.close();
  }
});

for (const how of ["replaced", "closed"] as const) {
  test(`the question changes while a text answer waits (${how}): nothing arrives`, async () => {
    let noteCalls = 0;
    const chat = await open({
      missions: [mission("app", [leg("date", "ask", "Show the date?")])],
      leads: { app: "idle" },
      presets: [
        preset(answerNoteCall, async () => {
          noteCalls += 1;
          if (noteCalls === 1) {
            throw Object.assign(
              bridge.api.fault.make("ask.answer", "link", { sent: false }, "a2"),
              { sent: false },
            );
          }
          return { kind: "noted" } as const;
        }),
      ],
    });
    try {
      await click(chat.find("[data-ask='date'] > button"));
      const box = chat.element.querySelector<HTMLTextAreaElement>(
        "[data-ask-panel='date'] textarea",
      );
      if (!box) throw Error("Missing answer field");
      await userEvent.fill(box, "Use today");
      await act(async () => box.form?.requestSubmit());
      await expect
        .poll(() => chat.find("[data-outgoing] [data-waits=link]")?.textContent)
        .toBe("Waiting for the connection");

      await act(async () => {
        chat.write.set(
          how === "replaced"
            ? mission("app", [
                leg("date", "ask", "Show the date?", { textAt: "2026-12-11T10:05:00Z" }),
              ])
            : mission("app", [leg("date", "done", "Done")]),
        );
      });
      await act(async () => chat.tab.controller(pongRounds).set(1));
      await expect.poll(() => chat.find("[data-outgoing] [data-trouble=unsent]")).not.toBeNull();
      expect(noteCalls).toBe(1);
      expect(chat.sends).toHaveLength(0);
      expect(chat.answers).toEqual([]);
      const row = chat.find("[data-outgoing]");
      const rowText = () => row?.textContent ?? "";
      const composerText = () =>
        chat.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea")?.value ?? "";

      expect(rowText()).toContain("Use today");
      expect(rowText()).toContain("Not sent.");
      expect(rowText()).toContain("The question changed.");

      await act(async () => row?.querySelector<HTMLButtonElement>("[data-edit]")?.click());
      expect(composerText()).toContain("Use today");
    } finally {
      await chat.close();
    }
  });
}

test("real Unpin of a pin under an ask while its reply waits: nothing arrives, Not sent with the reason", async () => {
  const genui = lastGenui();
  let down = true;
  let attempts = 0;
  let sent = 0;

  const chat = await open({
    missions: [mission("app", [leg("menu", "ask", "Which side?")])],
    leads: { app: "idle" },
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
    },
    presets: [
      preset(cardCall, async (_, { input }) => {
        if (input.method === "sendAgentMessage") {
          attempts += 1;
          if (down) {
            throw Object.assign(
              bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "w3"),
              { sent: false },
            );
          }
          sent += 1;
          return { kind: "done", value: undefined } as const;
        }
        return { kind: "failed", error: "no " + input.method } as const;
      }),
    ],
    pins: [pinned(pin("menu", "Which side?", 1, { card: question, leg: "menu" }))],
  });
  try {
    await click(chat.find("[data-ask='menu'] button"));
    await expect
      .poll(() => pressable(chat.find("[data-ask-panel='menu']:not([hidden])"), "Take left"), {
        timeout: 15000,
      })
      .toBeTruthy();
    await click(pressable(chat.find("[data-ask-panel='menu']:not([hidden])"), "Take left"));
    const row = () => outgoingRow(chat.element, "Menu: left");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    await click(chat.find("[data-ask='menu'] > button"));

    const unpin = [...chat.element.querySelectorAll<HTMLElement>("[data-ask-panel] button")].find(
      (b) => b.textContent?.trim() === "Unpin",
    );
    if (!unpin) throw Error("Missing Unpin");
    await click(unpin);
    await expect.poll(() => chat.unpins, { timeout: 8000 }).toEqual(["mission/app menu"]);
    await chat.pins();
    await expect
      .poll(
        () =>
          chat.tab.resolve(board.live.pins.of({ project: "mission", slug: "app" })).get()?.pins
            .length ?? -1,
      )
      .toBe(0);

    down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(row()?.textContent).toContain("Not sent.");
    expect(row()?.textContent).toContain("The question changed.");
    expect(row()?.textContent).toContain("Menu: left");
    expect(attempts).toBeGreaterThan(0);
    expect(sent).toBe(0);
  } finally {
    await chat.close();
  }
});

test("Send again after the question changed is refused", async () => {
  const genui = lastGenui();
  const clock = makeTestClock({ now: 1_000 });
  let attempts = 0;
  let sent = 0;

  const chat = await open({
    clock,
    missions: [mission("app", [leg("menu", "ask", "Which side?")])],
    leads: { app: "idle" },
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
    },
    presets: [
      preset(cardCall, async (_, { input }) => {
        if (input.method === "sendAgentMessage") {
          attempts += 1;
          if (attempts === 1) {
            throw Object.assign(
              bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "w4"),
              { sent: false },
            );
          }
          sent += 1;
          return { kind: "done", value: undefined } as const;
        }
        return { kind: "failed", error: "no " + input.method } as const;
      }),
    ],
    pins: [pinned(pin("menu", "Which side?", 1, { card: question, leg: "menu" }))],
  });
  try {
    await click(chat.find("[data-ask='menu'] button"));
    await expect
      .poll(() => pressable(chat.find("[data-ask-panel='menu']:not([hidden])"), "Take left"), {
        timeout: 15000,
      })
      .toBeTruthy();
    await click(pressable(chat.find("[data-ask-panel='menu']:not([hidden])"), "Take left"));
    const row = () => outgoingRow(chat.element, "Menu: left");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");

    await act(async () => clock.advance(121_000));
    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();

    await act(async () =>
      chat.write.set(
        mission("app", [leg("menu", "ask", "Which side?", { textAt: "2026-12-11T10:05:00Z" })]),
      ),
    );
    await click(row()?.querySelector<HTMLButtonElement>("[data-again]") ?? null);
    await expect.poll(() => row()?.textContent ?? "").toContain("The question changed.");
    expect(attempts).toBe(1);
    expect(sent).toBe(0);
  } finally {
    await chat.close();
  }
});

test("a plain chat message after a changed row goes at once", async () => {
  const { send, release, write, find, element, sends } = await answering("", true);
  await send("date", "Yes to date");
  await act(async () =>
    write.set(
      mission("app", [leg("date", "ask", "Publish now?", { textAt: "2026-12-11T10:30:00Z" })]),
    ),
  );
  release();
  await expect.poll(() => find("[data-outgoing] [data-trouble=unsent]")).not.toBeNull();

  const normal = element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
  if (!normal) throw Error("Missing composer");
  await userEvent.fill(normal, "plain after changed");
  await act(async () => normal.form?.requestSubmit());
  await expect
    .poll(() => sends.some((text) => text.includes("plain after changed")), { timeout: 3000 })
    .toBe(true);
});

test("a changed-question Not sent answer survives reload; Edit gives words back; Send again is gone", async () => {
  const first = await open({
    missions: [mission("app", [leg("date", "ask", "Show the date?")])],
    leads: { app: "idle" },
    presets: [
      preset(answerNoteCall, async () => {
        throw Object.assign(bridge.api.fault.make("ask.answer", "link", { sent: false }, "a3"), {
          sent: false,
        });
      }),
    ],
  });
  await click(first.find("[data-ask='date'] > button"));
  const box = first.element.querySelector<HTMLTextAreaElement>("[data-ask-panel='date'] textarea");
  if (!box) throw Error("Missing answer field");
  await userEvent.fill(box, "Use today");
  await act(async () => box.form?.requestSubmit());
  await expect
    .poll(() => first.find("[data-outgoing] [data-waits=link]")?.textContent)
    .toBe("Waiting for the connection");
  await act(async () => {
    first.write.set(
      mission("app", [leg("date", "ask", "Show the date?", { textAt: "2026-12-11T10:05:00Z" })]),
    );
  });
  await act(async () => first.tab.controller(pongRounds).set(1));
  await expect.poll(() => first.find("[data-outgoing] [data-trouble=unsent]")).not.toBeNull();
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  await first.close();

  const fresh = await open({
    missions: [
      mission("app", [leg("date", "ask", "Show the date?", { textAt: "2026-12-11T10:05:00Z" })]),
    ],
    leads: { app: "idle" },
  });
  try {
    const row = () => fresh.find("[data-outgoing]");

    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(row()?.textContent).toContain("Not sent.");
    expect(row()?.textContent).toContain("The question changed.");
    expect(row()?.textContent).toContain("Use today");
    expect(row()?.querySelector("[data-again]")).toBeNull();

    await act(async () => row()?.querySelector<HTMLButtonElement>("[data-edit]")?.click());
    expect(
      fresh.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea")?.value ?? "",
    ).toContain("Use today");
  } finally {
    await fresh.close();
    sessionStorage.removeItem("mission.pending-sends");
  }
});

const twoCardText = [
  fence + "ui",
  'Card("Which side?", [Row([Button("Choose", Send("Menu: left"))])])',
  fence,
].join("\n");

const twoPins = (): [OnePin, OnePin] => [
  pin("one", "Which side?", 1, { card: twoCardText, leg: "menu" }),
  pin("two", "Which side?", 2, { card: twoCardText, leg: "menu" }),
];

async function twoCardChat(state: { down: boolean; attempts: number; sent: unknown[][] }) {
  const genui = lastGenui();
  const pins = twoPins();
  const chat = await open({
    missions: [mission("app", [leg("menu", "ask", "Which side?")])],
    leads: { app: "idle" },
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
    },
    presets: [
      preset(cardCall, async (_, { input }) => {
        if (input.method === "sendAgentMessage") {
          state.attempts += 1;
          if (state.down) {
            throw Object.assign(
              bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "w3"),
              { sent: false },
            );
          }
          state.sent.push([...input.args]);
          return { kind: "done", value: undefined } as const;
        }
        return { kind: "failed", error: "no " + input.method } as const;
      }),
    ],
    pins: [pinned(...pins)],
  });
  const cardButton = (name: string) =>
    pressable(chat.find(`[data-ask-panel='menu'] [data-pin='${name}']`), "Choose");
  const openAsk = async (name: string) => {
    await click(chat.find("[data-ask='menu'] button"));
    await expect.poll(() => cardButton(name), { timeout: 15000 }).toBeTruthy();
    return cardButton(name);
  };

  const rows = () =>
    [...chat.element.querySelectorAll<HTMLElement>("[data-outgoing]")].filter((one) =>
      one.textContent?.includes("Menu: left"),
    );

  return { chat, pins, cardButton, openAsk, rows };
}

test("two cards under one ask: press card one while down, take pin one off, pong keeps it Not sent", async () => {
  const state = { down: true, attempts: 0, sent: [] as unknown[][] };
  const { chat, pins, openAsk, rows } = await twoCardChat(state);
  try {
    await click(await openAsk("one"));
    await expect
      .poll(() => rows().some((one) => one.querySelector("[data-waits=link]")))
      .toBe(true);
    await chat.pins(pins[1]);

    state.down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => rows()[0]?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(rows()[0]?.textContent).toContain("Not sent.");
    expect(rows()[0]?.textContent).toContain("The question changed.");
    expect(state.sent).toHaveLength(0);
  } finally {
    await chat.close();
  }
});

test("two cards under one ask: press card one while down, take pin two off, pong sends once", async () => {
  const state = { down: true, attempts: 0, sent: [] as unknown[][] };
  const { chat, pins, openAsk, rows } = await twoCardChat(state);
  try {
    await click(await openAsk("one"));
    await expect
      .poll(() => rows().some((one) => one.querySelector("[data-waits=link]")))
      .toBe(true);
    await chat.pins(pins[0]);

    state.down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => state.sent.length, { timeout: 3000 }).toBe(1);
  } finally {
    await chat.close();
  }
});

test("two cards under one ask: press one then two while down with equal words, both go once after pong", async () => {
  const state = { down: true, attempts: 0, sent: [] as unknown[][] };
  const { chat, openAsk, rows } = await twoCardChat(state);
  try {
    await click(await openAsk("one"));
    await expect
      .poll(() => rows().some((one) => one.querySelector("[data-waits=link]")))
      .toBe(true);
    await click(await openAsk("two"));
    await expect.poll(() => rows().length).toBe(2);

    state.down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => state.sent.length, { timeout: 3000 }).toBe(2);

    const ids = state.sent.map(
      (args) => z.object({ messageId: z.string() }).parse(args[2]).messageId,
    );
    expect(new Set(ids).size).toBe(2);
  } finally {
    await chat.close();
  }
});

test("two cards under one ask: keyboard Enter on card one while down, take pin one off, pong keeps it Not sent", async () => {
  const state = { down: true, attempts: 0, sent: [] as unknown[][] };
  const { chat, pins, openAsk, rows } = await twoCardChat(state);
  try {
    const button = await openAsk("one");
    button?.focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => rows().some((one) => one.querySelector("[data-waits=link]")))
      .toBe(true);
    await chat.pins(pins[1]);

    state.down = false;
    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => rows()[0]?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(rows()[0]?.textContent).toContain("The question changed.");
    expect(state.sent).toHaveLength(0);
  } finally {
    await chat.close();
  }
});

test("one card pin answered by a script click records its pin in the panel", async () => {
  const state = { down: true, attempts: 0, sent: [] as unknown[][] };
  const genui = lastGenui();
  const only = pin("one", "Which side?", 1, { card: twoCardText, leg: "menu" });
  const chat = await open({
    missions: [mission("app", [leg("menu", "ask", "Which side?")])],
    leads: { app: "idle" },
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
    },
    presets: [
      preset(cardCall, async (_, { input }) => {
        if (input.method === "sendAgentMessage") {
          state.attempts += 1;
          if (state.down) {
            throw Object.assign(
              bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "w3"),
              { sent: false },
            );
          }
          return { kind: "done", value: undefined } as const;
        }
        return { kind: "failed", error: "no " + input.method } as const;
      }),
    ],
    pins: [pinned(only)],
  });
  try {
    await click(chat.find("[data-ask='menu'] button"));
    const button = () => pressable(chat.find("[data-ask-panel='menu'] [data-pin='one']"), "Choose");
    await expect.poll(() => button(), { timeout: 15000 }).toBeTruthy();
    await act(async () => button()?.click());
    await expect.poll(() => chat.tab.resolve(openPanel).pin ?? "").toContain('"one"');
  } finally {
    await chat.close();
  }
});

test("return1 guard browser note: failed check hides chat Send again and Try again notes and tells once with same id", async () => {
  let notes = 0;
  let noted = 0;
  const ids: (string | undefined)[] = [];
  const fault = Object.assign(bridge.api.fault.make("ask.answer", "link", { sent: false }, "f1"), {
    sent: false,
  });

  const chat = await answering("", false, undefined, true, [
    preset(answerNoteCall, async () => {
      notes += 1;
      if (notes === 1) throw fault;
      noted += 1;
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => ({ kind: "failed" }) as const),
    preset(say, async (_, { input }) => {
      ids.push(input.messageId);
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    await chat.send("date", "Use today");
    await expect
      .poll(() => chat.find("[data-outgoing]")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const first = chat.find("[data-outgoing]")?.dataset.outgoing;
    expect(first).toBeTruthy();

    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect
      .poll(() => chat.find("[data-outgoing]")?.textContent ?? "")
      .toContain("Could not check the question.");
    expect(chat.find("[data-outgoing]")?.querySelector("[data-again]")).toBeNull();

    await click(chat.chip("date"));
    expect(chat.find("[data-ask-panel=date]")?.textContent).toContain(
      "Could not check the question.",
    );
    await click(chat.button("Try again"));
    await expect.poll(() => ids.length).toBe(1);
    expect(ids).toEqual([first]);
    expect(notes).toBe(2);
    expect(noted).toBe(1);
    expect(chat.find("[data-outgoing]")?.querySelector("[data-again]")).toBeNull();
  } finally {
    await chat.close();
  }
});

test("return1 guard browser tell: failed check hides chat Send again and Try again tells once with same id", async () => {
  let notes = 0;
  let says = 0;
  const ids: (string | undefined)[] = [];
  const chat = await answering("", false, undefined, true, [
    preset(answerNoteCall, async () => {
      notes += 1;
      return { kind: "noted" } as const;
    }),
    preset(questionCheck, async () => ({ kind: "failed" }) as const),
    preset(say, async (_, { input }) => {
      says += 1;
      ids.push(input.messageId);
      if (says === 1) return { kind: "failed", error: "agent.send: link", link: true } as const;
      return { kind: "sent" } as const;
    }),
  ]);
  try {
    await chat.send("date", "Use today");
    await expect
      .poll(() => chat.find("[data-outgoing]")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const first = chat.find("[data-outgoing]")?.dataset.outgoing;
    expect(first).toBeTruthy();

    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect
      .poll(() => chat.find("[data-outgoing]")?.textContent ?? "")
      .toContain("Could not check the question.");
    expect(chat.find("[data-outgoing]")?.querySelector("[data-again]")).toBeNull();

    await click(chat.chip("date"));
    expect(chat.find("[data-ask-panel=date]")?.textContent).toContain(
      "Could not check the question.",
    );
    await click(chat.button("Try again"));
    await expect.poll(() => says).toBe(2);
    expect(ids).toEqual([first, first]);
    expect(notes).toBe(1);
    expect(chat.find("[data-outgoing]")?.querySelector("[data-again]")).toBeNull();
  } finally {
    await chat.close();
  }
});

for (const one of [
  {
    name: "stale",
    second: { kind: "changed", newer: true } as const,
    sent: 0,
    text: "The question changed.",
  },
  { name: "valid", second: { kind: "stands" } as const, sent: 1, text: "" },
] as const) {
  test(`return1 card retry browser ${one.name}: Send again revalidates the server before dispatch`, async () => {
    const genui = lastGenui();
    let calls = 0;
    let checks = 0;
    const sent: unknown[][] = [];

    const chat = await open({
      missions: [mission("app", [leg("menu", "ask", "Which side?")])],
      leads: { app: "idle" },
      daemon: null,
      calls: {
        getPluginCatalog: () => offered(genui).catalog(),
        listPlugins: () => offered(genui).plugins(),
        sendAgentMessage: (args) => void sent.push([...args]),
      },
      presets: [
        preset(cardCall, async (_, { input }) => {
          if (input.method !== "sendAgentMessage") {
            return { kind: "failed", error: `no ${input.method}` } as const;
          }

          calls += 1;
          if (calls === 1) {
            throw Object.assign(
              bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "cr1"),
              { sent: false },
            );
          }
          sent.push([...input.args]);
          return { kind: "done", value: undefined } as const;
        }),
        preset(questionCheck, async () => {
          checks += 1;
          return checks === 1 ? ({ kind: "failed" } as const) : one.second;
        }),
      ],
      pins: [pinned(pin("menu", "Which side?", 1, { card: question, leg: "menu" }))],
    });
    try {
      await click(chat.find("[data-ask='menu'] button"));
      const panel = () => chat.find("[data-ask-panel='menu']:not([hidden])");
      await expect.poll(() => pressable(panel(), "Take left"), { timeout: 15000 }).toBeTruthy();
      await click(pressable(panel(), "Take left"));
      const row = () => outgoingRow(chat.element, "Menu: left");
      await expect
        .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
        .toBe("Waiting for the connection");

      await act(async () => chat.tab.controller(pongRounds).set(1));
      await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
      expect(row()?.textContent).toContain("Could not check the question.");
      expect(row()?.querySelector("[data-again]")).toBeTruthy();

      await click(row()?.querySelector<HTMLButtonElement>("[data-again]") ?? null);
      await expect.poll(() => sent.length).toBe(one.sent);
      expect(checks).toBe(2);
      expect(calls).toBe(1);
      if (one.sent === 0) {
        await expect.poll(() => row()?.textContent ?? "").toContain(one.text);
        expect(row()?.querySelector("[data-again]")).toBeNull();
      }
    } finally {
      await chat.close();
    }
  });
}

test("return2 card retry browser double tap: one held check and one dispatch", async () => {
  const genui = lastGenui();
  let calls = 0;
  let checks = 0;
  const sent: unknown[][] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const chat = await open({
    missions: [mission("app", [leg("menu", "ask", "Which side?")])],
    leads: { app: "idle" },
    daemon: null,
    calls: {
      getPluginCatalog: () => offered(genui).catalog(),
      listPlugins: () => offered(genui).plugins(),
      sendAgentMessage: (args) => void sent.push([...args]),
    },
    presets: [
      preset(cardCall, async (_, { input }) => {
        if (input.method !== "sendAgentMessage") {
          return { kind: "failed", error: `no ${input.method}` } as const;
        }
        calls += 1;
        if (calls === 1) {
          throw Object.assign(
            bridge.api.fault.make("sendAgentMessage", "link", { sent: false }, "cr2"),
            { sent: false },
          );
        }
        sent.push([...input.args]);
        return { kind: "done", value: undefined } as const;
      }),
      preset(questionCheck, async () => {
        checks += 1;
        if (checks === 1) return { kind: "failed" } as const;
        started.resolve();
        await release.promise;
        return { kind: "stands" } as const;
      }),
    ],
    pins: [pinned(pin("menu", "Which side?", 1, { card: question, leg: "menu" }))],
  });
  try {
    await click(chat.find("[data-ask='menu'] button"));
    const panel = () => chat.find("[data-ask-panel='menu']:not([hidden])");
    await expect.poll(() => pressable(panel(), "Take left"), { timeout: 15000 }).toBeTruthy();
    await click(pressable(panel(), "Take left"));
    const row = () => outgoingRow(chat.element, "Menu: left");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");

    await act(async () => chat.tab.controller(pongRounds).set(1));
    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    const again = row()?.querySelector<HTMLButtonElement>("[data-again]");
    expect(again).toBeTruthy();
    await act(async () => {
      again?.click();
      again?.click();
    });
    await started.promise;
    await new Promise((done) => setTimeout(done, 30));
    expect(checks).toBe(2);
    expect(sent).toHaveLength(0);
    expect(row()?.querySelector("[data-again]")).toBeNull();

    release.resolve();
    await expect.poll(() => sent.length).toBe(1);
    expect(checks).toBe(2);
    expect(calls).toBe(1);
    await new Promise((done) => setTimeout(done, 80));
    expect(sent).toHaveLength(1);
  } finally {
    release.resolve();
    await chat.close();
  }
});

for (const outcome of ["stands", "changed", "failed", "link"] as const) {
  test(`return3 feed receipt wins while unclear card retry holds check (${outcome})`, async () => {
    const genui = lastGenui();
    let checks = 0;
    const sent: unknown[][] = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const chat = await open({
      missions: [mission("app", [leg("menu", "ask", "Which side?")])],
      leads: { app: "idle" },
      daemon: null,
      calls: {
        getPluginCatalog: () => offered(genui).catalog(),
        listPlugins: () => offered(genui).plugins(),
        sendAgentMessage: (args) => void sent.push([...args]),
      },
      presets: [
        preset(cardCall, async (_, { input }) => {
          if (input.method !== "sendAgentMessage") {
            return { kind: "failed", error: `no ${input.method}` } as const;
          }
          return { kind: "failed", error: "Delivery not confirmed." } as const;
        }),
        preset(questionCheck, async () => {
          checks += 1;
          started.resolve();
          await release.promise;
          return outcome === "link"
            ? ({ kind: "link" } as const)
            : outcome === "stands"
              ? ({ kind: "stands" } as const)
              : outcome === "changed"
                ? ({ kind: "changed", newer: true } as const)
                : ({ kind: "failed" } as const);
        }),
      ],
      pins: [pinned(pin("menu", "Which side?", 1, { card: question, leg: "menu" }))],
    });
    try {
      await click(chat.find("[data-ask='menu'] button"));
      const panel = () => chat.find("[data-ask-panel='menu']:not([hidden])");
      await expect.poll(() => pressable(panel(), "Take left"), { timeout: 15000 }).toBeTruthy();
      await click(pressable(panel(), "Take left"));
      const row = () => outgoingRow(chat.element, "Menu: left");
      await expect.poll(() => row()?.querySelector("[data-trouble=unclear]")).not.toBeNull();

      const firstId = row()?.getAttribute("data-outgoing");
      expect(firstId).toMatch(/^mission-human-/);
      await click(row()?.querySelector<HTMLButtonElement>("[data-again]") ?? null);
      await started.promise;

      const held = chat.tab.controller(outbox).get().find((one) => one.id === firstId);
      expect(held?.hold).toBeTruthy();

      const normal = chat.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
      if (!normal) throw Error("Missing normal box");
      await userEvent.fill(normal, "Later message");
      await act(async () => normal.form?.requestSubmit());
      expect(chat.sends).toEqual([]);

      const stream = chat.stream.get("lead-app");
      if (!stream) throw Error("Missing stream");
      stream(
        JSON.parse(
          JSON.stringify({
            type: "agent_stream",
            payload: {
              agentId: "lead-app",
              seq: 99,
              epoch: "e1",
              timestamp: said[0]?.timestamp,
              event: {
                type: "timeline",
                provider: "claude",
                item: { type: "user_message", text: "Menu: left", messageId: firstId },
              },
            },
          }),
        ),
      );

      await expect.poll(() => chat.sends.length, { timeout: 3000 }).toBe(1);
      expect(chat.sends[0]).toContain("Later message");
      const rows = chat.tab.controller(outbox).get();
      expect(rows.find((one) => one.id === firstId)).toBeUndefined();
      expect(rows.some((one) => one.hold)).toBe(false);

      release.resolve();
      await new Promise((done) => setTimeout(done, 100));
      expect(checks).toBe(1);
      expect(sent).toEqual([]);
      expect(chat.sends).toHaveLength(1);
    } finally {
      release.resolve();
      await chat.close();
    }
  });
}
