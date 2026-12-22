import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { leg, memoryStore, mission, openMission } from "./mission-screen";

// A browser with no CSS Highlight API (Safari before 17.2): find made `new Highlight()` as a chat opened, and the whole
// mission page said "Something went wrong" (the lead saw it on the live build, 12-22). Without the API, find still
// opens, counts and goes from match to match; only the colour is missing.

const said = "Said at some length to fill the chat, and then some more of it. ";

const chat = Array.from({ length: 12 }, (_, at) => ({
  seqStart: at + 1,
  timestamp: `2026-12-21T10:${String(at).padStart(2, "0")}:00Z`,
  item: {
    type: "assistant_message",
    text: `Lead line ${at + 1}. ${at === 2 || at === 9 ? "The needle is here. " : ""}${said}`,
  },
}));

/** Takes Highlight and CSS.highlights away until the test ends, as a browser that has neither. */
const noHighlight = () => {
  const highlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
  const highlights = Object.getOwnPropertyDescriptor(CSS, "highlights");
  Reflect.deleteProperty(globalThis, "Highlight");
  Reflect.deleteProperty(CSS, "highlights");
  onTestFinished(() => {
    if (highlight) Object.defineProperty(globalThis, "Highlight", highlight);
    if (highlights) Object.defineProperty(CSS, "highlights", highlights);
  });
};

test("with no Highlight API, a mission page and its chat open, and find opens, counts and moves; no colour", async () => {
  noHighlight();
  expect("Highlight" in globalThis).toBe(false);
  expect("highlights" in CSS).toBe(false);
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("build", "now", "Build the text.")])],
    leads: { pair: "idle" },
    timelines: { "lead-pair": chat },
    store: memoryStore(),
    fill: true,
    calls: {
      searchAgentTimeline: ([asked]) =>
        JSON.parse(JSON.stringify(asked)).query === "needle"
          ? {
              locations: [
                { seq: 3, role: "assistant" },
                { seq: 10, role: "assistant" },
              ],
              nextCursor: null,
            }
          : { locations: [], nextCursor: null },
    },
  });
  onTestFinished(close);

  const leadChat = () => element.querySelector<HTMLElement>('[data-chat-agent="lead-pair"]');
  await expect
    .poll(() => leadChat()?.textContent ?? "", { timeout: 10_000 })
    .toContain("Lead line 12.");
  expect(element.textContent).not.toContain("Something went wrong");

  // ⌘F (Ctrl+F elsewhere) opens the chat's find bar
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  const query = () => element.querySelector<HTMLInputElement>("[data-chat-pane] [data-find] input");
  await expect.poll(query, { timeout: 10_000 }).not.toBeNull();
  await userEvent.fill(query() ?? document.body, "needle");
  await userEvent.keyboard("{Enter}");
  const count = () => element.querySelector("[data-chat-pane] [data-count]")?.textContent;
  await expect.poll(count, { timeout: 10_000 }).toBe("2/2");

  const older = element.querySelector<HTMLButtonElement>(
    '[data-chat-pane] button[aria-label="Older match"]',
  );
  older?.click();
  await expect.poll(count).toBe("1/2");
  // the match's line comes into view, as with the colour
  const line = () => leadChat()?.querySelector<HTMLElement>('[data-at="3"]');
  await expect
    .poll(() => {
      const box = line()?.getBoundingClientRect();
      return box !== undefined && box.bottom > 0 && box.top < window.innerHeight;
    })
    .toBe(true);
  expect(element.textContent).not.toContain("Something went wrong");
});
