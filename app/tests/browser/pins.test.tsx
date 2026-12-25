import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";

import type { ChatPins, Mission } from "@/board/contract";
import { filePanel } from "@/paseo/files";

import { fence, offered } from "./genui-mount";
import { genuis } from "./genui/bundles";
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
  onTestFinished(screen.close);

  const { element } = screen;
  await expect
    .poll(() => element.querySelector("[data-chat-scroll]")?.textContent, { timeout: 10_000 })
    .toContain("Line 12");

  const find = (selector: string) => element.querySelector<HTMLElement>(selector);
  return {
    ...screen,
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

  // one in the message box shuts it, and the box takes the words
  await click(chip());
  await userEvent.click(element.querySelector("[data-composer] textarea") ?? document.body);
  await expect.poll(panel).toBeNull();
  expect(document.activeElement?.closest("[data-composer]")).toBeTruthy();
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
  const { chip, find, panel, answers, button } = await open({
    missions: [mission("app", [leg("menu", "ask", "Which menu? Left is my pick.")])],
    pins: [
      pinned(
        pin("menu", "Which menu do you want?", 1, { leg: "menu", card: "**Left** or right" }),
        pin("later", "Not asked yet", 0, { leg: "other" }),
      ),
    ],
  });
  await expect.poll(() => find("[data-ask='menu'] button")).toBeTruthy();
  // the pin of the leg that asks is not in the row; one of a leg that does not ask is
  expect(chip()?.textContent).toBe("Not asked yet");

  await click(find("[data-ask='menu'] button"));
  const ask = () => find("[data-ask-panel='menu']:not([hidden])");
  expect(ask()?.querySelector("[data-pin-card] strong")?.textContent).toBe("Left");
  expect(ask()?.querySelector("[data-ask-text]")).toBeNull();
  // one panel at a time
  await click(chip());
  expect(ask()).toBeNull();
  expect(panel()).not.toBeNull();
  await click(find("[data-ask='menu'] button"));
  expect(panel()).toBeNull();

  const box = ask()?.querySelector("textarea");
  if (!box) throw new Error("no answer box");
  box.value = "Left";
  await act(async () => box.form?.requestSubmit());
  await expect.poll(() => answers).toEqual(["menu: Left"]);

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

test("the Project chat has its pins too, and takes them off", async () => {
  await browser.viewport(390, 844);
  const screen = await openMission("/m/mission/app#missions", {
    missions: plain,
    leads: { app: "idle" },
    store: memoryStore(),
    fill: true,
    timelines: { "full-id": said },
    reporters: [
      {
        agent: {
          id: "full-id",
          title: "Project chat",
          status: "idle",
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
    pins: [
      { project: "mission", slug: "reporter", pins: [pin("plan", "Pick the next mission", 1)] },
    ],
  });
  onTestFinished(screen.close);

  const { element, unpins } = screen;
  await expect.poll(() => element.querySelector('a[data-project-chat="mission"]')).toBeTruthy();
  // not in the mission's own chat
  expect(element.querySelector("[data-pin-chip]")).toBeNull();

  await click(element.querySelector<HTMLElement>('a[data-project-chat="mission"]'));
  const chip = () => element.querySelector<HTMLElement>("[data-pin-chip] button");
  await expect.poll(() => chip()?.textContent, { timeout: 10_000 }).toBe("Pick the next mission");

  await click(chip());
  const off = [...element.querySelectorAll<HTMLElement>("[data-pin-panel] button")].find(
    (one) => one.textContent === "Unpin",
  );
  await click(off);
  await expect.poll(chip).toBeNull();
  await expect.poll(() => unpins, { timeout: 8000 }).toEqual(["mission/reporter plan"]);
});
