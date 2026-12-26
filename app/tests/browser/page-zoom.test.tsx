import html from "@repo/app/cmds/index.html?raw";
import { pageZoom } from "@repo/app/cmds/page-zoom";
import { createScope } from "@tinkered/core";
import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import "@/style.css";
import { openAccounts } from "./accounts-place";
import { click, leg, memoryStore, mission, openMission } from "./mission-screen";

// On a phone the page never zooms, on any screen (the human, 12-26: "pinching will not accidently overzoomed the page
// (happened when we click to see image and the pinch can be leaked …)"). Two real fingers, sent by the browser's own
// protocol; the zoom is read on the browser's page, which holds this test's page in a frame of the same size. Safari
// cannot run here: only that its pinch events are refused is tested.

type Point = readonly [x: number, y: number];

const top = window.top ?? window;
const scale = () => top.visualViewport?.scale ?? 0;

const until = (ms: number) => new Promise((done) => setTimeout(done, ms));

const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: readonly Point[]) =>
  cdp().send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });

/** Two fingers from their places to others, in steps, then up. */
const fingers = async (from: readonly [Point, Point], to: readonly [Point, Point]) => {
  const at = (part: number) =>
    from.map(([x, y], one): Point => {
      const [x1, y1] = to[one] ?? [x, y];
      return [Math.round(x + (x1 - x) * part), Math.round(y + (y1 - y) * part)];
    });
  await touch("touchStart", at(0));
  for (let step = 1; step <= 8; step++) await touch("touchMove", at(step / 8));
  await touch("touchEnd", []);
  await until(100);
};

/** A pinch out about a height of the screen: 60 px to 240 px apart. */
const pinch = (y: number) =>
  fingers(
    [
      [165, y],
      [225, y],
    ],
    [
      [75, y],
      [315, y],
    ],
  );

/** A phone's screen and touch; the browser's page is back at its own size after the test. */
const phone = async () => {
  await page.viewport(390, 844);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  onTestFinished(async () => {
    await cdp().send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
  });
  expect(scale()).toBe(1);
};

/** A pinch at each part of the screen, its bars too: which of them zoomed the page. */
const zooms = async (heights: readonly number[] = [20, 70, 200, 420, 640, 780, 825]) => {
  const found: string[] = [];
  for (const y of heights) {
    await pinch(y);
    if (Math.abs(scale() - 1) < 0.001) continue;

    found.push(y + ": " + scale().toFixed(2));
    await cdp().send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await until(50);
  }
  return found;
};

/** A picture of 600 by 400, drawn here. */
const picture = () => {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width: 600, height: 400 });
  const pen = canvas.getContext("2d");
  pen?.fillRect(0, 0, 600, 400);
  return canvas.toDataURL("image/png");
};

const openChat = async () => {
  const src = picture();

  const one = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("build", "now")])],
    leads: { pair: "idle" },
    calls: { invokePluginRpc: () => ({ ok: true, dataUrl: src }) },
    timelines: {
      "lead-pair": [
        {
          seqStart: 1,
          timestamp: "2026-12-21T10:00:00Z",
          item: { type: "assistant_message", text: "See ![Shot](file:///tmp/shot.png)" },
        },
      ],
    },
    store: { ...memoryStore(), getItem: () => null },
    places: true,
    fill: true,
  });
  onTestFinished(one.close);

  const trigger = () =>
    one.element.querySelector<HTMLElement>('[data-slot="dialog-trigger"][aria-label="Open Shot"]');
  await expect.poll(trigger, { timeout: 10_000 }).not.toBeNull();

  return { ...one, trigger };
};

const viewer = () => document.querySelector<HTMLElement>("[data-picture]");
const shown = () => viewer()?.querySelector<HTMLElement>("[data-stage] > img") ?? null;

const sizeOf = (one: HTMLElement | null) =>
  one ? new DOMMatrix(getComputedStyle(one).transform).a : 0;

/** The viewer's move in and out takes seconds, so a pinch lands in the middle of it. */
const slowly = () => {
  const style = document.createElement("style");
  style.textContent = '[data-slot^="dialog-"] { animation-duration: 4s !important; }';
  document.head.append(style);
  return () => style.remove();
};

test("a pinch never zooms the page: on Chats, on a mission's chat, and with its picture still in the chat", async () => {
  await phone();
  const chats = await openMission("/chats", {
    missions: [mission("pair", [leg("build", "now")])],
    leads: { pair: "idle" },
    store: memoryStore(),
    places: true,
    fill: true,
  });
  try {
    await expect.poll(() => chats.element.textContent).toContain("Chats");
    expect(await zooms()).toEqual([]);
  } finally {
    await chats.close();
  }

  const { trigger } = await openChat();
  expect(await zooms()).toEqual([]);

  // two fingers on the picture itself, not open yet
  const box = trigger()?.getBoundingClientRect();
  expect(await zooms([Math.round((box?.top ?? 0) + 60)])).toEqual([]);
  expect(viewer()).toBeNull();
});

test("a pinch never zooms the page on Accounts", async () => {
  await phone();
  const one = await openAccounts();
  try {
    await expect.poll(() => one.main().textContent).toContain("work@example.com");
    expect(await zooms()).toEqual([]);
  } finally {
    await one.close();
  }
});

test("the viewer keeps its pinch, and the page none: as it opens, open, with a finger on its bar, as it closes, after", async () => {
  await phone();
  const { trigger } = await openChat();
  const fast = slowly();
  onTestFinished(fast);

  await click(trigger());
  await expect.poll(viewer).not.toBeNull();
  expect(viewer()?.getAnimations().length).toBeGreaterThan(0);
  expect(await zooms([30, 422])).toEqual([]);
  // the pinch on its stage was the picture's, also while it came in
  expect(sizeOf(shown())).toBeGreaterThan(1.5);

  fast();
  await until(400);
  expect(await zooms([30, 700])).toEqual([]);
  // one finger on the bar, over the stage, the other on the picture
  await fingers(
    [
      [195, 24],
      [195, 300],
    ],
    [
      [195, 10],
      [195, 600],
    ],
  );
  expect(scale()).toBe(1);

  const slow = slowly();
  onTestFinished(slow);
  await click(viewer()?.querySelector("[data-slot=dialog-close]"));
  await until(100);
  expect(viewer()).not.toBeNull();
  expect(await zooms([30, 422])).toEqual([]);
  slow();
  await expect.poll(viewer).toBeNull();
  expect(await zooms()).toEqual([]);
});

test("a pinch that starts in a frame of a card does not zoom the page", async () => {
  await phone();
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = "<!doctype html><p>A drawn page</p>";
  frame.style.cssText = "position:fixed;inset:200px 0 auto;width:100%;height:400px";
  const read = new Promise((done) => frame.addEventListener("load", done));
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  await read;
  await until(200);

  expect(await zooms([400])).toEqual([]);
});

/** The page held as the app holds its own (cmds/browser.tsx), until the test ends. */
const hold = async (one: Window) => {
  const app = await createScope({ capsules: [pageZoom({ page: one })] }).ready;
  onTestFinished(async () => {
    await app.close();
  });
};

/** The app's own viewport line, and one with no limit. */
const own =
  new DOMParser()
    .parseFromString(html, "text/html")
    .querySelector('meta[name="viewport"]')
    ?.getAttribute("content") ?? "";

const open = "width=device-width, initial-scale=1";

const line = () => {
  const one = top.document.querySelector('meta[name="viewport"]');
  if (!one) throw new Error("no viewport line");
  return one;
};

/** The browser's page with another viewport line, on a phone, whose browser reads it. */
const withLine = async (content: string) => {
  const was = line().getAttribute("content") ?? "";

  // the line first: the browser reads it as it lays the page out for the phone
  line().setAttribute("content", content);
  await cdp().send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  onTestFinished(async () => {
    line().setAttribute("content", was);
    await cdp().send("Emulation.clearDeviceMetricsOverride");
  });
  // the root's own rule off: here the line stands alone
  document.documentElement.style.touchAction = "auto";
  onTestFinished(() => void document.documentElement.style.removeProperty("touch-action"));
  await until(200);
};

test("the viewport line alone holds the page on a phone that reads it", async () => {
  await phone();
  // the keyboard still makes the page shorter
  expect(own).toContain("interactive-widget=resizes-content");

  await withLine(own);
  expect(await zooms([400])).toEqual([]);
});

test("a page zoomed all the same comes back at the next tap, and when it shows again", async () => {
  await phone();
  await withLine(own);
  await hold(top);

  // as a phone whose setting forces zoom: the browser does not keep to the page's line
  const zoomed = async () => {
    line().setAttribute("content", open);
    top.document.body.style.paddingTop = "1px";
    await until(100);

    await pinch(400);
    top.document.body.style.removeProperty("padding-top");
    expect(scale()).toBeGreaterThan(1.5);
  };
  const lifted = (left: number) => {
    const touches = Array.from(
      { length: left },
      (_, identifier) => new Touch({ identifier, target: top.document.body }),
    );
    top.dispatchEvent(new TouchEvent("touchend", { touches }));
  };

  // a finger that lifts while another stays is no tap
  await zoomed();
  lifted(1);
  await until(500);
  expect(scale()).toBeGreaterThan(1.5);
  lifted(0);
  await expect.poll(scale).toBe(1);

  await zoomed();
  top.document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(scale).toBe(1);

  await zoomed();
  top.dispatchEvent(new Event("pageshow"));
  await expect.poll(scale).toBe(1);
  await expect.poll(() => line().getAttribute("content")).toBe(own);
  expect(await zooms([400])).toEqual([]);
});

test("Safari's own pinch is refused on a phone; a desktop's zoom is not touched", async () => {
  await phone();
  const refused = (name: string) => {
    const event = new Event(name, { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  };

  await hold(window);
  expect(refused("gesturestart")).toBe(true);
  expect(refused("gesturechange")).toBe(true);

  // ctrl and the wheel, and a trackpad's pinch
  const wheel = new WheelEvent("wheel", { ctrlKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(false);
  await cdp().send("Input.synthesizePinchGesture", {
    x: 195,
    y: 400,
    scaleFactor: 2,
    gestureSourceType: "mouse",
  });
  expect(scale()).toBeGreaterThan(1.5);
});
