import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { click, leg, mission, named, openMission } from "./mission-screen";

// The brief's foot (b-foot-squeeze, the human 12-15: "the footer is very squeezed. Those buttons should be combined to
// one with selectable options, it's important and should not be easy to make mistake from"): the lead's word, and one
// menu button (as GitHub's and Vercel's actions menus) that lists the commands. A pick that cannot be undone asks
// first, Keep in focus; nothing wraps or runs off, on a phone or in the brief's column beside the chat.

const foot = (element: HTMLElement) =>
  element.querySelector<HTMLElement>("[data-brief-pane] > footer") ??
  document.createElement("footer");

/** The open menu (one shutting may still be on its way out). */
const menu = () =>
  document.querySelector<HTMLElement>("[role='menu']:not([data-closed])") ?? document.body;

const items = () =>
  [...menu().querySelectorAll("[role='menuitem']")].map((one) => one.textContent?.trim());

const sure = () =>
  document.querySelector<HTMLElement>("[data-slot='alert-dialog-content']") ?? document.body;

/** The foot at this width: the lead's word, one menu button a finger can take, all on one line, nothing cut off. */
const oneLine = async (element: HTMLElement, word: string, shot: string) => {
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain(word);
  const box = foot(element);
  await browser.screenshot({ path: `../../.shots/foot/${shot}.png`, element: box });

  const buttons = [...box.querySelectorAll("button")];
  expect(buttons.map((one) => one.textContent?.trim())).toEqual(["Actions"]);
  const trigger = buttons[0] ?? document.createElement("button");
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(40);

  const row = box.querySelector<HTMLElement>("[data-admin-lead]") ?? box;
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  // one line: each part of the row sits on the same middle
  const middle = (one: Element) => {
    const rect = one.getBoundingClientRect();
    return Math.round(rect.top + rect.height / 2);
  };
  const middles = [...row.children].map(middle);
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);

  return trigger;
};

const foots = async (width: number, height: number) => {
  await browser.viewport(width, height);
  const { element, router, asked, stopped, close } = await openMission("/m/mission/alone", {
    missions: [mission("alone", [leg("plan", "done")]), mission("busy", [leg("build", "now")])],
    leads: { busy: "running" },
  });

  // no lead: the menu lists start a lead and retire; Retire asks first, and Keep runs nothing
  await click(await oneLine(element, "No lead", `${width}-no-lead`));
  await expect.poll(items).toEqual(["Start a lead", "Retire"]);
  await click(named(menu(), "Retire"));
  await expect.poll(() => sure().textContent).toContain("Retire mission/alone?");
  await expect.poll(() => document.activeElement?.textContent?.trim()).toBe("Keep");
  await click(named(sure(), "Keep"));
  await expect.poll(() => document.querySelector("[data-slot='alert-dialog-content']")).toBeNull();
  expect(asked).toEqual([]);

  // a lead at work: the menu lists stop and stop and retire; each asks first, Keep in focus, and Keep runs nothing
  await act(() =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "busy" } }),
  );
  const trigger = await oneLine(element, "The lead works", `${width}-lead-works`);
  await click(trigger);
  await expect.poll(items).toEqual(["Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(() => sure().textContent).toContain("Stop the lead of mission/busy?");
  await expect.poll(() => document.activeElement?.textContent?.trim()).toBe("Keep");
  await click(named(sure(), "Keep"));
  await expect.poll(() => document.querySelector("[data-slot='alert-dialog-content']")).toBeNull();
  expect(stopped).toEqual([]);

  await click(trigger);
  await expect.poll(items).toEqual(["Stop", "Stop and retire"]);
  await click(named(menu(), "Stop and retire"));
  await expect.poll(() => sure().textContent).toContain("Stop and retire mission/busy?");
  await click(named(sure(), "Keep"));
  await expect.poll(() => document.querySelector("[data-slot='alert-dialog-content']")).toBeNull();
  expect(asked).toEqual([]);
  expect(stopped).toEqual([]);

  // a yes stops the turn
  await click(trigger);
  await expect.poll(items).toEqual(["Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(() => named(sure(), "Stop")).toBeDefined();
  await click(named(sure(), "Stop"));
  await expect.poll(() => stopped).toEqual(["lead-busy"]);

  await close();
  await browser.viewport(414, 896);
};

test("on a phone (393 px) the foot is the lead's word and one menu button; a pick that cannot be undone asks first", async () => {
  await foots(393, 852);
}, 30_000);

test("on a computer, in the brief's column beside the chat, the foot is one line too, with the same menu", async () => {
  await foots(1440, 900);
}, 30_000);
