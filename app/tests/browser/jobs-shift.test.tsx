import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { chatPage } from "./chat-page";
import { leg, mission, openMission } from "./mission-screen";

// b-jobs-shift (the live sweep's desktop chat-scroll step, since the Jobs group shipped): a reader scrolled up in a
// mission's chat saw its lines move 25 px. The lead's jobs come and go (a read each 5 s); with them the working line over
// the composer is drawn or not, and the ask bar under the asks kept room for that line only while it was drawn, so the
// bar grew and shrank, and the chat above it with it. Scrolled up, the line coming or going moves no line the reader sees.

const said = "Said at some length to fill the chat, and then some more of it. ";

/** The lead's chat: 60 replies, each a few lines long. */
const chat = Array.from({ length: 60 }, (_, at) => ({
  seqStart: at + 1,
  timestamp: `2026-12-16T10:${String(at).padStart(2, "0")}:00Z`,
  item: { type: "assistant_message", text: `Line ${at + 1}. ${said.repeat(3 + (at % 4))}` },
}));

/** One frame. */
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

test("scrolled up in a mission's chat with an ask, the lead's jobs coming and going move no line the reader sees", async () => {
  await browser.viewport(1440, 900);
  // the lead's jobs, as the daemon lists them now
  const listed: object[] = [
    {
      id: "j1",
      kind: "shell",
      description: "Dev server",
      startedAt: "2026-12-16T10:00:00Z",
    },
  ];
  const { element, leadsNow, close } = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("plan", "done"), leg("logo", "ask", "Which logo?")])],
    leads: { app: "idle" },
    timelines: { "lead-app": chat },
    calls: { listAgentBackgroundWork: () => JSON.parse(JSON.stringify(listed)) },
    fill: true,
  });
  onTestFinished(close);

  const line = () => element.querySelector("[data-chat-pane] [data-work-line]");
  await expect
    .poll(() => line()?.querySelector("[data-job]")?.textContent, { timeout: 10_000 })
    .toContain("Dev server");
  expect(element.querySelector("[data-chat-pane] [data-ask-bar]")).not.toBeNull();
  const scroller = element.querySelector<HTMLElement>("[data-chat-pane] [data-scroller]");
  if (!scroller) throw new Error("no chat");
  await expect.poll(() => scroller.textContent).toContain("Line 60.");
  await chatPage(scroller);

  // the reader scrolls up the chat, and reads
  scroller.scrollTop = -1200;
  for (let at = 0; at < 5; at++) await frame();
  expect(scroller.scrollTop).toBeLessThan(-1000);
  const seen = () => {
    const view = scroller.getBoundingClientRect();
    return new Map(
      [...scroller.querySelectorAll("[data-at]")].flatMap((one) => {
        const box = one.getBoundingClientRect();
        return box.bottom > view.top && box.top < view.bottom
          ? [[one.getAttribute("data-at") ?? "", Math.round(box.top)] as const]
          : [];
      }),
    );
  };
  const before = seen();
  expect(before.size).toBeGreaterThan(2);
  const moved = () =>
    [...before].flatMap(([at, top]) => {
      const now = seen().get(at);
      return now === undefined || now === top ? [] : [`${at}: ${top} to ${now}`];
    });

  // the job ends: the next read (5 s on) lists none, and the chip goes
  listed.length = 0;
  await expect
    .poll(() => line()?.querySelectorAll("[data-job], [data-working]").length, { timeout: 10_000 })
    .toBe(0);
  for (let at = 0; at < 5; at++) await frame();
  expect(moved()).toEqual([]);

  // the lead starts a turn: Working comes back
  leadsNow({ app: "running" });
  await expect
    .poll(() => line()?.querySelectorAll("[data-job], [data-working]").length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  for (let at = 0; at < 5; at++) await frame();
  expect(moved()).toEqual([]);
}, 40_000);
