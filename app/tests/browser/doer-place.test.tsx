import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";

import { click, leg, memoryStore, mission, openMission } from "./mission-screen";

// doer-in-place (the human, 12-24: "exxperience of openning doer on the web should be simliar to the mobile. It'll
// replace the current chat, and havve a way to go back"; "the way to go back is using the panel where all of workings
// and doer showing on"). Wide, a doer opens in the lead's chat place, the brief beside it; the agents at work stay over
// its box, the lead first, the way back; the shown doer's card is current. Esc goes back too when nothing else takes
// it. Back keeps the lead's scroll and draft, and the doer's draft. A phone keeps "‹ Lead" and no lead on the strip.

const said = "Said at some length to fill the chat, and then some more of it. ";

const chatOf = (who: string) =>
  Array.from({ length: 12 }, (_, at) => ({
    seqStart: at + 1,
    timestamp: `2026-12-21T10:${String(at).padStart(2, "0")}:00Z`,
    item: { type: "assistant_message", text: `${who} line ${at + 1}. ${said}` },
  }));

/** Two doers here (slots 1, 2) and one on the linked host (slot 3 is the newest here; the far one is the oldest). */
const first = { slug: "pair", id: "doer-one", status: "idle", created: "2026-12-23T10:00:00Z" };
const second = { slug: "pair", id: "doer-two", status: "running", created: "2026-12-23T11:00:00Z" };
const far = { slug: "pair", id: "doer-far", status: "closed", created: "2026-12-22T10:00:00Z" };

const open = (
  more: {
    legs?: ReturnType<typeof leg>[];
    calls?: Record<string, (args: readonly unknown[]) => unknown>;
  } = {},
) =>
  openMission("/m/mission/pair", {
    missions: [mission("pair", more.legs ?? [leg("plan", "done"), leg("build", "now")])],
    leads: { pair: "idle" },
    assigned: [first, second],
    farAssigned: [far],
    timelines: {
      "lead-pair": chatOf("Lead"),
      [first.id]: chatOf("One"),
      [second.id]: chatOf("Two"),
      [far.id]: chatOf("Far"),
    },
    store: memoryStore(),
    fill: true,
    ...(more.calls ? { calls: more.calls } : {}),
  });

const main = (element: HTMLElement) => element.querySelector<HTMLElement>("[data-doer-main]");

const shownAgent = (element: HTMLElement) =>
  element.querySelector("[data-doer-full] [data-chat-agent]")?.getAttribute("data-chat-agent");

/** A doer's card on the strip in sight: over the shown doer's box, else over the lead's. */
const card = (element: HTMLElement, slot: number) =>
  (main(element) ?? element).querySelector<HTMLElement>(
    `[data-work-row=doer]:has([data-doer-slot="${slot}"])`,
  );

const toLead = (element: HTMLElement) =>
  main(element)?.querySelector<HTMLElement>('[data-work-row="lead"]') ?? null;

const leadBox = (element: HTMLElement) =>
  element.querySelector<HTMLTextAreaElement>("[data-lead-chat] [data-composer] textarea");

const doerBox = (element: HTMLElement) =>
  main(element)?.querySelector<HTMLTextAreaElement>("[data-composer] textarea") ?? null;

const leadScroller = (element: HTMLElement) =>
  element.querySelector<HTMLElement>("[data-lead-chat] [data-scroller]");

const esc = () => userEvent.keyboard("{Escape}");

const ready = async (element: HTMLElement) => {
  await expect
    .poll(() => card(element, 3)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Two line 12.");
};

/** Where a node lies on the page; a missing one lies nowhere. */
const box = (node: Element | null | undefined) => node?.getBoundingClientRect() ?? new DOMRect();

/** The strip over the shown doer's box: what each entry is, says and marks. */
const strip = (element: HTMLElement) =>
  [...(main(element)?.querySelectorAll<HTMLElement>("[data-work-line] [data-work-row]") ?? [])].map(
    (one) => [one.tagName, one.dataset.workRow, one.getAttribute("aria-current")],
  );

test("1400: a doer's card shows its chat in the lead's place, the brief beside it, no history entry", async () => {
  await browser.viewport(1400, 900);
  const { element, router, close } = await open();
  onTestFinished(close);
  await ready(element);
  const path = router.state.location.href;

  await click(card(element, 2));
  await expect.poll(() => shownAgent(element), { timeout: 10_000 }).toBe(first.id);

  // in the lead's place: the chat pane's whole width; the brief open beside it, at its right
  const pane = box(element.querySelector("[data-chat-pane]"));
  expect(box(main(element)).left).toBe(pane.left);
  expect(box(main(element)).width).toBe(pane.width);
  expect(box(element.querySelector("[data-brief-pane]")).left).toBeGreaterThanOrEqual(pane.right);
  expect(element.querySelector("[data-brief-pane] [data-chat-agent]")).toBeNull();
  // as on a phone, no history entry: Back leaves the mission
  expect(router.state.location.href).toBe(path);
});

test("1400: the doer's head says who and how; the strip leads with the lead and marks the shown doer", async () => {
  await browser.viewport(1400, 900);
  const { element, close } = await open();
  onTestFinished(close);
  await ready(element);
  await click(card(element, 2));
  await expect.poll(() => shownAgent(element), { timeout: 10_000 }).toBe(first.id);

  expect(main(element)?.querySelector("header")?.textContent).toBe("Doer 2 · at rest");
  expect(main(element)?.querySelector("[data-back-lead]")).toBeNull();
  expect(toLead(element)?.textContent).toBe("Lead");
  expect(strip(element)).toEqual([
    ["BUTTON", "lead", null],
    ["BUTTON", "doer", null],
    ["BUTTON", "doer", "true"],
    ["BUTTON", "doer", null],
  ]);
  await expect.poll(() => document.activeElement).toBe(doerBox(element));

  // a tap on the current card does nothing
  const current = card(element, 2);
  if (!current) throw new Error("Missing current card");
  await userEvent.click(current);
  expect(shownAgent(element)).toBe(first.id);
  expect(document.activeElement).toBe(doerBox(element));
  await userEvent.keyboard("hello");
  expect(doerBox(element)?.value).toBe("hello");
});

/** Whether Lead lies on top at its place on the strip, over the cards scrolled under it. */
const leadOnTop = (element: HTMLElement) => {
  const lead = toLead(element);
  const at = box(lead);
  return document.elementFromPoint(at.left + 4, at.top + at.height / 2)?.closest("button") === lead;
};

/** What a tap 2 px past Lead's right edge lands on: a button, or none (the gap). */
const besideLead = (element: HTMLElement) => {
  const edge = box(toLead(element));
  return (
    document.elementFromPoint(edge.right + 2, edge.top + edge.height / 2)?.closest("button") ?? null
  );
};

test("1000: the shown doer's card comes into sight on a strip too narrow for every card", async () => {
  await browser.viewport(1000, 900);
  const { element, close } = await open({
    legs: [leg("plan", "done"), leg("build", "now"), leg("logo", "ask", "Which logo?")],
  });
  onTestFinished(close);
  await ready(element);

  await click(card(element, 3));
  await expect.poll(() => shownAgent(element), { timeout: 10_000 }).toBe(second.id);
  const strip = main(element)?.querySelector("[data-at-work]")?.parentElement;
  expect((strip?.scrollWidth ?? 0) > (strip?.clientWidth ?? 0)).toBe(true);
  await expect.poll(() => box(card(element, 3)).right).toBeLessThanOrEqual(box(strip).right + 1);
  expect(box(card(element, 3)).left).toBeGreaterThanOrEqual(box(strip).left - 1);
  // the way back stays in sight at the strip's left edge, over the cards scrolled under it
  expect(strip?.scrollLeft).toBeGreaterThan(0);
  expect(box(toLead(element)).left).toBeGreaterThanOrEqual(box(strip).left);
  expect(box(toLead(element)).left).toBeLessThan(box(strip).left + 30);
  expect(leadOnTop(element)).toBe(true);
  // Keep the same gap beside Lead even when another card has scrolled underneath.
  expect(besideLead(element)).toBeNull();
});

test("1400: the strip stays where it is over the lead's box and the doer's: nothing jumps", async () => {
  await browser.viewport(1400, 900);
  const { element, close } = await open();
  onTestFinished(close);
  await ready(element);

  const strip = (within: Element | null | undefined) =>
    within?.querySelector<HTMLElement>("[data-at-work]")?.getBoundingClientRect();
  const before = strip(element.querySelector("[data-lead-chat]"));
  await click(card(element, 2));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  const after = strip(main(element));
  expect(after?.top).toBe(before?.top);
  expect(after?.height).toBe(before?.height);
});

test("1400: Lead goes back with the lead's scroll and draft kept; the doer's draft stays; the keys go to the lead's box", async () => {
  await browser.viewport(1400, 420);
  const { element, close } = await open();
  onTestFinished(close);
  await ready(element);

  await expect
    .poll(
      () => (leadScroller(element)?.scrollHeight ?? 0) > (leadScroller(element)?.clientHeight ?? 0),
    )
    .toBe(true);
  leadScroller(element)?.scrollTo({ top: -200 });
  await expect.poll(() => Math.round(leadScroller(element)?.scrollTop ?? 0)).toBe(-200);
  leadBox(element)?.focus();
  await userEvent.keyboard("half to the lead");

  await click(card(element, 2));
  await expect.poll(() => document.activeElement, { timeout: 10_000 }).toBe(doerBox(element));
  await userEvent.keyboard("half to one");
  await click(toLead(element));
  await expect.poll(() => main(element)).toBeNull();
  await expect.poll(() => document.activeElement).toBe(leadBox(element));
  expect(leadBox(element)?.value).toBe("half to the lead");
  expect(Math.round(leadScroller(element)?.scrollTop ?? 0)).toBe(-200);

  await click(card(element, 2));
  await expect.poll(() => doerBox(element)?.value, { timeout: 10_000 }).toBe("half to one");
});

test("1400: from one doer to another on the strip, each draft its own; Esc goes back from any", async () => {
  await browser.viewport(1400, 900);
  const { element, follows, close } = await open();
  onTestFinished(close);
  await ready(element);

  await click(card(element, 2));
  await expect.poll(() => document.activeElement, { timeout: 10_000 }).toBe(doerBox(element));
  await userEvent.keyboard("to one");
  // to the next doer, and the far one, with no way back between
  await click(card(element, 3));
  await expect.poll(() => shownAgent(element)).toBe(second.id);
  expect(main(element)?.querySelector("header")?.textContent).toBe("Doer 3 · at work");
  expect(card(element, 3)?.getAttribute("aria-current")).toBe("true");
  await expect.poll(() => document.activeElement).toBe(doerBox(element));
  expect(doerBox(element)?.value).toBe("");
  await click(card(element, 1));
  await expect.poll(() => shownAgent(element)).toBe(far.id);
  await expect.poll(() => follows).toContain(`${far.id} srv-far`);
  await click(card(element, 2));
  await expect.poll(() => doerBox(element)?.value).toBe("to one");

  await esc();
  await expect.poll(() => main(element)).toBeNull();
  await expect.poll(() => document.activeElement).toBe(leadBox(element));
  expect(element.querySelector('[data-work-row="lead"]')).toBeNull();
});

test("1400: a waiting send stays with the far doer when the lead takes the box back", async () => {
  await browser.viewport(1400, 900);
  const held = Promise.withResolvers<void>();
  const sent: unknown[][] = [];
  const { element, close, routed, sends } = await open({
    calls: {
      sendAgentMessage: ([agent, text]) => {
        sent.push([agent, text]);
        return held.promise;
      },
    },
  });
  onTestFinished(close);
  await ready(element);
  await click(card(element, 1));
  await expect.poll(() => document.activeElement).toBe(doerBox(element));
  await userEvent.keyboard("first{Enter}second{Enter}");
  await expect.poll(() => main(element)?.querySelectorAll("[data-outgoing]").length).toBe(2);
  await expect.poll(() => sent).toEqual([[far.id, "first"]]);

  await click(toLead(element));
  await expect.poll(() => document.activeElement).toBe(leadBox(element));
  expect(element.querySelector("[data-outgoing]")).toBeNull();
  await userEvent.keyboard("for the lead{Enter}");
  await expect.poll(() => sends).toEqual(["lead-pair home: for the lead"]);
  held.resolve();
  await expect.poll(() => sent).toEqual([[far.id, "first"], [far.id, "second"]]);
  expect(routed.filter((one) => one.startsWith("sendAgentMessage "))).toEqual([
    "sendAgentMessage srv-far",
    "sendAgentMessage srv-far",
  ]);
});

const listed = {
  agentId: first.id,
  commands: [{ name: "compact", description: "Compact the context", argumentHint: "" }],
  error: null,
  requestId: "r1",
};

/** The first doer shown wide, its box with the keys. */
const openFirst = async () => {
  await browser.viewport(1400, 900);
  const screen = await open({ calls: { listCommands: () => listed } });
  onTestFinished(screen.close);
  await ready(screen.element);

  await click(card(screen.element, 2));
  await expect
    .poll(() => document.activeElement, { timeout: 10_000 })
    .toBe(doerBox(screen.element));
  return screen.element;
};

test("1400: Esc over the / list shuts the list; the doer stays", async () => {
  const element = await openFirst();
  const hint = () => main(element)?.querySelector("[data-hint]");

  await userEvent.keyboard("/");
  await expect.poll(hint).not.toBeNull();
  await esc();
  await expect.poll(hint).toBeNull();
  expect(main(element)).not.toBeNull();
});

test("1400: Esc over a failed @ search keeps Enter in the doer's chat", async () => {
  await browser.viewport(1400, 900);
  const { element, close, sends } = await open({
    calls: { getDirectorySuggestions: () => ({ entries: [], error: "Unavailable" }) },
  });
  onTestFinished(close);
  await ready(element);
  leadBox(element)?.focus();
  await userEvent.keyboard("unfinished");
  await click(card(element, 2));
  await expect.poll(() => document.activeElement).toBe(doerBox(element));
  await userEvent.keyboard("@src");
  const list = () => main(element)?.querySelector("[role=listbox]");
  await expect.poll(() => list()?.textContent).toContain("Unavailable");

  await esc();
  await expect.poll(list).toBeNull();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => sends).toEqual(["doer-one home: @src"]);
  expect(leadBox(element)?.value).toBe("unfinished");
});

test("1400: Esc in the settings picker shuts the picker only", async () => {
  const element = await openFirst();
  const picker = main(element)?.querySelector<HTMLDetailsElement>("details[data-controls]");
  const summary = picker?.querySelector("summary");

  await click(summary);
  expect(picker?.open).toBe(true);
  summary?.focus();
  await esc();
  expect(picker?.open).toBe(false);
  expect(main(element)).not.toBeNull();
});

test("1400: Esc with find open in the doer's chat stays there", async () => {
  const element = await openFirst();
  const find = () => main(element)?.querySelector("[data-find]");

  await userEvent.keyboard("{Control>}f{/Control}");
  await expect.poll(find).not.toBeNull();
  await esc();
  expect(main(element)).not.toBeNull();
  await click(main(element)?.querySelector<HTMLElement>("[aria-label='Close find']"));
  await expect.poll(find).toBeNull();
});

test("1400: find open in the lead's chat under the doer's does not take Esc from it", async () => {
  await browser.viewport(1400, 900);
  const { element, close } = await open();
  onTestFinished(close);
  await ready(element);
  leadBox(element)?.focus();
  await userEvent.keyboard("{Control>}f{/Control}");
  await expect.poll(() => element.querySelector("[data-lead-chat] [data-find]")).not.toBeNull();

  await click(card(element, 2));
  await expect.poll(() => document.activeElement, { timeout: 10_000 }).toBe(doerBox(element));
  await esc();
  await expect.poll(() => main(element)).toBeNull();
});

test("1400: Esc with a menu open is the menu's; with nothing open it goes back", async () => {
  const element = await openFirst();
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);

  await esc();
  expect(main(element)).not.toBeNull();
  menu.remove();
  doerBox(element)?.focus();
  await esc();
  await expect.poll(() => main(element)).toBeNull();
  await expect.poll(() => document.activeElement).toBe(leadBox(element));
});

test("1400: the strip is there with the doer idle and nothing at work, the only way back", async () => {
  await browser.viewport(1400, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("plan", "done"), leg("build", "now")])],
    leads: { pair: "idle" },
    doers: { pair: "idle" },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  const row = () => element.querySelector<HTMLElement>('[data-lead-chat] [data-work-row="doer"]');
  await expect.poll(row, { timeout: 10_000 }).not.toBeNull();
  await click(row());
  await expect.poll(() => toLead(element), { timeout: 10_000 }).not.toBeNull();
  expect(toLead(element)?.checkVisibility()).toBe(true);
  expect(main(element)?.querySelector("[data-working]")).toBeNull();
  await click(toLead(element));
  await expect.poll(() => main(element)).toBeNull();
});

test("1400: a doer that finishes while shown stays, at rest; one archived goes back to the lead", async () => {
  await browser.viewport(1400, 900);
  const { element, assignedNow, close } = await open();
  onTestFinished(close);
  await ready(element);

  await click(card(element, 3));
  await expect.poll(() => shownAgent(element), { timeout: 10_000 }).toBe(second.id);
  assignedNow([first, { ...second, status: "idle" }]);
  await expect
    .poll(() => main(element)?.querySelector("header")?.textContent)
    .toBe("Doer 3 · at rest");
  expect(toLead(element)).not.toBeNull();

  assignedNow([first]);
  await expect.poll(() => main(element)).toBeNull();
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(false);
});

test("390: the phone keeps its way: full screen, ‹ Lead, no lead on the strip, Esc does nothing", async () => {
  await browser.viewport(390, 844);
  const { element, router, close } = await open();
  onTestFinished(close);
  await ready(element);
  const path = router.state.location.href;

  await click(card(element, 2));
  const full = () => element.querySelector<HTMLElement>("[data-doer-full]");
  await expect.poll(() => shownAgent(element), { timeout: 10_000 }).toBe(first.id);
  expect(full()?.hasAttribute("data-doer-main")).toBe(false);
  expect(full()?.querySelector("[data-back-lead]")?.textContent).toContain("Lead");
  expect(full()?.querySelector("[data-at-work]")).toBeNull();
  expect(element.querySelector('[data-work-row="lead"]')).toBeNull();
  expect(router.state.location.href).toBe(path);
  await esc();
  expect(full()).not.toBeNull();

  await click(full()?.querySelector<HTMLElement>("[data-back-lead]"));
  await expect.poll(full).toBeNull();
});
