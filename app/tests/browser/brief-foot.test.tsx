import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { askFoot, forgetFoot } from "@/board/admin";

import { click, leg, memoryStore, mission, named, openMission } from "./mission-screen";

// The mission's lead line, in its header since pair-phone (the human 12-22: "kill that footer ... administrative button
// to header area"); before, the brief's foot (b-foot-squeeze, the human 12-15: "the footer is very squeezed. Those buttons should be combined to
// one with selectable options, it's important and should not be easy to make mistake from"): the lead's word, and one
// menu button (as GitHub's and Vercel's actions menus) that lists the commands. A pick that cannot be undone asks
// first, Keep in focus; nothing wraps or runs off, on a phone or in the brief's column beside the chat. The menu opens
// with the lead's word whole (the header's line may cut it).

const foot = (element: HTMLElement) =>
  element.querySelector<HTMLElement>("[data-admin]") ?? document.createElement("section");

/** The open menu (one shutting may still be on its way out). */
const menu = () =>
  document.querySelector<HTMLElement>("[role='menu']:not([data-closed])") ?? document.body;

/** The lead's items (the Doer group under them has its own tests: doer-controls). */
const items = () =>
  [...menu().querySelectorAll("[role='menuitem']")]
    .filter((one) => !one.closest("[data-doer-items]"))
    .map((one) => one.textContent?.trim());

/** The open question; none, an empty box (so a word is not found in the menu still shutting). */
const sure = () =>
  document.querySelector<HTMLElement>("[data-slot='alert-dialog-content']") ??
  document.createElement("div");

const asking = () => document.querySelector("[data-slot='alert-dialog-content']");

/**
 * The foot at this width: the lead's word, one compact menu button (ux-detail, the human 12-16: "should really be a
 * compact one"; 32 px, 40 on a phone for the thumb as the theme's buttons), all on one line, nothing cut off.
 */
const oneLine = async (element: HTMLElement, word: string) => {
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain(word);
  const box = foot(element);

  // the brief has no foot left
  expect(element.querySelector("[data-brief-pane] > footer")).toBeNull();
  const buttons = [...box.querySelectorAll("button")];
  expect(buttons.map((one) => one.textContent?.trim())).toEqual(["Actions"]);
  const trigger = buttons[0] ?? document.createElement("button");
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  // drawn 32 px; on a phone, room round it in its 40 px row and a 40 px tap area (its ::after)
  expect(trigger.getBoundingClientRect().height).toBe(32);
  expect(getComputedStyle(trigger, "::after").height).toBe(innerWidth < 640 ? "40px" : "auto");

  const row = box.querySelector<HTMLElement>("[data-admin-lead]") ?? box;
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  // one line: each part of the row sits on the same middle
  const middle = (one: Element) => {
    const rect = one.getBoundingClientRect();
    return Math.round(rect.top + rect.height / 2);
  };
  const middles = [...row.children].filter((one) => one.checkVisibility()).map(middle);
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
  await click(await oneLine(element, "No lead"));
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
  const trigger = await oneLine(element, "Actions");
  await click(trigger);
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(() => sure().textContent).toContain("Stop the lead of mission/busy?");
  await expect.poll(() => document.activeElement?.textContent?.trim()).toBe("Keep");
  await click(named(sure(), "Keep"));
  await expect.poll(() => document.querySelector("[data-slot='alert-dialog-content']")).toBeNull();
  expect(stopped).toEqual([]);

  await click(trigger);
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop and retire"));
  await expect.poll(() => sure().textContent).toContain("Stop and retire mission/busy?");
  await click(named(sure(), "Keep"));
  await expect.poll(() => document.querySelector("[data-slot='alert-dialog-content']")).toBeNull();
  expect(asked).toEqual([]);
  expect(stopped).toEqual([]);

  // a yes stops the turn
  await click(trigger);
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(asking).not.toBeNull();
  await expect.poll(() => named(sure(), "Stop")).toBeDefined();
  await click(named(sure(), "Stop"));
  await expect.poll(() => stopped).toEqual(["lead-busy"]);

  await close();
  await browser.viewport(414, 896);
};

test("on a phone (393 px) the header holds the lead's word and one menu button, and the brief no foot; a pick that cannot be undone asks first", async () => {
  await foots(393, 852);
}, 30_000);

test("on a computer, the header holds the lead's line too, with the same menu, and the brief no foot", async () => {
  await foots(1440, 900);
}, 30_000);

test("Enter on a question just opened takes Keep, the button in focus: nothing stops", async () => {
  await browser.viewport(1440, 900);
  const { element, stopped, close } = await openMission("/m/mission/busy", {
    missions: [mission("busy", [leg("build", "now")])],
    leads: { busy: "running" },
  });
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain("Actions");
  await click(named(foot(element), "Actions"));
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(asking).not.toBeNull();
  await expect.poll(() => document.activeElement?.textContent?.trim()).toBe("Keep");
  await userEvent.keyboard("{Enter}");
  await expect.poll(asking).toBeNull();
  expect(stopped).toEqual([]);

  await close();
  await browser.viewport(414, 896);
});

test("a stop from the foot that does not go says why under its line", async () => {
  await browser.viewport(1440, 900);
  const { element, stopped, close } = await openMission("/m/mission/stuck", {
    missions: [mission("stuck", [leg("build", "now")])],
    leads: { stuck: "running" },
  });
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain("Actions");
  await click(named(foot(element), "Actions"));
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(asking).not.toBeNull();
  await click(named(sure(), "Stop"));
  await expect.poll(() => foot(element).textContent).toContain("Not stopped:");
  expect(foot(element).textContent).toContain("lead-stuck did not stop");
  expect(stopped).toEqual([]);
  // over the page, under the header's line: its × puts it away
  await click(foot(element).querySelector<HTMLElement>("[aria-label='Put away']"));
  await expect.poll(() => foot(element).querySelector("[data-admin-said]")).toBeNull();

  await close();
  await browser.viewport(414, 896);
});

test("a question left open as the foot goes to another mission is put away: it stays shut on the way back", async () => {
  await browser.viewport(1440, 900);
  const { element, router, tab, stopped, close } = await openMission("/m/mission/busy", {
    missions: [mission("busy", [leg("build", "now")]), mission("alone", [leg("plan", "done")])],
    leads: { busy: "running" },
  });
  const go = (slug: string) =>
    act(() => router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug } }));
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain("Actions");
  await click(named(foot(element), "Actions"));
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(asking).not.toBeNull();

  // another mission: the question goes; back, it does not open again
  await go("alone");
  await expect.poll(() => foot(element).textContent).toContain("No lead");
  await expect.poll(asking).toBeNull();
  await go("busy");
  await expect.poll(() => foot(element).textContent).toContain("Actions");
  expect(asking()).toBeNull();
  expect(stopped).toEqual([]);

  // the foot put it away as it went: nothing is left for this mission; another mission's question is its own
  const answers: boolean[] = [];
  await act(async () => {
    answers.push(tab.run(forgetFoot, { input: "mission/busy" }));
    tab.run(askFoot, { input: { ask: "stop", key: "mission/other" } });
    answers.push(tab.run(forgetFoot, { input: "mission/busy" }));
    answers.push(tab.run(forgetFoot, { input: "mission/other" }));
  });
  expect(answers).toEqual([false, false, true]);

  await close();
  await browser.viewport(414, 896);
});

test("a lead gone while Stop's question is open: it says No lead to stop, with only Keep", async () => {
  await browser.viewport(1440, 900);
  const { element, stopped, leadsNow, close } = await openMission("/m/mission/busy", {
    missions: [mission("busy", [leg("build", "now")])],
    leads: { busy: "running" },
  });
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain("Actions");
  await click(named(foot(element), "Actions"));
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(() => sure().textContent).toContain("Stop the lead of mission/busy?");

  await act(async () => leadsNow({}));
  await expect.poll(() => sure().textContent).toContain("No lead to stop");
  expect([...sure().querySelectorAll("button")].map((one) => one.textContent?.trim())).toEqual([
    "Keep",
  ]);
  await click(named(sure(), "Keep"));
  await expect.poll(asking).toBeNull();
  expect(stopped).toEqual([]);

  await close();
  await browser.viewport(414, 896);
});

test("wide, a mission with no lead on a first visit (the brief folded, slice 3) still has its way to start one", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/alone", {
    missions: [mission("alone", [leg("plan", "done")])],
    // its own store: the tests before it keep "open" in the page's localStorage
    store: memoryStore(),
    brief: "first",
  });

  await click(await oneLine(element, "No lead"));
  await expect.poll(items).toEqual(["Start a lead", "Retire"]);
  await userEvent.keyboard("{Escape}");
  await close();
  await browser.viewport(414, 896);
});
