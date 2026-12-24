import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page as browser, userEvent } from "vite-plus/test/browser";
// the Playwright provider's types: they give cdp()'s session its send()
import type {} from "vite-plus/test/browser-playwright";

import { click, leg, memoryStore, mission, openMission } from "./mission-screen";

// create/tool-max: a closed doer on the linked host and two running assignments here.
const slug = "tool-max";
const old = { slug, id: "eb9d32da", status: "closed", created: "2026-12-22T14:00:00Z" };
const gym = { slug, id: "7a45a362", status: "running", created: "2026-12-23T14:03:51Z" };

const tools = {
  slug,
  id: "0dedfe51",
  status: "running",
  created: "2026-12-23T14:04:12Z",
  waits: true,
};

/** A doer's card on the strip in sight: over the shown doer's box, else over the lead's. */
const card = (element: HTMLElement, slot: number) =>
  (element.querySelector("[data-doer-main]") ?? element).querySelector<HTMLElement>(
    `[data-work-row=doer]:has([data-doer-slot="${slot}"])`,
  );

const chat = (element: HTMLElement) =>
  element.querySelector("[data-doer-full] [data-chat-agent]")?.getAttribute("data-chat-agent");

async function open() {
  const messages: unknown[][] = [];
  const screen = await openMission("/m/mission/tool-max", {
    missions: [
      {
        ...mission(slug, [leg("gym", "now"), leg("tooling", "now")]),
        open: [
          { leg: "gym", stream: "gym.1", by: "paseo-7a45a36", at: gym.created },
          { leg: "tooling", stream: "tooling.1", by: "paseo-0dedfe5", at: tools.created },
        ],
      },
    ],
    leads: { [slug]: "idle" },
    assigned: [tools, gym],
    calls: {
      sendAgentMessage: (args) => {
        messages.push(args.slice(0, 2));
        return undefined;
      },
    },
    farAssigned: [old],
    store: memoryStore(),
    fill: true,
    timelines: Object.fromEntries(
      [
        [old.id, "Prior assignment"],
        [gym.id, "Gym review"],
        [tools.id, "Design review"],
        ["lead-tool-max", "Release review"],
      ].map(([id, text]) => [
        id,
        [
          {
            seqStart: 1,
            timestamp: tools.created,
            item: { type: "assistant_message", text, messageId: id },
          },
        ],
      ]),
    ),
  });
  onTestFinished(screen.close);
  await expect
    .poll(() => card(screen.element, 3)?.textContent, { timeout: 10000 })
    .toContain("Design review");
  return { ...screen, messages };
}

test("each numbered card shows its own chat in the lead's place, its card current, and keeps it through a resize", async () => {
  await browser.viewport(1440, 900);
  const { element, follows } = await open();
  expect(card(element, 1)).toHaveAccessibleName(/^Doer 1 · at rest/);
  expect(card(element, 2)).toHaveAccessibleName(/^Doer 2 · gym · at work/);
  expect(card(element, 3)).toHaveAccessibleName(/^Doer 3 Waits on you · tooling/);
  expect(card(element, 3)?.querySelector("[data-waits]")).not.toBeNull();
  for (const [slot, one] of [
    [1, old],
    [3, tools],
    [2, gym],
  ] as const) {
    // from the strip over the shown doer's box after the first: one doer to the next, no way back between
    await click(card(element, slot));
    await expect.poll(() => chat(element)).toBe(one.id);

    expect(element.querySelector("[data-doer-main] header")?.textContent).toContain("Doer " + slot);
    expect(element.querySelectorAll("[data-doer-main] [data-work-row=doer]")).toHaveLength(3);
    expect(card(element, slot)?.getAttribute("aria-current")).toBe("true");
    expect(element.querySelectorAll("[data-doer-main] [aria-current]")).toHaveLength(1);
    // The pane mounts before the feed starts on the next frame. Wait before switching it away.
    await expect.poll(() => follows).toContain(one.id + (one === old ? " srv-far" : " home"));
  }

  await browser.viewport(390, 844);
  await expect
    .poll(() =>
      element.querySelector("[data-doer-full] [data-chat-agent]")?.getAttribute("data-chat-agent"),
    )
    .toBe(gym.id);
  await browser.viewport(1440, 900);
  await expect.poll(() => element.querySelector("[data-doer-main]")).not.toBeNull();
  expect(chat(element)).toBe(gym.id);
  await click(element.querySelector('[data-doer-main] [data-work-row="lead"]'));
  await expect.poll(() => chat(element)).toBeUndefined();
});

test("phone opens each card, sends to the chosen agent and returns to Lead", async () => {
  await browser.viewport(390, 844);
  const { element, messages, routed } = await open();
  for (const [index, one] of [old, gym, tools].entries()) {
    const button = card(element, index + 1);
    if (!button) throw new Error("missing doer");
    const badge = button.querySelector("[data-doer-slot]");
    if (!badge) throw new Error("missing badge");
    expect(getComputedStyle(badge).borderTopWidth).toBe("1px");
    expect(badge.getBoundingClientRect().height).toBeLessThanOrEqual(12);

    await userEvent.click(button);
    await expect.poll(() => chat(element)).toBe(one.id);
    expect(element.querySelector("[data-doer-full] header")?.textContent).toContain(
      "Doer " + (index + 1),
    );
    const field = element.querySelector<HTMLTextAreaElement>(
      "[data-doer-full] [data-composer] textarea",
    );
    if (!field) throw new Error("missing composer");

    field.focus();
    await userEvent.type(field, "Hello");
    await click(field.form?.querySelector('button[aria-label="Send"]'));
    await expect.poll(() => messages[index]).toEqual([one.id, "Hello"]);
    expect(routed.filter((call) => call.startsWith("sendAgentMessage "))[index]).toBe(
      one === old ? "sendAgentMessage srv-far" : "sendAgentMessage home",
    );

    await click(element.querySelector("[data-back-lead]"));
    await expect.poll(() => chat(element)).toBeUndefined();
  }
});

test("a card stays on its id as slots move, then closes on removal", async () => {
  await browser.viewport(1440, 900);
  const { element, assignedNow } = await open();
  await click(card(element, 2));
  await expect.poll(() => chat(element)).toBe(gym.id);
  const other = { ...gym, id: "another", created: "2026-12-23T12:00:00Z" };
  assignedNow([other, tools, { ...gym, status: "idle" }]);
  await expect.poll(() => card(element, 3)?.textContent).toContain("gym · at rest");
  expect(chat(element)).toBe(gym.id);

  assignedNow([other, tools]);
  await expect.poll(() => chat(element)).toBeUndefined();
  expect(card(element, 3)?.textContent).toContain("tooling");
  await click(card(element, 3));
  await expect.poll(() => chat(element)).toBe(tools.id);
  await click(element.querySelector('[data-doer-main] [data-work-row="lead"]'));
  await expect.poll(() => chat(element)).toBeUndefined();
});

/** A slot's digits as drawn (a Range's rect of its text) against its square: the gaps on each side, its size. */
const fit = (box: HTMLElement) => {
  const range = document.createRange();
  range.selectNodeContents(box);
  const text = range.getBoundingClientRect();
  const square = box.getBoundingClientRect();
  return {
    slot: box.textContent,
    height: square.height,
    width: square.width,
    top: text.top - square.top,
    bottom: square.bottom - text.bottom,
    left: text.left - square.left,
    right: square.right - text.right,
  };
};

// the live app (the human, 12-24): the slot's digit sat on its square's lower border, cut by it. It is centred at 1x,
// 2x and 3x, light and dark, for one digit and two; the card keeps its height
test("a slot's digits sit in the middle of its square, one or two, at 1x, 2x and 3x, light and dark", async () => {
  await browser.viewport(1440, 900);
  const many = Array.from({ length: 10 }, (_, at) => ({
    slug,
    id: `d${at}`,
    status: "idle",
    created: `2026-12-23T1${at}:00:00Z`,
  }));
  const { element, close } = await openMission("/m/mission/tool-max", {
    missions: [mission(slug, [leg("gym", "now")])],
    leads: { [slug]: "idle" },
    assigned: many,
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);
  await expect
    .poll(() => element.querySelectorAll("[data-doer-slot]").length, { timeout: 10_000 })
    .toBe(10);
  const metrics = { width: 1440, height: 900, mobile: false };
  onTestFinished(async () => {
    document.documentElement.classList.remove("dark");
    await cdp().send("Emulation.setDeviceMetricsOverride", { ...metrics, deviceScaleFactor: 1 });
  });

  for (const scale of [1, 2, 3]) {
    await cdp().send("Emulation.setDeviceMetricsOverride", {
      ...metrics,
      deviceScaleFactor: scale,
    });

    for (const dark of [false, true]) {
      document.documentElement.classList.toggle("dark", dark);

      const all = [...element.querySelectorAll<HTMLElement>("[data-doer-slot]")].map(fit);
      expect(all.map((one) => one.slot)).toContain("10");
      for (const one of all) {
        // in its square, and in its middle (half a pixel at most off)
        expect(
          Math.min(one.top, one.bottom, one.left, one.right),
          JSON.stringify(one),
        ).toBeGreaterThanOrEqual(0);
        expect(Math.abs(one.top - one.bottom), JSON.stringify(one)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(one.left - one.right), JSON.stringify(one)).toBeLessThanOrEqual(0.5);
        expect(one.height).toBe(10);
      }
      // one digit: a square; the card keeps its height
      expect(all.find((one) => one.slot === "1")?.width).toBe(10);
      const card = element.querySelector<HTMLElement>("[data-work-row=doer]");
      expect(card?.getBoundingClientRect().height).toBe(28);
    }
  }
});
