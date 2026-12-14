import { expect, test } from "vite-plus/test";

import { click, leg, mission, named, openMission } from "./mission-screen";

// A mission's held menu (b-row-admin, the human 12-14: "add administrative command to menu off mission item,
// currently there's no retire"): the same admin as the brief's foot. No lead: start one, retire; a lead: stop its
// turn (off while idle), retire. Retire asks first.

/**
 * Holds a mission's line in the menu (a right click; a long press on a phone), and gives its menu. The menu loads on
 * first use: the hold goes again until it opens.
 */
const hold = async (element: HTMLElement, slug: string) => {
  const menu = () =>
    document.querySelector<HTMLElement>(`[role='menu'][aria-label='mission/${slug}']`) ??
    document.body;
  const open = () => {
    const line = element.querySelector(
      `[aria-label='Missions menu'] li[data-mission='mission/${slug}']`,
    );
    if (!menu().querySelector("[role='menuitem']")) {
      line?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 200 }),
      );
    }
    return menu().querySelector("[role='menuitem']");
  };
  await expect.poll(open, { timeout: 10_000, interval: 250 }).not.toBeNull();

  return menu;
};

const items = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[role='menuitem']")].map((one) => one.textContent?.trim());

const sure = () =>
  document.querySelector<HTMLElement>("[data-slot='alert-dialog-content']") ?? document.body;

test("a mission's held menu has its admin: a lead's stop and retire; with none, start a lead and retire", async () => {
  const { element, asked, stopped, close } = await openMission("/m/mission/busy", {
    missions: [
      mission("busy", [leg("build", "now")]),
      mission("calm", [leg("build", "now")]),
      mission("alone", [leg("build", "done")]),
    ],
    leads: { busy: "running", calm: "idle" },
  });
  await expect
    .poll(
      () => element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/alone']"),
      {
        timeout: 10_000,
      },
    )
    .not.toBeNull();

  // a lead at work: stop its turn, or stop and retire
  const busy = await hold(element, "busy");
  await expect.poll(() => items(busy()).slice(-2)).toEqual(["Stop", "Stop and retire"]);
  await click(named(busy(), "Stop"));
  await expect.poll(() => stopped).toEqual(["lead-busy"]);
  await expect.poll(() => document.querySelector("[role='menu']")).toBeNull();

  // a lead that waits: Stop is there, and off
  const calm = await hold(element, "calm");
  await expect.poll(() => items(calm()).slice(-2)).toEqual(["Stop", "Retire"]);
  expect(named(calm(), "Stop")?.getAttribute("aria-disabled")).toBe("true");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await expect.poll(() => document.querySelector("[role='menu']")).toBeNull();

  // no lead: start one; retire, after a yes
  const alone = await hold(element, "alone");
  await expect.poll(() => items(alone()).slice(-2)).toEqual(["Start a lead", "Retire"]);
  await click(named(alone(), "Retire"));
  await expect.poll(() => named(sure(), "Retire")).toBeDefined();
  expect(sure().textContent).toContain("Retire mission/alone?");
  await click(named(sure(), "Retire"));
  await expect.poll(() => asked).toContain("retire mission/alone");

  const again = await hold(element, "alone");
  await click(named(again(), "Start a lead"));
  await expect.poll(() => asked).toContain("start mission/alone");

  await close();
});
