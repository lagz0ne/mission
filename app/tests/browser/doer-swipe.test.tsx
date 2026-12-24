import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page as browser, userEvent } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { click, leg, memoryStore, mission, openMission } from "./mission-screen";

// A phone, the doer full screen over the lead's chat (the human, 12-24: "Swiping from the doer should go back to
// mission lead instead of showing the sidebar"): a swipe right moves only the doer's screen, the lead's chat under it,
// and past the line it goes, as ‹ Lead does; the next swipe right opens the missions menu. Left, it goes to the brief.

const said = "Said at some length to fill the chat, and then some more of it. ";

const chatOf = (who: string) =>
  Array.from({ length: 12 }, (_, at) => ({
    seqStart: at + 1,
    timestamp: `2026-12-21T10:${String(at).padStart(2, "0")}:00Z`,
    item: { type: "assistant_message", text: `${who} line ${at + 1}. ${said}` },
  }));

const open = async () => {
  await browser.viewport(390, 844);
  const opened = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("plan", "done"), leg("build", "now")])],
    leads: { pair: "idle" },
    doers: { pair: { status: "running" } },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(opened.close);

  const { element } = opened;
  const row = () => element.querySelector<HTMLElement>('[data-work-row="doer"]');
  await expect.poll(row, { timeout: 10_000 }).not.toBeNull();

  await click(row());
  await expect
    .poll(() => doer(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  return opened;
};

const doer = (element: HTMLElement) => element.querySelector<HTMLElement>("[data-doer-full]");

const strip = (element: HTMLElement) => {
  const found = element.querySelector<HTMLElement>("[data-swipe]");
  if (!found) throw new Error("no strip");
  return found;
};

/** Where to put a finger in the doer's chat (its text, not a field). */
const doerText = (element: HTMLElement) => {
  const found = doer(element)?.querySelector<HTMLElement>("[data-scroller]");
  if (!found) throw new Error("no doer chat");
  return found;
};

const finger = (target: Element, x: number, y: number) =>
  new Touch({ identifier: 1, target, clientX: x, clientY: y });

type Point = [x: number, y: number];

/** A finger down at from and on to to in four steps 40 ms apart, still down. */
const press = async (target: Element, [x0, y0]: Point, [x1, y1]: Point) => {
  target.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, touches: [finger(target, x0, y0)] }),
  );
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await new Promise((done) => setTimeout(done, 40));
    const at = finger(target, x0 + (x1 - x0) * step, y0 + (y1 - y0) * step);
    target.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at] }));
  }
};

const lift = (target: Element, end = "touchend") =>
  target.dispatchEvent(new TouchEvent(end, { bubbles: true, touches: [] }));

const drag = async (target: Element, from: Point, to: Point, end = "touchend") => {
  await press(target, from, to);
  lift(target, end);
};

const visible = (node: Element | null) =>
  node !== null && getComputedStyle(node).visibility === "visible";

test("a swipe right on the doer moves only its screen, the lead's chat under it, and goes back to the lead", async () => {
  const { element } = await open();
  const lead = element.querySelector<HTMLElement>("[data-lead-chat]");
  const menu = element.querySelector("nav[data-under]");

  // halfway: the doer's screen follows the finger, the screen around it stays, the menu does not show
  await press(doerText(element), [40, 400], [235, 404]);
  expect(doer(element)?.style.transform).toBe("translate3d(195px, 0px, 0px)");
  expect(strip(element).style.transform).toBe("");
  expect(strip(element).hasAttribute("data-moved")).toBe(false);
  expect(visible(menu)).toBe(false);
  expect(visible(lead)).toBe(true);
  // the lead's chat is drawn where the doer's screen has left: its text is there under the finger
  const box = doer(element)?.getBoundingClientRect();
  expect(box?.left).toBeCloseTo(195, 0);
  expect(lead?.getBoundingClientRect().left).toBe(0);
  expect(lead?.textContent).toContain("Lead line 12.");

  lift(doerText(element));
  await expect.poll(() => doer(element)).toBeNull();
  expect(strip(element).hasAttribute("data-menu")).toBe(false);
  expect(strip(element).style.transform).toBe("");
  expect(visible(menu)).toBe(false);
  expect(lead?.inert).toBe(false);
  expect(element.querySelector("[data-chat-pane]")?.hasAttribute("data-aside")).toBe(false);
});

test("short, the doer's screen springs back and stays; the next swipe right, from the lead's chat, opens the menu", async () => {
  const { element } = await open();

  await drag(doerText(element), [40, 400], [90, 402]);
  expect(doer(element)?.style.transform).toBe("");
  await new Promise((done) => setTimeout(done, 400));
  expect(doer(element)).not.toBeNull();
  expect(doer(element)?.hasAttribute("data-sliding")).toBe(false);
  expect(strip(element).hasAttribute("data-menu")).toBe(false);

  await drag(doerText(element), [40, 400], [300, 402]);
  await expect.poll(() => doer(element)).toBeNull();
  expect(strip(element).hasAttribute("data-menu")).toBe(false);

  const leadText = element.querySelector<HTMLElement>("[data-lead-chat] [data-scroller]");
  if (!leadText) throw new Error("no lead chat");
  await drag(leadText, [40, 400], [300, 402]);
  await expect.poll(() => strip(element).hasAttribute("data-menu")).toBe(true);
});

test("a swipe left on the doer goes to the brief; back from the brief, the doer is still there", async () => {
  const { element } = await open();
  const pane = () => element.querySelector<HTMLElement>("[data-chat-pane]");

  await drag(doerText(element), [340, 400], [60, 402]);
  await expect.poll(() => pane()?.hasAttribute("data-aside")).toBe(true);
  expect(doer(element)?.style.transform).toBe("");
  expect(doer(element)).not.toBeNull();

  const brief = element.querySelector<HTMLElement>("[data-brief]");
  if (!brief) throw new Error("no brief");
  await drag(brief, [100, 400], [340, 402]);
  await expect.poll(() => pane()?.hasAttribute("data-aside")).toBe(false);
  expect(doer(element)?.textContent).toContain("Doer line 12.");
  expect(strip(element).hasAttribute("data-menu")).toBe(false);
});

test("with the menu open over a shown doer, a swipe left or a tap at the edge brings the chat back, the doer still shown", async () => {
  const { element, router } = await open();
  const menuOpen = () => strip(element).hasAttribute("data-menu");

  router.history.push("/m/mission/pair#missions");
  await expect.poll(menuOpen).toBe(true);
  // a finger on the doer at the edge goes left: the menu's, not the doer's
  await drag(doerText(element), [370, 400], [80, 402]);
  await expect.poll(menuOpen).toBe(false);
  expect(doer(element)?.style.transform).toBe("");
  expect(doer(element)?.textContent).toContain("Doer line 12.");

  router.history.push("/m/mission/pair#missions");
  await expect.poll(menuOpen).toBe(true);
  // to the right on the open menu's edge: it stays open, the doer stays where it is
  await drag(doerText(element), [345, 400], [385, 402]);
  expect(menuOpen()).toBe(true);
  expect(doer(element)?.style.transform).toBe("");
  await click(doerText(element));
  await expect.poll(menuOpen).toBe(false);
  expect(doer(element)?.textContent).toContain("Doer line 12.");
});

test("a cancelled touch, a second finger and a scroll leave the doer's screen in place", async () => {
  const { element } = await open();
  const target = doerText(element);

  // the OS takes the gesture halfway
  await drag(target, [40, 400], [235, 404], "touchcancel");
  expect(doer(element)?.style.transform).toBe("");
  expect(doer(element)?.hasAttribute("data-sliding")).toBe(false);
  expect(strip(element).style.transform).toBe("");

  // a second finger comes halfway
  await press(target, [40, 400], [235, 404]);
  target.dispatchEvent(
    new TouchEvent("touchstart", {
      bubbles: true,
      touches: [
        finger(target, 235, 404),
        new Touch({ identifier: 2, target, clientX: 100, clientY: 500 }),
      ],
    }),
  );
  expect(doer(element)?.style.transform).toBe("");
  lift(target);
  expect(doer(element)).not.toBeNull();

  // up and down is the scroll's
  await drag(target, [100, 600], [130, 200]);
  expect(doer(element)?.style.transform).toBe("");
  expect(strip(element).style.transform).toBe("");
  expect(doer(element)).not.toBeNull();
  expect(strip(element).hasAttribute("data-menu")).toBe(false);
});

test("a committed swipe lets go of the doer's box, and the focus ends where ‹ Lead leaves it", async () => {
  const { element } = await open();
  const box = () => doer(element)?.querySelector<HTMLTextAreaElement>("[data-composer] textarea");

  box()?.focus();
  await userEvent.keyboard("doer draft");
  expect(document.activeElement).toBe(box());
  await drag(doerText(element), [40, 400], [300, 402]);
  await expect.poll(() => doer(element)).toBeNull();
  expect(document.activeElement).toBe(document.body);

  // ‹ Lead, for the same place
  const row = () => element.querySelector<HTMLElement>('[data-work-row="doer"]');
  await click(row());
  await expect.poll(() => doer(element)).not.toBeNull();
  await click(doer(element)?.querySelector<HTMLElement>("[data-back-lead]"));
  await expect.poll(() => doer(element)).toBeNull();
  expect(document.activeElement).toBe(document.body);
});

test("reduced motion: the doer's screen holds still under the finger and goes at once", async () => {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  onTestFinished(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  });
  const { element } = await open();

  await press(doerText(element), [40, 400], [235, 404]);
  expect(getComputedStyle(doer(element) ?? document.body).transform).toBe("none");
  expect(doer(element)?.getBoundingClientRect().left).toBe(0);
  lift(doerText(element));
  // no slide to wait for: back in the next frames
  await expect.poll(() => doer(element), { timeout: 100, interval: 10 }).toBeNull();
  expect(strip(element).hasAttribute("data-menu")).toBe(false);
});

test("a touch target that disappears mid-swipe leaves both chats in place", async () => {
  const { element, pairNow } = await open();
  const work = doer(element)?.querySelector("[data-working]");
  if (!work) throw new Error("no working line");

  await press(work, [45, 720], [235, 720]);
  expect(doer(element)?.hasAttribute("data-sliding")).toBe(true);
  pairNow({ pair: "idle" }, { pair: { status: "idle", at: "2026-12-24T00:00:00Z" } });
  await expect.poll(() => work.isConnected).toBe(false);
  lift(work);
  expect(doer(element)?.style.transform).toBe("");
  expect(doer(element)?.hasAttribute("data-sliding")).toBe(false);

  const text = doerText(element);
  await press(text, [310, 400], [135, 400]);
  expect(strip(element).hasAttribute("data-sliding")).toBe(true);
  pairNow({ pair: "idle" }, {});
  await expect.poll(() => doer(element)).toBeNull();
  lift(text);
  expect(strip(element).hasAttribute("data-sliding")).toBe(false);
  expect(element.querySelector<HTMLElement>("[data-chat-pane]")?.style.transform).toBe("");
  expect(element.querySelector<HTMLElement>("[data-lead-chat]")?.inert).toBe(false);
});

test("dragging the doer back past the starting point cancels the swipe", async () => {
  const { element } = await open();
  const text = doerText(element);
  await press(text, [50, 400], [240, 400]);
  text.dispatchEvent(
    new TouchEvent("touchmove", { bubbles: true, touches: [finger(text, 15, 400)] }),
  );
  lift(text);

  await expect.poll(() => doer(element)?.hasAttribute("data-sliding")).toBe(false);
  expect(doer(element)?.style.transform).toBe("");
  expect(strip(element).hasAttribute("data-menu")).toBe(false);
});
