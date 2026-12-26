import { expect, test, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { chatPage } from "./chat-page";
import { leg, mission, openMission } from "./mission-screen";

const question = (text: string) => ({ type: "user_message", text });
const answer = (text: string) => ({ type: "assistant_message", text });

const open = (rows: [string, object][]) =>
  openMission("/m/mission/design", {
    missions: [mission("design", [leg("preview", "now")])],
    leads: { design: "idle" },
    fill: true,
    timelines: {
      "lead-design": rows.map(([timestamp, item], at) => ({ seqStart: at + 1, timestamp, item })),
    },
  });

function checkActions(reply: HTMLButtonElement) {
  const actions = reply.parentElement;
  expect(actions?.firstElementChild).toBe(reply);
  expect(actions?.querySelector("button:not([data-chat-time])")?.getAttribute("aria-label")).toBe(
    "Copy reply",
  );
  expect(actions?.querySelector("[aria-label='Fork from here']")).toBeTruthy();
}

async function reveal(time: HTMLButtonElement, width: number) {
  if (width !== 390) return userEvent.click(time);

  const box = time.getBoundingClientRect();
  const device = cdp();
  await device.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.left + box.width / 2, y: box.top + box.height / 2 }],
  });
  await device.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function shots(width: number) {
  if (!import.meta.env.VITE_SHOT) return;

  for (const theme of ["light", "dark"]) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    await document.fonts.ready;
    await page.screenshot({ path: `../../.shots/chat-times/${width}-${theme}.png` });
  }
}

for (const [zone, locale, width, clock, breaks] of [
  ["America/New_York", "en-US", 390, "11:58 PM", 2],
  ["Europe/Paris", "fr-FR", 1280, "05:58", 1],
] as const) {
  test(`message times follow ${zone} and ${locale}, including after a fresh read`, async () => {
    await page.viewport(width, 844);
    const device = cdp();
    await device.send("Emulation.setTimezoneOverride", { timezoneId: zone });
    try {
      await device.send("Emulation.setLocaleOverride", { locale });
      const rows: [string, object][] = [
        ["2025-01-02T04:58:00Z", question("Can we preview the new layout on a phone?")],
        [
          "2025-01-02T04:59:00Z",
          { ...answer("I’ll check the narrow layout first."), messageId: "answer" },
        ],
        ["2025-01-02T05:00:00Z", { type: "reasoning", text: "Reading the layout" }],
        [
          "2025-01-02T05:02:00Z",
          question("(from the lead of design) The preview is ready to check on both screens."),
        ],
        [
          "2025-01-02T05:05:00Z",
          answer(
            "The preview fits at **390 px**. All the actions are visible without scrolling sideways.",
          ),
        ],
      ];
      for (const reload of [false, true]) {
        const { element, close } = await open(rows);
        try {
          const times = () => [...element.querySelectorAll<HTMLButtonElement>("[data-chat-time]")];
          await expect.poll(() => times().length).toBe(4);
          const [sent, reply, peer] = times();
          if (!sent || !reply || !peer) throw new Error("missing message time");

          expect(sent.textContent?.replace(/\s/g, " ")).toBe(clock);
          expect(sent.closest("[data-you]")).toBeTruthy();
          expect(sent.closest("[data-said]")).toBeNull();
          expect(reply.checkVisibility({ checkOpacity: true })).toBe(true);

          checkActions(reply);

          expect(element.querySelectorAll("[data-chat-day]")).toHaveLength(breaks);
          expect(element.querySelector("[data-steps] [data-chat-time]")).toBeNull();
          expect(peer.closest("summary")).toBeTruthy();
          expect(peer.getBoundingClientRect().right).toBeLessThanOrEqual(width);
          expect(peer.scrollWidth).toBeLessThanOrEqual(peer.clientWidth);
          expect(document.documentElement.scrollWidth).toBe(width);

          if (!reload) await shots(width);

          await reveal(peer, width);

          const full = new Date("2025-01-02T05:02:00Z").toLocaleString([], {
            dateStyle: "full",
            timeStyle: "long",
          });
          await expect
            .poll(() => document.querySelector("[data-full-time]:popover-open")?.textContent)
            .toBe(full);
          expect(peer.closest("details")?.open).toBe(false);
          await userEvent.keyboard("{Escape}");
        } finally {
          document.documentElement.classList.remove("dark");
          await close();
        }
      }
    } finally {
      await device.send("Emulation.setLocaleOverride", {});
      await device.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    }
  });
}

test("invalid times are skipped between local calendar days", async () => {
  const day = (offset: number) => {
    const when = new Date();
    when.setHours(12, 0, 0, 0);
    when.setDate(when.getDate() + offset);
    return when.toISOString();
  };
  const { element, close } = await open([
    [day(-3), question("Start")],
    ["2025-02-30T00:00:00Z", question("Impossible")],
    ["bad", answer("No timestamp")],
    [day(-1), question("Again")],
    ["", answer("Missing")],
    [day(0), question("Today")],
    [day(0), answer("Done")],
  ]);
  try {
    await expect.poll(() => element.textContent).toContain("Done");
    expect([...element.querySelectorAll("[data-chat-day]")].map((one) => one.textContent)).toEqual([
      new Date(day(-3)).toLocaleDateString([], { dateStyle: "medium" }),
      "Yesterday",
      "Today",
    ]);
    expect(element.querySelectorAll("[data-chat-time]")).toHaveLength(4);
    expect(element.textContent).not.toContain("Invalid Date");
  } finally {
    await close();
  }
});

test("today alone needs no day label", async () => {
  const { element, close } = await open([[new Date().toISOString(), answer("Ready")]]);
  try {
    await expect.poll(() => element.querySelector("[data-chat-time]")).not.toBeNull();
    expect(element.querySelector("[data-chat-day]")).toBeNull();
  } finally {
    await close();
  }
});

test("an open chat rolls over at local midnight and catches up after sleep", async () => {
  const device = cdp();
  await device.send("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 2, 8));
  const timers = vi.spyOn(window, "setTimeout");

  try {
    const last = new Date(2026, 2, 7, 23).toISOString();
    const now = new Date().toISOString();
    const { element, close } = await open([
      [last, question("Before midnight")],
      [now, answer("After midnight")],
    ]);
    try {
      const days = () =>
        [...element.querySelectorAll("[data-chat-day]")].map((one) => one.textContent);
      await expect.poll(days).toEqual(["Yesterday", "Today"]);

      // Spring forward. Exactly one wakeup for both messages, at the next local midnight.
      const midnight = timers.mock.calls.filter(([, delay]) => delay === 23 * 3600_000);
      expect(midnight).toHaveLength(1);
      const tick = midnight[0]?.[0];
      if (typeof tick !== "function") throw Error("no midnight callback");
      vi.setSystemTime(new Date(2026, 2, 9));
      tick();
      const medium = (time: string) =>
        new Date(time).toLocaleDateString([], { dateStyle: "medium" });
      await expect.poll(days).toEqual([medium(last), "Yesterday"]);

      // The laptop wakes on a 25-hour day, before its old timer ran.
      vi.setSystemTime(new Date(2026, 10, 1));
      document.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(days).toEqual([medium(last), medium(now)]);
      expect(timers.mock.calls.filter(([, delay]) => delay === 25 * 3600_000)).toHaveLength(1);
    } finally {
      await close();
    }
  } finally {
    timers.mockRestore();
    vi.useRealTimers();
    await device.send("Emulation.setTimezoneOverride", { timezoneId: "" });
  }
});

test("a zone change on the same day updates the clock and day lines without moving the reader", async () => {
  const device = cdp();
  await device.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-01-02T12:00:00Z"));

  try {
    const sent = "2025-01-01T23:58:00Z";
    const rows: [string, object][] = Array.from({ length: 32 }, (_, i) => [
      i < 28 ? sent : "2025-01-02T00:02:00Z",
      answer("Message " + i),
    ]);
    const { element, close } = await open(rows);
    try {
      await chatPage(element);
      const days = () =>
        [...element.querySelectorAll("[data-chat-day]")].map((one) => one.textContent);
      expect(days()).toEqual(["Yesterday", "Today"]);
      const scroller = element.querySelector<HTMLElement>("[data-scroller]")!;
      const line = element.querySelector<HTMLElement>('[data-at="18"]')!;
      line.scrollIntoView({ block: "center" });
      await chatPage(element);
      expect(scroller.scrollTop).toBeLessThan(0);
      const before = line.getBoundingClientRect().top;

      await device.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Paris" });
      document.dispatchEvent(new Event("visibilitychange"));
      const time = () => line.querySelector("[data-chat-time]")?.textContent;
      await expect.poll(time).toBe(new Date(sent).toLocaleTimeString([], { timeStyle: "short" }));
      await expect.poll(days).toEqual([]);
      await chatPage(element);
      expect(Math.abs(line.getBoundingClientRect().top - before)).toBeLessThan(2);
    } finally {
      await close();
    }
  } finally {
    vi.useRealTimers();
    await device.send("Emulation.setTimezoneOverride", { timezoneId: "" });
  }
});
