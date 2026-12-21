import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { marks } from "@/paseo/find";
import { setChat } from "@/shell/state";

import { leg, memoryStore, mission, openMission } from "./mission-screen";

// pair.4 (mission/mediator-2; the human, 12-21 14:40 and 15:10): a pair mission opens on two chats. Wide, the lead's
// and the doer's side by side, equal, each with its own box; the asks bar over the lead's. Narrow, a toggle
// "Lead | Doer" over the chat area shows one; each keeps its scroll place; a side changed since you looked is medium.
// A solo mission is as before. Shots (VITE_SHOT set): dist/mediator-2/pair-wide.png, pair-narrow-lead.png and
// pair-narrow-doer.png.

const said = "Said at some length to fill the chat, and then some more of it. ";

/** An agent's chat: 40 replies, each a few lines long. */
const chatOf = (who: string) =>
  Array.from({ length: 40 }, (_, at) => ({
    seqStart: at + 1,
    timestamp: `2026-12-21T10:${String(at).padStart(2, "0")}:00Z`,
    item: {
      type: "assistant_message",
      text: `${who} line ${at + 1}. ${said.repeat(2 + (at % 3))}`,
    },
  }));

const legs = [leg("plan", "done"), leg("build", "now"), leg("logo", "ask", "Which logo?")];

const openPair = (doer: string) =>
  openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    leads: { pair: "running" },
    doers: { pair: doer },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });

/** One node, or a test that fails here. */
const one = (element: HTMLElement, selector: string) => {
  const node = element.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`no ${selector}`);
  return node;
};

const side = (element: HTMLElement, who: string) => one(element, `[data-pair-side="${who}"]`);

const tab = (element: HTMLElement, who: string) => one(element, `[data-pair-tab="${who}"]`);

/** What a node's text says, "" when it is not there. */
const text = (element: HTMLElement, selector: string) =>
  element.querySelector(selector)?.textContent ?? "";

/** How many there are. */
const count = (element: HTMLElement, selector: string) => element.querySelectorAll(selector).length;

/** In sight (not hidden from view). */
const seen = (node: HTMLElement) => getComputedStyle(node).visibility === "visible";

/** Laid out (not display: none). */
const drawn = (element: HTMLElement, selector: string) =>
  getComputedStyle(one(element, selector)).display !== "none";

/** A side of the toggle: its words, its ink, picked, new since looked. */
const tabOf = (element: HTMLElement, who: string) => {
  const node = tab(element, who);
  return {
    words: node.textContent,
    ink: one(node, "[data-ink]").className,
    picked: node.getAttribute("aria-selected") === "true",
    fresh: node.hasAttribute("data-fresh"),
  };
};

const shot = async (name: string, element: HTMLElement) => {
  if (import.meta.env.VITE_SHOT) {
    await browser.screenshot({ path: `../../../dist/mediator-2/${name}.png`, element });
  }
};

test("wide, a pair opens on the lead's and the doer's chats side by side, equal, each with its box", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openPair("running");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='doer']"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  await expect.poll(() => text(element, "[data-pair-side='lead']")).toContain("Lead line 40.");
  const lead = side(element, "lead").getBoundingClientRect();
  const doer = side(element, "doer").getBoundingClientRect();
  // lead left, doer right, of one width (within a pixel), both in sight
  expect(lead.right).toBeLessThanOrEqual(doer.left + 1);
  expect(Math.abs(lead.width - doer.width)).toBeLessThan(2);
  expect(lead.width).toBeGreaterThan(300);
  expect([seen(side(element, "lead")), seen(side(element, "doer"))]).toEqual([true, true]);
  // each has its own box; the asks bar is over the lead's chat only
  expect(count(element, "[data-pair-side='lead'] [data-composer] textarea")).toBe(1);
  expect(count(element, "[data-pair-side='doer'] [data-composer] textarea")).toBe(1);
  expect(count(element, "[data-pair-side='lead'] [data-ask-bar]")).toBe(1);
  expect(count(element, "[data-pair-side='doer'] [data-ask-bar]")).toBe(0);
  // a slim head over each says whose chat it is
  expect(text(element, "[data-pair-head='lead']")).toBe("Lead·at work");
  expect(text(element, "[data-pair-head='doer']")).toBe("Doer·at work");
  // no toggle wide; the brief still beside them
  expect(drawn(element, "[data-pair-tabs]")).toBe(false);
  expect(count(element, "[data-brief-pane]")).toBe(1);

  await shot("pair-wide", element);
});

test("wide, find in a pair marks the line in the chat it searched, not the other's of the same number", async () => {
  await browser.viewport(1440, 900);
  const { element, tab: scope, close } = await openPair("running");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='doer']"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  const mark = await scope.resolve(marks);
  // both chats have a line 40: the lead's is found in the lead's chat
  mark.show(40, "line 40", "lead-pair");
  const lit = [...(CSS.highlights.get("find") ?? [])];
  expect(lit.length).toBeGreaterThan(0);
  const inLead = lit.map((range) => side(element, "lead").contains(range.startContainer));
  expect(inLead.every(Boolean)).toBe(true);
  // the doer's find marks its own line 40, and the lead's mark stays
  mark.show(40, "line 40", "doer-pair");
  const both = [...(CSS.highlights.get("find") ?? [])];
  expect(both.some((range) => side(element, "lead").contains(range.startContainer))).toBe(true);
  expect(both.some((range) => side(element, "doer").contains(range.startContainer))).toBe(true);
  // closed, the lead's find clears its marks only
  mark.clear("lead-pair");
  const left = [...(CSS.highlights.get("find") ?? [])];
  expect(left.length).toBeGreaterThan(0);
  expect(left.every((range) => side(element, "doer").contains(range.startContainer))).toBe(true);
  mark.clear("doer-pair");
});

test("narrow, the toggle Lead | Doer shows one chat, with each agent's state as the row says it", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await openPair("idle");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='lead']"), { timeout: 10_000 })
    .toContain("Lead line 40.");
  expect(drawn(element, "[data-pair-tabs]")).toBe(true);
  expect(drawn(element, "[data-pair-head='lead']")).toBe(false);
  // at work semibold, at rest muted; the lead's picked first
  expect(tabOf(element, "lead")).toMatchObject({ words: "Lead·at work", picked: true });
  expect(tabOf(element, "lead").ink).toContain("font-semibold");
  expect(tabOf(element, "doer")).toMatchObject({ words: "Doer·at rest", picked: false });
  expect(tabOf(element, "doer").ink).toContain("text-muted-foreground");
  // the lead's fills the area; the doer's is out of sight
  expect([seen(side(element, "lead")), seen(side(element, "doer"))]).toEqual([true, false]);
  expect(side(element, "lead").getBoundingClientRect().width).toBeGreaterThan(380);

  await shot("pair-narrow-lead", element);

  // a tap shows the doer's chat
  tab(element, "doer").click();
  await expect.poll(() => seen(side(element, "doer"))).toBe(true);
  expect(seen(side(element, "lead"))).toBe(false);
  expect(tabOf(element, "doer").picked).toBe(true);
  await expect.poll(() => text(element, "[data-pair-side='doer']")).toContain("Doer line 40.");

  await shot("pair-narrow-doer", element);

  // the line's own menu, Find in chat: it finds in the lead's chat, so the lead's shows, with its find
  // (the menu loads when first wanted: until then a right click does nothing, so the test clicks again until it opens)
  const line = one(element, "[aria-label='Missions menu'] li[data-mission='mission/pair'] a");
  const item = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[role='menu'][aria-label='mission/pair'] [role='menuitem']",
      ),
    ].find((entry) => entry.textContent === "Find in chat");
  const opened = () => {
    if (!item()) {
      line.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 200 }),
      );
    }
    return item();
  };
  await expect.poll(opened, { timeout: 10_000 }).toBeDefined();
  item()?.click();
  await expect.poll(() => seen(side(element, "lead"))).toBe(true);
  expect(tabOf(element, "lead").picked).toBe(true);
  await expect.poll(() => count(element, "[data-pair-side='lead'] [data-find]")).toBe(1);
});

test("narrow, each chat keeps its scroll place, and a side changed since you looked is medium", async () => {
  await browser.viewport(393, 852);
  const { element, pairNow, close } = await openPair("idle");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='lead']"), { timeout: 10_000 })
    .toContain("Lead line 40.");
  // the reader scrolls up the lead's chat
  const scroller = one(side(element, "lead"), "[data-scroller]");
  scroller.scrollTop = -600;
  await expect.poll(() => scroller.scrollTop).toBeLessThan(-500);
  const kept = scroller.scrollTop;

  // the doer says something new while the lead's chat shows: its side is medium, and said so
  pairNow({ pair: "running" }, { pair: { status: "idle", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => tabOf(element, "doer").fresh).toBe(true);
  expect(tabOf(element, "doer").ink).toContain("font-medium");
  expect(tabOf(element, "doer").words).toContain("new since you looked");

  // a tap on the lead's, picked already, marks nothing seen
  tab(element, "lead").click();
  expect(tabOf(element, "doer").fresh).toBe(true);

  // looked at, it is not new any more
  tab(element, "doer").click();
  await expect.poll(() => seen(side(element, "doer"))).toBe(true);
  expect(tabOf(element, "doer").fresh).toBe(false);

  // back to the lead's: where the reader was
  tab(element, "lead").click();
  await expect.poll(() => seen(side(element, "lead"))).toBe(true);
  expect(Math.abs(scroller.scrollTop - kept)).toBeLessThan(2);
});

test("wide, what the doer says is seen: narrowed after, its side is not new; ⌘F finds in the chat with the cursor", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await openPair("idle");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='doer']"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  // the doer goes to work, in sight beside the lead's chat
  pairNow({ pair: "running" }, { pair: { status: "running", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => text(element, "[data-pair-head='doer']")).toBe("Doer·at work");

  // the cursor in the doer's box: ⌘F (Ctrl+F) opens the doer's find, not the lead's
  one(side(element, "doer"), "[data-composer] textarea").focus();
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
  );
  await expect.poll(() => count(element, "[data-pair-side='doer'] [data-find]")).toBe(1);
  expect(count(element, "[data-pair-side='lead'] [data-find]")).toBe(0);

  // narrowed, the doer's side is not new: it was seen
  await browser.viewport(393, 852);
  await expect.poll(() => drawn(element, "[data-pair-tabs]")).toBe(true);
  expect(tabOf(element, "doer").fresh).toBe(false);
});

test("narrow, a doer's news seen when the window was wide a while is not new after", async () => {
  await browser.viewport(393, 852);
  const { element, pairNow, close } = await openPair("idle");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='lead']"), { timeout: 10_000 })
    .toContain("Lead line 40.");
  pairNow({ pair: "running" }, { pair: { status: "idle", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => tabOf(element, "doer").fresh).toBe(true);

  // wide a while (both chats in sight), with nothing new to draw; narrow again: seen
  await browser.viewport(1440, 900);
  await expect.poll(() => drawn(element, "[data-pair-tabs]")).toBe(false);
  await browser.viewport(393, 852);
  await expect.poll(() => drawn(element, "[data-pair-tabs]")).toBe(true);
  await expect.poll(() => tabOf(element, "doer").fresh).toBe(false);
});

test("with the brief open beside them, two chats that do not fit are one at a time, with the toggle", async () => {
  // 1000 px: the brief lies beside the chat area, which has 31rem left: too narrow for two
  await browser.viewport(1000, 800);
  const { element, close } = await openPair("running");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='lead']"), { timeout: 10_000 })
    .toContain("Lead line 40.");
  expect(count(element, "[data-brief-pane]:not([data-folded])")).toBe(1);
  expect(drawn(element, "[data-pair-tabs]")).toBe(true);
  expect([seen(side(element, "lead")), seen(side(element, "doer"))]).toEqual([true, false]);
});

test("narrow, the doer's news while the brief covers the chats stays new", async () => {
  // 860 px: the brief lies under the chat area, two chats side by side over it
  await browser.viewport(860, 800);
  const { element, tab: scope, pairNow, close } = await openPair("idle");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='doer']"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  expect(drawn(element, "[data-pair-tabs]")).toBe(false);
  // the brief over the chats; the doer says something
  await scope.run(setChat, { input: false });
  await expect
    .poll(() => getComputedStyle(one(element, "[data-chat-pane]")).translate)
    .not.toBe("none");
  pairNow({ pair: "running" }, { pair: { status: "idle", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => text(element, "[data-pair-head='doer']")).toBe("Doer·at rest");
  // on a phone, back on the chats: the doer's side is new
  await browser.viewport(393, 852);
  await scope.run(setChat, { input: true });
  await expect.poll(() => drawn(element, "[data-pair-tabs]")).toBe(true);
  expect(tabOf(element, "doer").fresh).toBe(true);
});

test("the brief slid away, both chats in sight again: the doer's news is seen", async () => {
  await browser.viewport(860, 800);
  const { element, tab: scope, pairNow, close } = await openPair("idle");
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='doer']"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  await scope.run(setChat, { input: false });
  pairNow({ pair: "running" }, { pair: { status: "idle", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => text(element, "[data-pair-head='doer']")).toBe("Doer·at rest");
  // the chats back (the pane still slides as it draws): both in sight, so seen
  await scope.run(setChat, { input: true });
  await browser.viewport(393, 852);
  await expect.poll(() => drawn(element, "[data-pair-tabs]")).toBe(true);
  expect(tabOf(element, "doer").fresh).toBe(false);
});

test("a doer that comes leaves the lead's chat as it was: the same chat, scrolled where it was", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    leads: { pair: "running" },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-chat-pane]"), { timeout: 10_000 })
    .toContain("Lead line 40.");
  expect(count(element, "[data-pair]")).toBe(0);
  const scroller = one(element, "[data-chat-pane] [data-scroller]");
  scroller.scrollTop = -600;
  await expect.poll(() => scroller.scrollTop).toBeLessThan(-500);
  const kept = scroller.scrollTop;

  // a doer comes: two chats, the lead's the same one, where it was
  pairNow({ pair: "running" }, { pair: { status: "running", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => text(element, "[data-pair-side='doer']")).toContain("Doer line 40.");
  expect(one(side(element, "lead"), "[data-scroller]")).toBe(scroller);
  expect(scroller.isConnected).toBe(true);
  expect(Math.abs(scroller.scrollTop - kept)).toBeLessThan(2);
});

test("a newer doer that takes over gets a chat of its own", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    leads: { pair: "running" },
    doers: { pair: "running" },
    timelines: {
      "lead-pair": chatOf("Lead"),
      "doer-pair": chatOf("Doer"),
      "doer2-pair": chatOf("New doer"),
    },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-pair-side='doer']"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  const old = one(side(element, "doer"), "[data-scroller]");
  old.scrollTop = -600;
  await expect.poll(() => old.scrollTop).toBeLessThan(-500);

  // the daemon lists a newer doer of the mission: its own chat, at its newest line
  pairNow(
    { pair: "running" },
    {
      pair: {
        status: "running",
        at: "2026-12-11T13:00:00Z",
        id: "doer2-pair",
        since: "2026-12-11T12:30:00Z",
      },
    },
  );
  await expect.poll(() => text(element, "[data-pair-side='doer']")).toContain("New doer line 40.");
  const now = one(side(element, "doer"), "[data-scroller]");
  expect(now).not.toBe(old);
  expect(Math.abs(now.scrollTop)).toBeLessThan(2);
});

test("a solo mission opens on its lead's chat alone, with no toggle", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await openMission("/m/mission/solo", {
    missions: [mission("solo", legs)],
    leads: { solo: "running" },
    timelines: { "lead-solo": chatOf("Lead") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect
    .poll(() => text(element, "[data-chat-pane]"), { timeout: 10_000 })
    .toContain("Lead line 40.");
  expect(count(element, "[data-pair]")).toBe(0);
  expect(count(element, "[data-pair-tabs]")).toBe(0);
  expect(count(element, "[data-chat-pane] [data-ask-bar]")).toBe(1);
});
