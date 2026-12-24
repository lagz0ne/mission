import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { chatPage } from "./chat-page";
import { click, leg, memoryStore, mission, openMission } from "./mission-screen";

// A pair mission on the one mission screen (pair-phone, the human, 12-22; it takes pair.4's side by side and Lead | Doer
// toggle away): the lead's chat keeps its place as a doer comes, and a doer opened from its row has its own chat. The
// rows themselves: agents-rows.test.tsx.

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

/** One node, or a test that fails here. */
const one = (element: HTMLElement, selector: string) => {
  const node = element.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`no ${selector}`);
  return node;
};

/** What a node's text says, "" when it is not there. */
const text = (element: HTMLElement, selector: string) =>
  element.querySelector(selector)?.textContent ?? "";

/** How many there are. */
const count = (element: HTMLElement, selector: string) => element.querySelectorAll(selector).length;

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
  expect(count(element, "[data-work-row='doer']")).toBe(0);
  const scroller = one(element, "[data-chat-pane] [data-scroller]");
  await chatPage(scroller);
  scroller.scrollTop = -600;
  await expect.poll(() => scroller.scrollTop).toBeLessThan(-500);
  const kept = scroller.scrollTop;

  // a doer comes: its row over the lead's box, the lead's chat the same one, where it was
  pairNow({ pair: "running" }, { pair: { status: "running", at: "2026-12-11T13:00:00Z" } });
  await expect.poll(() => count(element, "[data-work-row='doer']")).toBe(1);
  expect(one(element, "[data-chat-pane] [data-scroller]")).toBe(scroller);
  expect(scroller.isConnected).toBe(true);
  expect(Math.abs(scroller.scrollTop - kept)).toBeLessThan(2);
});

test("removing the open doer closes the dock until the replacement is selected", async () => {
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

  await expect.poll(() => count(element, "[data-work-row='doer']"), { timeout: 10_000 }).toBe(1);
  await click(one(element, "[data-work-row='doer']"));
  await expect
    .poll(() => text(element, "[data-doer-dock]"), { timeout: 10_000 })
    .toContain("Doer line 40.");
  const old = one(element, "[data-doer-dock] [data-scroller]");
  await chatPage(old);
  old.scrollTop = -600;
  await expect.poll(() => old.scrollTop).toBeLessThan(-500);

  // A replacement must never inherit the open chat or its send target.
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
  await expect.poll(() => count(element, "[data-doer-dock]")).toBe(0);
  await expect.poll(() => text(element, "[data-work-row='doer']")).toContain("New doer line 40.");
  await click(one(element, "[data-work-row='doer']"));
  await expect.poll(() => text(element, "[data-doer-dock]")).toContain("New doer line 40.");
  expect(one(element, "[data-doer-dock] [data-chat-agent]").getAttribute("data-chat-agent")).toBe(
    "doer2-pair",
  );
  const now = one(element, "[data-doer-dock] [data-scroller]");
  await chatPage(now);
  expect(now).not.toBe(old);
  expect(Math.abs(now.scrollTop)).toBeLessThan(2);
});

test("a solo mission opens on its lead's chat alone, with no doer row", async () => {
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
  expect(count(element, "[data-work-row='doer']")).toBe(0);
  expect(count(element, "[data-doer-full], [data-doer-dock]")).toBe(0);
  expect(count(element, "[data-chat-pane] [data-ask-bar]")).toBe(1);
});
