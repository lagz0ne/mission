import { expect, test } from "vite-plus/test";

import { leg, mission, openMission } from "./mission-screen";

test("a far lead's image and picture link use the host of its chat", async () => {
  const path = `/srv/paseo/paseo-attachments/${"a".repeat(64)}.png`;
  const text = `![Preview](file://${path}) [Download](file://${path})`;
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    timelines: {
      "far-design": [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: { type: "assistant_message", text },
        },
      ],
    },
  });
  try {
    const src = `/api/attachment?path=${encodeURIComponent(path)}&host=srv-far`;
    await expect
      .poll(() => document.querySelector('img[alt="Preview"]')?.getAttribute("src"))
      .toBe(src);
    expect(
      document.querySelector('[data-chat-pane] a[href^="/api/attachment"]')?.getAttribute("href"),
    ).toBe(src);
  } finally {
    await screen.close();
  }
});
