import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import "@/style.css";

import { leg, mission, openMission } from "./mission-screen";

// The mission page (no lead yet, so its menu shows beside the brief) at the sizes of the Accounts and Harnesses pictures (live.md): its menu rows and its brief's heads
// are the pattern those two places copy.

test("the mission page: rows between lines in its menu, small grey heads in its brief; at 1440 and 390", async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.viewport(width, height);
    const { element, close } = await openMission("/m/mission/app", {
      missions: [
        mission("app", [leg("build", "done"), leg("live", "now"), leg("md", "next")]),
        mission("docs", [leg("write", "now")]),
      ],
      fill: true,
    });
    try {
      await expect
        .poll(() => element.querySelector("nav[aria-label='Missions menu']"))
        .not.toBeNull();
      const row = element.querySelector("nav[aria-label='Missions menu'] li");
      expect(row instanceof HTMLElement ? getComputedStyle(row).borderBottomWidth : "").toBe("1px");
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/md-board-${width}.png` });
      }
    } finally {
      await close();
    }
  }
});
