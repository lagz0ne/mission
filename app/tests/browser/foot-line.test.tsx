import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { click, leg, mission, openMission } from "./mission-screen";

// b-foot-line (sweep run 19, a phone at 414x896): over the composer of a mission's chat, "ask-proof waits on you ·
// Answer" and "› 4 sub-agents done" were drawn on top of each other. The working line floats from the composer over
// what lies just above it, the room at the chat's foot; the ask bar sits there too. Both are drawn, one over the
// other, and neither hides the other.

const done = (id: string, minute: number) => ({
  id,
  parentAgentId: "lead-app",
  parentSubagentId: null,
  provider: "claude",
  title: `Done ${id}`,
  description: "A cross-review",
  status: "completed",
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: `2026-12-14T10:${minute}:00Z`,
  toolCallId: `toolu_${id}`,
  cwd: "/wt/review",
  subtitle: null,
});

/** The box `one` draws in, as the page shows it. */
const box = (one: Element) => one.getBoundingClientRect();

test("an ask and finished sub-agents over the composer: each its own line, neither over the other", async () => {
  await browser.viewport(414, 896);
  const { element, close } = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("plan", "done"), leg("ask-proof", "ask", "Proof?")])],
    leads: { app: "idle" },
    subagents: [done("d1", 11), done("d2", 12), done("d3", 13), done("d4", 14)],
  });
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-work-line] [data-subagents] summary"), {
      timeout: 10_000,
    })
    .not.toBeNull();
  const ask = element.querySelector("[data-chat-pane] [data-ask='ask-proof'] summary");
  const work = element.querySelector("[data-chat-pane] [data-work-line]");
  const facet = element.querySelector("[data-chat-pane] [data-work-line] [data-subagents]");
  if (!(ask instanceof HTMLElement) || !(work instanceof HTMLElement)) throw new Error("no lines");
  if (!(facet instanceof HTMLDetailsElement)) throw new Error("no sub-agents facet");
  expect(ask.textContent).toBe("ask-proof waits on you · Answer");
  const summary = facet.querySelector("summary");
  expect(summary?.textContent).toBe("4 sub-agents done");

  // as the sweep did: the sub-agents open, then shut with a press outside
  await click(summary);
  expect(facet.open).toBe(true);
  await act(async () =>
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  expect(facet.open).toBe(false);

  // both in sight, one line each: the working line lies wholly under the ask's line, over the composer
  expect(ask.checkVisibility()).toBe(true);
  expect(work.checkVisibility()).toBe(true);
  const [above, under] = [box(ask), box(work)];
  expect(under.top).toBeGreaterThanOrEqual(above.bottom);
  const composer = element.querySelector("[data-chat-pane] [data-composer]");
  if (!composer) throw new Error("no composer");
  expect(box(composer).top).toBeGreaterThanOrEqual(under.bottom - 8);
  // nothing lies over the ask: a tap at its words lands on it
  const hit = document.elementFromPoint(above.left + 40, above.top + above.height / 2);
  expect(hit && ask.contains(hit)).toBe(true);

  await close();
});
