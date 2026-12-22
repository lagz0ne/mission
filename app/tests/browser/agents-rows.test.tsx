import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { click, leg, memoryStore, mission, openMission, type DoerGiven } from "./mission-screen";

// pair-phone (the human, 12-22 04:3x and 05:5x, via mediator-2): one mission screen for every mission. Over the lead's
// box, the agents at work, one row each: the lead when it is not at rest, then the doer, "Doer · leg · state · its leg's
// last word · age ›"; a solo mission at rest shows none. A doer row opens the doer: wide, in the brief, docked under its
// blockers; on a phone, full screen with "‹ Lead" back. A red dot when the doer waits on the human. No Lead | Doer
// toggle and no side-by-side chats are left.

const said = "Said at some length to fill the chat, and then some more of it. ";

const chatOf = (who: string) =>
  Array.from({ length: 12 }, (_, at) => ({
    seqStart: at + 1,
    timestamp: `2026-12-21T10:${String(at).padStart(2, "0")}:00Z`,
    item: { type: "assistant_message", text: `${who} line ${at + 1}. ${said}` },
  }));

const legs = [
  leg("plan", "done"),
  leg("build", "now", "Build the text. Check: bun test."),
  leg("logo", "ask", "Which logo?"),
];

const open = (lead: string, doer?: string | DoerGiven) =>
  openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    leads: { pair: lead },
    ...(doer ? { doers: { pair: doer } } : {}),
    timelines: { "lead-pair": chatOf("Lead"), ...(doer ? { "doer-pair": chatOf("Doer") } : {}) },
    store: memoryStore(),
    fill: true,
  });

const text = (element: HTMLElement, selector: string) =>
  element.querySelector(selector)?.textContent ?? "";

const count = (element: HTMLElement, selector: string) => element.querySelectorAll(selector).length;

const row = (element: HTMLElement, who: string) =>
  element.querySelector<HTMLElement>(`[data-work-row="${who}"]`);

const seen = (node: Element | null) =>
  node instanceof HTMLElement &&
  getComputedStyle(node).visibility === "visible" &&
  node.getBoundingClientRect().width > 0;

test("a solo mission shows no agents rows, at rest or at work: its working line says the lead's turn", async () => {
  await browser.viewport(1440, 900);
  const rest = await open("idle");
  onTestFinished(rest.close);
  await expect
    .poll(() => text(rest.element, "[data-chat-pane]"), { timeout: 10_000 })
    .toContain("Lead line 12.");
  expect(count(rest.element, "[data-work-row]")).toBe(0);
  await rest.close();

  const busy = await open("running");
  onTestFinished(busy.close);
  await expect.poll(() => count(busy.element, "[data-working]"), { timeout: 10_000 }).toBe(1);
  expect(count(busy.element, "[data-work-row]")).toBe(0);
});

test("a pair shows one doer row over the lead's box, with its leg, state, last word and age; no toggle, no second chat", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  // the lead at rest: no Lead row
  expect(count(element, '[data-work-row="lead"]')).toBe(0);
  const words = row(element, "doer")?.textContent ?? "";
  expect(words).toMatch(/^Doer · build · at work · Build the text\. Check: bun test\. · \d+[smhd]/);
  // over the lead's box, in its chat
  expect(count(element, "[data-chat-pane] [data-at-work] [data-work-row='doer']")).toBe(1);
  // one layout: no toggle, no side-by-side, the doer's chat not drawn until asked for
  expect(count(element, "[data-pair-tabs]")).toBe(0);
  expect(count(element, "[data-pair-side]")).toBe(0);
  expect(text(element, "[data-chat-pane]")).not.toContain("Doer line 12.");
});

test("wide, the doer row opens the brief with the doer docked: its chat and its own box", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("running", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  // the lead at work: its row first, over the doer's
  expect(text(element, '[data-work-row="lead"]')).toMatch(/^Lead · at work/);
  expect(
    [...element.querySelectorAll("[data-at-work] [data-work-row]")].map((one) =>
      one.getAttribute("data-work-row"),
    ),
  ).toEqual(["lead", "doer"]);
  await click(row(element, "doer"));
  await expect
    .poll(() => text(element, "[data-brief-pane] [data-doer-dock]"), { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(count(element, "[data-brief-pane] [data-doer-dock] [data-composer] textarea")).toBe(1);
  expect(element.querySelector("[data-brief-pane]")?.hasAttribute("data-folded")).toBe(false);
});

test("on a phone, the doer row shows the doer full screen; ‹ Lead goes back to the lead's chat", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  await click(row(element, "doer"));
  await expect
    .poll(() => text(element, "[data-doer-full]"), { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(seen(element.querySelector("[data-doer-full]"))).toBe(true);
  const back = element.querySelector<HTMLElement>("[data-doer-full] [data-back-lead]");
  expect(back?.textContent).toContain("Lead");
  await click(back);
  await expect.poll(() => seen(element.querySelector("[data-doer-full]"))).toBe(false);
  expect(text(element, "[data-chat-pane]")).toContain("Lead line 12.");
});

test("a doer that waits on the human has a red dot on its row", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running", leg: "build", waits: true });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  expect(count(element, '[data-work-row="doer"] [data-waits]')).toBe(1);
});

test("the doer open as the mission narrows goes full screen, the lead's chat under it out of reach; widened, docked again", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  await click(row(element, "doer"));
  await expect.poll(() => count(element, "[data-doer-dock]"), { timeout: 10_000 }).toBe(1);

  await browser.viewport(393, 852);
  await expect
    .poll(() => seen(element.querySelector("[data-doer-full]")), { timeout: 10_000 })
    .toBe(true);
  expect(count(element, "[data-doer-dock]")).toBe(0);
  // the lead's chat under it: drawn, but out of reach of the keys
  expect(element.querySelector("[data-chat-pane] [inert] [data-composer] textarea")).not.toBeNull();

  await browser.viewport(1440, 900);
  await expect.poll(() => count(element, "[data-doer-dock]"), { timeout: 10_000 }).toBe(1);
  expect(count(element, "[data-doer-full]")).toBe(0);
  expect(count(element, "[data-chat-pane] [inert]")).toBe(0);
});

test("with no ask, the doer row keeps the working line's room under it: the lead's working line hides no row", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("plan", "done"), leg("build", "now", "Build the text.")])],
    leads: { pair: "running" },
    doers: { pair: { status: "running", leg: "build" } },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect.poll(() => count(element, "[data-working]"), { timeout: 10_000 }).toBe(1);
  await expect.poll(() => row(element, "doer")).not.toBeNull();
  expect(count(element, "[data-ask-bar]")).toBe(0);
  const doer = row(element, "doer")?.getBoundingClientRect();
  const band = element.querySelector("[data-work-line]")?.getBoundingClientRect();
  expect(doer && band ? doer.bottom <= band.top + 1 : false).toBe(true);
});

test("a doer with no leg label shows the one leg moving now, not the ask the mission's focus names", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  expect(row(element, "doer")?.textContent).toMatch(/^Doer · build · at work · Build the text\./);
});
