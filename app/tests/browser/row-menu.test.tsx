import { act } from "react";
import { expect, test } from "vite-plus/test";

import { askRetire, retireAsked, retiring } from "@/board/admin";
import { retireMission } from "@/board/retire";

import { click, leg, mission, named, openMission } from "./mission-screen";

// A mission's held menu (b-row-admin, the human 12-14: "add administrative command to menu off mission item,
// currently there's no retire"): the same admin as the brief's foot. No lead: start one, retire; a lead: stop its
// turn (off while idle), retire. Stop and retire ask first, as at the foot (the human, 12-15: hard to misclick).

/**
 * Holds a mission's line in the menu (a right click; a long press on a phone), and gives its menu. The menu loads on
 * first use: the hold goes again until it opens.
 */
const hold = async (element: HTMLElement, slug: string) => {
  const found = () =>
    document.querySelector<HTMLElement>(`[role='menu'][aria-label='mission/${slug}']`);
  const menu = () => found() ?? document.body;
  const open = () => {
    // on its link, which covers the line: what a finger or a pointer holds
    const line = element.querySelector(
      `[aria-label='Missions menu'] li[data-mission='mission/${slug}'] a`,
    );
    // this mission's own menu, not one still shutting
    if (!found()) {
      line?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 200 }),
      );
    }
    return found()?.querySelector("[role='menuitem']") ?? null;
  };
  await expect.poll(open, { timeout: 10_000, interval: 250 }).not.toBeNull();

  return menu;
};

const items = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[role='menuitem']")].map((one) => one.textContent?.trim());

/** No menu is open (one shutting may still be on its way out). */
const shut = () => document.querySelector("[role='menu']:not([data-closed])") === null;

/** The open question; none, an empty box (so a word is not found in the menu still shutting). */
const sure = () =>
  document.querySelector<HTMLElement>("[data-slot='alert-dialog-content']") ??
  document.createElement("div");

const asking = () => document.querySelector("[data-slot='alert-dialog-content']");

test("a mission's held menu has its admin: a lead's stop and retire; with none, start a lead and retire", async () => {
  // Keep the fixture's rows available after the successful retire asks to go home.
  const destinations: string[] = [];
  const { element, asked, stopped, close } = await openMission("/m/mission/busy", {
    go: (to) => destinations.push(to),
    missions: [
      mission("busy", [leg("build", "now")]),
      mission("calm", [leg("build", "now")]),
      mission("alone", [leg("build", "done")]),
      mission("stuck", [leg("build", "done")]),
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
  // the menu has shut; the foot's question stands on its own, Keep in focus, and Keep runs nothing
  await expect.poll(() => sure().textContent).toContain("Stop the lead of mission/busy?");
  await expect.poll(shut).toBe(true);
  await expect.poll(() => document.activeElement?.textContent?.trim()).toBe("Keep");
  await click(named(sure(), "Keep"));
  await expect.poll(() => document.querySelector("[data-slot='alert-dialog-content']")).toBeNull();
  expect(stopped).toEqual([]);

  // a yes stops the turn
  const yes = await hold(element, "busy");
  await click(named(yes(), "Stop"));
  await expect.poll(asking).not.toBeNull();
  await expect.poll(() => named(sure(), "Stop")).toBeDefined();
  await click(named(sure(), "Stop"));
  await expect.poll(() => stopped).toEqual(["lead-busy"]);
  await expect.poll(shut).toBe(true);

  // a lead that waits: Stop is there, and off
  const calm = await hold(element, "calm");
  await expect.poll(() => items(calm()).slice(-2)).toEqual(["Stop", "Retire"]);
  expect(named(calm(), "Stop")?.getAttribute("aria-disabled")).toBe("true");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await expect.poll(shut).toBe(true);

  // no lead: start one; retire, after a yes
  const alone = await hold(element, "alone");
  await expect.poll(() => items(alone()).slice(-2)).toEqual(["Start a lead", "Retire"]);
  await click(named(alone(), "Retire"));
  await expect.poll(asking).not.toBeNull();
  await expect.poll(() => named(sure(), "Retire")).toBeDefined();
  // the menu has shut; the question stands on its own
  await expect.poll(shut).toBe(true);
  expect(sure().textContent).toContain("Retire mission/alone?");
  await click(named(sure(), "Retire"));
  await expect.poll(() => destinations).toEqual(["/"]);
  expect(asked).toContain("retire mission/alone");

  const again = await hold(element, "alone");
  await click(named(again(), "Start a lead"));
  await expect.poll(() => asked).toContain("start mission/alone");

  // a command that fails says why where it outlives the menu, until it is put away
  const stuck = await hold(element, "stuck");
  await click(named(stuck(), "Start a lead"));
  const failed = () => element.querySelector<HTMLElement>("[data-admin-failed]");
  await expect
    .poll(() => failed()?.textContent)
    .toContain("mission/stuck: mission/stuck is locked");
  expect(shut()).toBe(true);
  await click(failed()?.querySelector("button"));
  await expect.poll(failed).toBeNull();

  await close();
  // five held menus in turn, each a long press and a menu: well past the 15 s default on a loaded box
}, 45_000);

test("a lead Paseo let go after an hour idle is still the lead: its menu has no Start a lead, and says it sleeps", async () => {
  const { element, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("sleepy", [leg("build", "now")])],
    leads: { calm: "idle", sleepy: "closed" },
  });
  await expect
    .poll(
      () => element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/sleepy']"),
      { timeout: 10_000 },
    )
    .not.toBeNull();

  const sleepy = await hold(element, "sleepy");
  await expect.poll(() => items(sleepy()).slice(-2)).toEqual(["Stop", "Retire"]);
  expect(named(sleepy(), "Start a lead")).toBeUndefined();
  expect(sleepy().querySelector("[data-lead-sleeps]")?.textContent).toContain("Its lead sleeps");

  await close();
});

test("a lead on a linked host is the mission's lead: its held menu starts no second one here, stops it and retires", async () => {
  const { element, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("away", [leg("build", "now")])],
    leads: { calm: "idle" },
    farLeads: { away: "running" },
  });
  await expect
    .poll(
      () =>
        element.querySelector("[aria-label='Missions menu'] [data-lead-of='away']")?.textContent,
      { timeout: 10_000 },
    )
    .toBe("away, lead running");

  const away = await hold(element, "away");
  // bugee xr2 item 5: its stop goes through its host, as a lead's here does
  await expect.poll(() => items(away()).slice(-2)).toEqual(["Stop", "Stop and retire"]);
  expect(named(away(), "Start a lead")).toBeUndefined();

  await close();
});

test("The brief on another mission goes there and shows its brief, after the route opens its chat", async () => {
  const { element, router, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("other", [leg("build", "now")])],
    leads: { calm: "idle", other: "idle" },
  });
  await expect
    .poll(
      () => element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/other']"),
      { timeout: 10_000 },
    )
    .not.toBeNull();

  const other = await hold(element, "other");
  await click(named(other(), "The brief"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/other");
  await expect
    .poll(() => element.querySelector("[data-chat-pane]")?.hasAttribute("data-aside"))
    .toBe(true);

  await close();
});

test("The brief on a mission still loading, then another mission's chat: the other keeps its chat", async () => {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  const { element, router, close } = await openMission("/m/mission/calm", {
    missions: [
      mission("calm", [leg("build", "now")]),
      mission("slow", [leg("build", "now")]),
      mission("other", [leg("build", "now")]),
    ],
    leads: { calm: "idle", slow: "idle", other: "idle" },
    hold: { slow: held },
  });
  await expect
    .poll(
      () => element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/other']"),
      { timeout: 10_000 },
    )
    .not.toBeNull();

  // the brief of slow: its navigation waits on its loader
  const slow = await hold(element, "slow");
  await click(named(slow(), "The brief"));
  await expect.poll(shut).toBe(true);
  expect(router.state.resolvedLocation?.pathname).toBe("/m/mission/calm");

  // other's chat, before slow commits: it goes there, and slow's navigation is let go
  const other = await hold(element, "other");
  await click(named(other(), "The chat"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/other");
  await act(async () => {
    release();
    await new Promise((done) => setTimeout(done, 300));
  });

  expect(router.state.location.pathname).toBe("/m/mission/other");
  expect(element.querySelector("[data-chat-pane]")?.hasAttribute("data-aside")).toBe(false);

  await close();
});

test("The brief on the mission open at a path with a trailing slash shows its brief", async () => {
  const { element, router, close } = await openMission("/m/mission/other/", {
    missions: [mission("calm", [leg("build", "now")]), mission("other", [leg("build", "now")])],
    leads: { calm: "idle", other: "idle" },
  });
  await expect
    .poll(
      () => element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/other']"),
      { timeout: 10_000 },
    )
    .not.toBeNull();

  const other = await hold(element, "other");
  await click(named(other(), "The brief"));
  await expect.poll(() => router.state.location.pathname).toMatch(/^\/m\/mission\/other\/?$/);
  await expect
    .poll(() => element.querySelector("[data-chat-pane]")?.hasAttribute("data-aside"))
    .toBe(true);

  await close();
});

test("a lead gone while the held menu's Stop question is open: it says No lead to stop, with only Keep", async () => {
  const { element, stopped, leadsNow, close } = await openMission("/m/mission/busy", {
    missions: [mission("busy", [leg("build", "now")]), mission("calm", [leg("build", "now")])],
    leads: { busy: "running" },
  });
  await expect
    .poll(
      () => element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/busy']"),
      { timeout: 10_000 },
    )
    .not.toBeNull();

  const busy = await hold(element, "busy");
  await expect.poll(() => items(busy()).slice(-2)).toEqual(["Stop", "Stop and retire"]);
  await click(named(busy(), "Stop"));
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
}, 30_000);

test("held on its padding, off every cell, a row opens its held menu: the box of its cells fills the row", async () => {
  const { element, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("other", [leg("build", "now")])],
    leads: { calm: "idle" },
  });
  const row = () =>
    element.querySelector<HTMLElement>(
      "[aria-label='Missions menu'] li[data-mission='mission/other']",
    );
  await expect.poll(row, { timeout: 10_000 }).not.toBeNull();

  // the one box in the row: the cells' grid, with the row's padding inside it (a right click or a long press there
  // lands on it, not on a cell); before its menu loads and after, it fills the row
  const box = () => row()?.firstElementChild ?? null;
  const size = () => {
    const one = box()?.getBoundingClientRect();
    return { box: Math.round(one?.height ?? 0), row: row()?.clientHeight ?? -1 };
  };
  await expect.poll(() => size().box > 0 && size().box === size().row).toBe(true);

  const found = () => document.querySelector("[role='menu'][aria-label='mission/other']");
  const open = () => {
    const one = box();
    const at = one?.getBoundingClientRect();
    // the box itself is the target: a point in its padding, at its top left corner
    if (!found() && at) {
      one?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: at.left + 2,
          clientY: at.top + 2,
        }),
      );
    }
    return found()?.querySelector("[role='menuitem']") ?? null;
  };
  await expect.poll(open, { timeout: 10_000, interval: 250 }).not.toBeNull();
  expect(size().box).toBe(size().row);

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await expect.poll(shut).toBe(true);
  await close();
});

test("two open leads for one mission: its held menu offers no start, stop or retire, and its retire question does not open", async () => {
  // bugee xr2 item 4: with more than one lead, a stop or a retire could reach the wrong one; mission doctor mends it
  const screen = await openMission("/m/mission/twin", {
    missions: [mission("twin", [leg("build", "now")])],
    leads: { twin: "idle" },
    farLeads: { twin: "running" },
  });

  const twin = await hold(screen.element, "twin");
  await expect.poll(() => items(twin()).at(-1)).toBe("More than one lead: run mission doctor");
  expect(items(twin())).not.toContain("Retire");
  expect(items(twin())).not.toContain("Stop");
  expect(items(twin())).not.toContain("Start a lead");
  expect(
    [...twin().querySelectorAll("[role='menuitem']")].at(-1)?.getAttribute("aria-disabled"),
  ).toBe("true");

  // a retire asked anyway (a question opened before the second lead came): it stays shut
  await act(() => screen.tab.run(askRetire, { input: "mission/twin" }));
  await new Promise((done) => setTimeout(done, 100));
  expect(asking()).toBeNull();
  // and it is put away, so it does not come back by itself once one lead is left
  await expect.poll(() => screen.tab.controller(retireAsked).get()).toBe("");
  await screen.close();
});

test("a far lead retired from its held menu on another mission's page: no hold of it stays", async () => {
  // codex, xr-s5: no page of the mission showed, so none put the retire's hold away
  const screen = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("away", [leg("build", "now")])],
    leads: { calm: "idle" },
    farLeads: { away: "idle" },
  });

  // another mission's retire runs: its hold is its own, and this one leaves it be
  const other = { "mission/calm": { lead: "lead-calm", done: false } };
  screen.tab.controller(retiring).set(other);

  const away = await hold(screen.element, "away");
  await expect.poll(() => items(away()).at(-1)).toBe("Retire");
  await click(named(away(), "Retire"));
  await expect.poll(() => named(sure(), "Retire")).toBeDefined();
  await click(named(sure(), "Retire"));
  await expect.poll(() => screen.asked).toContain("retire mission/away");
  await expect.poll(() => screen.tab.controller(retiring).get()).toEqual(other);
  await screen.close();
});

test("a retire whose call throws (the link drops) puts its hold away", async () => {
  const screen = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("broken", [leg("build", "now")])],
    leads: { calm: "idle" },
  });

  await expect(
    screen.tab.run(retireMission, { input: { project: "mission", slug: "broken" } }),
  ).rejects.toThrow("mission.run");
  expect(screen.tab.controller(retiring).get()).toEqual({});
  await screen.close();
});

test("a second retire of a mission while one runs is refused: it would share the first one's hold", async () => {
  let open: () => void = () => undefined;
  const held = new Promise<void>((done) => {
    open = done;
  });
  const screen = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")]), mission("away", [leg("build", "now")])],
    leads: { calm: "idle" },
    farLeads: { away: "idle" },
    runHold: { held },
  });
  await expect
    .poll(
      () => document.querySelector("[data-mission='mission/away'] [data-lead-host]")?.textContent,
      {
        timeout: 10_000,
      },
    )
    .toBe("lead on far");

  const input = { project: "mission", slug: "away" };
  const first = screen.tab.run(retireMission, { input });
  await expect.poll(() => screen.asked).toContain("retire mission/away");
  expect(await screen.tab.run(retireMission, { input })).toEqual({
    kind: "failed",
    why: "A retire of mission/away runs already",
  });

  open();
  expect(await first).toEqual({ kind: "ran", code: 0, out: "retire done\n", err: "" });
  await screen.close();
});
