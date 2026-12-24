import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";

import { leg, memoryStore, mission, openMission } from "./mission-screen";

// doer-cap-5 (the human, 12-24: "lets raise the limit to 5 doers max", "for all"): five doers on the strip, each card
// with its number, in reach and tappable, on a phone and a desk; nothing runs off the page.
const slug = "five";

const doers = [1, 2, 3, 4, 5].map((at) => ({
  slug,
  id: "doer-" + at + "abcdef",
  status: at % 2 ? "running" : "idle",
  created: `2026-12-24T0${at}:00:00Z`,
}));

const card = (element: HTMLElement, slot: number) =>
  (element.querySelector("[data-doer-main]") ?? element).querySelector<HTMLElement>(
    `[data-work-row=doer]:has([data-doer-slot="${slot}"])`,
  );

const chat = (element: HTMLElement) =>
  element.querySelector("[data-doer-full] [data-chat-agent]")?.getAttribute("data-chat-agent");

/** Whether a tap at the card's middle lands on the card itself, once it is in sight. */
const tappable = (button: HTMLElement) => {
  button.scrollIntoView({ block: "nearest", inline: "nearest" });
  const at = button.getBoundingClientRect();
  const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
  return hit?.closest("button") === button;
};

for (const [width, height] of [
  [390, 844],
  [1400, 900],
] as const) {
  test(
    width + ": five doers each have a numbered card in reach, and the page does not overflow",
    async () => {
      await browser.viewport(width, height);
      const screen = await openMission("/m/mission/" + slug, {
        missions: [mission(slug, [leg("build", "now")])],
        leads: { [slug]: "idle" },
        assigned: doers,
        store: memoryStore(),
        fill: true,
        timelines: Object.fromEntries(
          doers.map((one, at) => [
            one.id,
            [
              {
                seqStart: 1,
                timestamp: one.created,
                item: { type: "assistant_message", text: "Doer words " + (at + 1) },
              },
            ],
          ]),
        ),
      });
      onTestFinished(screen.close);
      const { element } = screen;
      await expect
        .poll(() => card(element, 5)?.textContent ?? "", { timeout: 10_000 })
        .toContain("Doer words 5");

      for (const [at, one] of doers.entries()) {
        const slot = at + 1;
        const button = card(element, slot);
        if (!button) throw new Error("missing doer " + slot);
        expect(button.querySelector("[data-doer-slot]")?.textContent).toBe(String(slot));
        expect(tappable(button)).toBe(true);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);

        await userEvent.click(button);
        await expect.poll(() => chat(element)).toBe(one.id);
        expect(element.querySelector("[data-doer-full] header")?.textContent).toContain(
          "Doer " + slot,
        );
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
        // a phone goes back to the lead's chat each time; a desk goes on from the strip over the doer's box
        if (width === 390) {
          await userEvent.click(
            element.querySelector<HTMLElement>("[data-back-lead]") ?? document.body,
          );
          await expect.poll(() => chat(element)).toBeUndefined();
        }
      }
    },
  );
}
