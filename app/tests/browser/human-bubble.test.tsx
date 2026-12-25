import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { leg, mission, openMission } from "./mission-screen";

// The human's own message has the room of the column (the human, 12-25: "the message box for human is squeezed a little
// bit too much to the middle"): a long one is 94% of it, a small step on the left; its actions stand under it, so they
// take none of its width. That nothing moves as a message on its way becomes its line is in send-fast.test.tsx.

const lead = "lead-design";

const long =
  "Please look at the start page again: the list of missions should load first, then the numbers, and the page must not move while they come in. Tell me what you find before you change it.";

const open = () =>
  openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    leads: { design: "idle" },
    fill: true,
    timelines: {
      [lead]: [
        { type: "user_message", text: long, messageId: "u1" },
        { type: "assistant_message", text: "I look at it now.", messageId: "m1" },
        { type: "user_message", text: "Thanks", messageId: "u2" },
        { type: "assistant_message", text: "The list loads first now.", messageId: "m2" },
      ].map((item, at) => ({ seqStart: at + 1, timestamp: "2026-12-25T00:00:00Z", item })),
    },
  });

type Screen = Awaited<ReturnType<typeof open>>;

/** The message with these words: its box, its row, its copy button. */
function parts({ element }: Screen, text: string) {
  const said = [...element.querySelectorAll<HTMLElement>("[data-chat-column] [data-said]")].find(
    (one) => one.textContent === text,
  );
  const row = said?.closest<HTMLElement>("[data-you]");
  const copy = row?.querySelector<HTMLElement>("[aria-label='Copy message']");
  if (!said || !row || !copy) throw new Error("no message " + text);
  return { said, row, copy };
}

/** Where they are, on the screen. */
function boxes(screen: Screen, text: string) {
  const { said, row, copy } = parts(screen, text);
  return {
    said: said.getBoundingClientRect(),
    row: row.getBoundingClientRect(),
    copy: copy.getBoundingClientRect(),
  };
}

const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: `../../.shots/${name}.png` });
};

for (const width of [390, 1280]) {
  test(`the human's message starts near the column's left edge at ${width}; a short one keeps its own width`, async () => {
    await page.viewport(width, 844);
    const screen = await open();
    try {
      await expect.poll(() => screen.element.textContent).toContain("The list loads first now.");
      await shot("human-bubble-" + width);

      const wide = boxes(screen, long);
      expect(wide.said.right).toBeCloseTo(wide.row.right, 0);
      expect(wide.said.width / wide.row.width).toBeGreaterThan(0.93);
      expect(wide.said.width / wide.row.width).toBeLessThan(0.95);
      expect(wide.said.left - wide.row.left).toBeGreaterThan(16);

      const short = boxes(screen, "Thanks");
      expect(short.said.right).toBeCloseTo(wide.said.right, 0);
      expect(short.said.width).toBeLessThan(100);
    } finally {
      await screen.close();
    }
  });

  test(`the actions of the last message stay clear of the working band at ${width}`, async () => {
    await page.viewport(width, 844);
    const screen = await openMission("/m/mission/design", {
      missions: [mission("design", [leg("build", "now")])],
      leads: { design: "running" },
      fill: true,
      timelines: {
        [lead]: [
          {
            seqStart: 1,
            timestamp: "2026-12-25T00:00:00Z",
            item: { type: "user_message", text: long, messageId: "u1" },
          },
        ],
      },
    });
    const band = () => screen.element.querySelector("[data-work-line]")?.getBoundingClientRect();

    try {
      await expect.poll(() => screen.element.querySelector("[data-working]")).not.toBeNull();
      await expect.poll(() => screen.element.textContent).toContain("Please look at the start");
      await shot("human-bubble-band-" + width);
      expect(band()?.height).toBeGreaterThan(20);
      expect(boxes(screen, long).copy.bottom).toBeLessThanOrEqual((band()?.top ?? 0) + 0.5);
    } finally {
      await screen.close();
    }
  });

  test(`the actions stand under the message at ${width}, clear of its words and of the next line`, async () => {
    await page.viewport(width, 844);
    const screen = await open();
    try {
      await expect.poll(() => screen.element.textContent).toContain("The list loads first now.");
      const reply = screen.element.querySelector("[data-at='2']")?.getBoundingClientRect();
      const { said, copy } = boxes(screen, long);
      const rewind = parts(screen, long)
        .row.querySelector("[aria-label^=Rewind]")
        ?.getBoundingClientRect();
      if (!reply || !rewind) throw new Error("no reply or no rewind");

      for (const button of [copy, rewind]) {
        // its last 8 px are the box's own padding, with no words
        expect(button.top).toBeGreaterThanOrEqual(said.bottom - 8);
        expect(button.bottom).toBeLessThanOrEqual(reply.top + 0.5);
        expect(button.right).toBeLessThanOrEqual(said.right + 0.5);
        expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(width < 640 ? 44 : 24);
      }
    } finally {
      await screen.close();
    }
  });
}
