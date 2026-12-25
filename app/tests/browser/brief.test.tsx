import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { linkRounds } from "@/shell/connection";

import { click, leg, mission, named, openMission } from "./mission-screen";

// The brief (b-detail, the human 12-14: "the mission detail page is being over functions"): no sheet of all legs; the
// foot is one admin line, the lead's word and one menu (no lead: start one, retire; a lead: stop its turn, retire); the worktree and the page at
// the end of the brief; the asks a flat stack, as the road's groups.

const foot = (element: HTMLElement) =>
  element.querySelector("[data-admin]") ?? document.createElement("section");

const words = (within: Element) =>
  [...within.querySelectorAll("button")].map((one) => one.textContent?.trim());

/** The open question; none, an empty box (so a word is not found in the menu still shutting). */
const sure = () =>
  document.querySelector<HTMLElement>("[data-slot='alert-dialog-content']") ??
  document.createElement("div");

const asking = () => document.querySelector("[data-slot='alert-dialog-content']");

/** The foot's open menu (one shutting may still be on its way out), and its items' words. */
const menu = () =>
  document.querySelector<HTMLElement>("[role='menu']:not([data-closed])") ?? document.body;

const items = () =>
  [...menu().querySelectorAll("[role='menuitem']")]
    .filter((one) => !one.closest("[data-doer-items]"))
    .map((one) => one.textContent?.trim());

/** Opens the foot's one menu, Actions, and picks `name` once it can be picked (a command still on its way holds it). */
const pick = async (element: HTMLElement, name: string) => {
  await click(named(foot(element), "Actions"));
  const item = () => named(menu(), name);
  await expect
    .poll(() => (item() ? (item()?.getAttribute("aria-disabled") ?? "on") : "none"))
    .toBe("on");
  await click(named(menu(), name));
};

test("no lead: the foot is one line, its menu start a lead or retire; no sheet of all legs; the worktree and the page in the brief; asks a flat stack", async () => {
  const { element, asked, close } = await openMission("/m/mission/alone", {
    missions: [
      mission("alone", [
        leg("plan", "done"),
        leg("logo", "ask", "Which logo? I pick the round one."),
      ]),
    ],
  });
  const brief = () => element.querySelector("[data-brief]");
  await expect.poll(() => brief()?.textContent, { timeout: 10_000 }).toContain("Which logo?");

  // the foot: no lead, and one menu; nothing else (no road line, no page, no worktree)
  await expect.poll(() => words(foot(element))).toEqual(["Actions"]);
  expect(foot(element).textContent).toContain("No lead");
  // no way to the sheet of all legs: not the foot's line, not the bar's button
  expect(document.querySelector("[aria-label='All legs'], [aria-label='Progress']")).toBeNull();

  // the worktree and the page: a small block at the end of the brief
  await expect
    .poll(() => named(brief() ?? document.body, "Make a worktree"), { timeout: 10_000 })
    .toBeDefined();
  await click(named(brief() ?? document.body, "Mission page"));
  await expect.poll(() => brief()?.querySelector("[data-page] h1")?.textContent).toBe("alone");

  // the asks: a heading over a flat stack, ruled top and bottom; no card, a smaller text
  const ask = brief()?.querySelector<HTMLElement>(
    "section[aria-label='Blockers'] [data-ask='logo']",
  );
  if (!ask) throw new Error("no ask");
  expect(getComputedStyle(ask).borderTopLeftRadius).toBe("0px");
  expect(getComputedStyle(ask).borderLeftWidth).toBe("0px");
  const stack = ask.parentElement ?? document.body;
  expect([
    getComputedStyle(stack).borderTopWidth,
    getComputedStyle(stack).borderBottomWidth,
  ]).toEqual(["1px", "1px"]);
  expect(getComputedStyle(ask.querySelector("[data-ask-text] p") ?? document.body).fontSize).toBe(
    "14px",
  );

  // the foot's actions run, from its menu: a lead starts; retire after a yes
  await pick(element, "Start a lead");
  await expect.poll(() => asked).toContain("start mission/alone");
  await pick(element, "Retire");
  await expect.poll(asking).not.toBeNull();
  await expect.poll(() => named(sure(), "Retire")).toBeDefined();
  await click(named(sure(), "Retire"));
  await expect.poll(() => asked).toContain("retire mission/alone");

  await close();
});

test("a lead: the foot's menu is Stop and Retire; Stop, after a yes, stops a running turn, and is off while the lead is idle", async () => {
  const { element, router, stopped, close } = await openMission("/m/mission/busy", {
    missions: [mission("busy", [leg("build", "now")]), mission("calm", [leg("build", "now")])],
    leads: { busy: "running", calm: "idle" },
  });
  await expect.poll(() => foot(element).textContent, { timeout: 10_000 }).toContain("Actions");
  expect(foot(element).textContent).not.toContain("The lead works");
  expect(words(foot(element))).toEqual(["Actions"]);
  expect(document.querySelector("[aria-label='All legs'], [aria-label='Progress']")).toBeNull();
  await click(named(foot(element), "Actions"));
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Stop and retire"]);
  await click(named(menu(), "Stop"));
  await expect.poll(asking).not.toBeNull();
  await expect.poll(() => named(sure(), "Stop")).toBeDefined();
  await click(named(sure(), "Stop"));
  await expect.poll(() => stopped).toEqual(["lead-busy"]);

  await act(() =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "calm" } }),
  );
  await expect.poll(() => foot(element).querySelector("[data-lead-status=idle]")).toBeTruthy();
  expect(foot(element).textContent).not.toContain("The lead waits");
  await click(named(foot(element), "Actions"));
  await expect.poll(items).toEqual(["Show the lead", "Stop", "Retire"]);
  expect(named(menu(), "Stop")?.getAttribute("aria-disabled")).toBe("true");

  await close();
});

test("a long leg breaks no line: its marks cut short, its text keeps room, opened it wraps; the brief never scrolls sideways", async () => {
  // a narrow phone: the line has less room than the default 414px
  await browser.viewport(360, 800);
  const parent = "parent-leg-with-a-name-far-too-long-to-fit-the-line";
  const path =
    "/srv/work/a-very-long-folder-name/another-very-long-folder-name/and/a/file-with-a-long-name.tsx";
  const { element, close } = await openMission("/m/mission/long", {
    missions: [
      mission("long", [
        leg(parent, "now"),
        leg("child", "done", "a leg far from its parent", { under: parent }),
        leg("waiter", "next", "waits on many legs", {
          waits: [
            "first-very-long-leg-name",
            "second-very-long-leg-name",
            "third-very-long-leg-name",
          ],
        }),
        leg("path", "next", `reads ${path}`),
      ]),
    ],
  });
  const brief = () => element.querySelector<HTMLElement>("[data-brief]") ?? document.body;
  const text = (name: string) =>
    brief().querySelector<HTMLElement>(`[data-leg='${name}'] [data-leg-text]`) ?? document.body;
  await expect
    .poll(() => brief().querySelector("[data-leg='path']"), { timeout: 10_000 })
    .not.toBeNull();

  // at a phone's width, nothing runs off the side: the brief does not scroll sideways
  expect(brief().scrollWidth).toBeLessThanOrEqual(brief().clientWidth);
  // a long parent and a long list of waits are cut; the text beside them keeps room to read
  expect(text("child").getBoundingClientRect().width).toBeGreaterThanOrEqual(64);
  expect(text("waiter").getBoundingClientRect().width).toBeGreaterThanOrEqual(64);
  // the name cut to its column says itself whole on a hover
  expect(brief().querySelector(`[data-leg='${parent}'] [title='${parent}']`)).not.toBeNull();

  // opened, a long path wraps where it must: nothing of it is clipped
  await click(brief().querySelector<HTMLElement>("[data-leg='path'] summary"));
  expect(text("path").scrollWidth).toBeLessThanOrEqual(text("path").clientWidth);
  expect(brief().scrollWidth).toBeLessThanOrEqual(brief().clientWidth);

  // opened, a cut mark and a cut name show whole: a phone has no hover for their title
  const whole = (one: HTMLElement | null) => (one ? one.scrollWidth <= one.clientWidth : false);
  await click(brief().querySelector<HTMLElement>("[data-leg='child'] summary"));
  expect(whole(brief().querySelector<HTMLElement>("[data-leg='child'] [data-under]"))).toBe(true);
  await click(brief().querySelector<HTMLElement>(`[data-leg='${parent}'] summary`));
  expect(
    whole(brief().querySelector<HTMLElement>(`[data-leg='${parent}'] [title='${parent}']`)),
  ).toBe(true);
  expect(brief().scrollWidth).toBeLessThanOrEqual(brief().clientWidth);

  await close();
  await browser.viewport(414, 896);
});

test("the foot says how the lead is: it works, waits, starts, or has an error", async () => {
  const { element, router, close } = await openMission("/m/mission/sick", {
    missions: [mission("sick", [leg("build", "now")]), mission("fresh", [leg("build", "now")])],
    leads: { sick: "error", fresh: "initializing" },
  });
  await expect
    .poll(() => foot(element).querySelector("[data-admin-lead]")?.textContent, { timeout: 10_000 })
    .toContain("The lead has an error");

  await act(() =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "fresh" } }),
  );
  await expect
    .poll(() => foot(element).querySelector("[data-admin-lead]")?.textContent)
    .toContain("The lead starts");

  await close();
});

test("a read of the worktree and the page that fails says so in its own place, not over the screen; Read again reads it", async () => {
  const { element, close } = await openMission("/m/mission/alone", {
    missions: [
      mission("alone", [
        leg("plan", "done"),
        leg("logo", "ask", "Which logo? I pick the round one."),
      ]),
    ],
    pageFails: 1,
  });
  const brief = () => element.querySelector("[data-brief]") ?? document.body;
  const unread = () => brief().querySelector<HTMLElement>("[data-unread]");

  // the brief stays whole: the failed read says so where the worktree goes, and nothing else changes
  await expect.poll(() => unread()?.textContent, { timeout: 10_000 }).toContain("Not read");
  expect(brief().textContent).toContain("Which logo?");
  expect(element.textContent).not.toContain("Something went wrong");
  expect(words(foot(element))).toEqual(["Actions"]);

  // Read again: the worktree and the page read now
  await click(named(unread() ?? brief(), "Read again"));
  await expect.poll(() => named(brief(), "Make a worktree")).toBeDefined();
  expect(unread()).toBeNull();
  await click(named(brief(), "Mission page"));
  await expect.poll(() => brief().querySelector("[data-page] h1")?.textContent).toBe("alone");

  await close();
});

test("Read again says it reads while the read is on its way, and is off till it ends", async () => {
  const gate = { held: Promise.resolve(), open: () => {} };
  const { element, close } = await openMission("/m/mission/alone", {
    missions: [mission("alone", [leg("plan", "done")])],
    pageFails: 1,
    pageGate: gate,
  });
  const brief = () => element.querySelector("[data-brief]") ?? document.body;
  const again = () =>
    brief().querySelector<HTMLButtonElement>("[data-unread] button") ??
    document.createElement("button");
  await expect.poll(() => again().textContent, { timeout: 10_000 }).toBe("Read again");

  gate.held = new Promise<void>((open) => {
    gate.open = open;
  });
  await click(again());
  await expect.poll(() => again().textContent).toBe("Reading…");
  expect(again().disabled).toBe(true);

  gate.open();
  await expect.poll(() => named(brief(), "Make a worktree")).toBeDefined();
  expect(brief().querySelector("[data-unread]")).toBeNull();

  await close();
});

test("the link back: a failed read reads again by itself; a read with the link down says Mission is out of reach", async () => {
  const { element, tab, server, close } = await openMission("/m/mission/alone", {
    missions: [mission("alone", [leg("plan", "done")])],
    pageFails: 1,
  });
  const brief = () => element.querySelector("[data-brief]") ?? document.body;
  const unread = () => brief().querySelector("[data-unread]")?.textContent ?? "";
  await expect.poll(unread, { timeout: 10_000 }).toContain("could not read it");

  // the link comes back (the connection counts it): the read goes again, with no tap
  await act(async () => tab.controller(linkRounds).set(1));
  await expect.poll(() => named(brief(), "Make a worktree")).toBeDefined();

  // the server gone: the next round's read finds the link down, and says so where the worktree goes
  await server.close();
  await act(async () => tab.controller(linkRounds).set(2));
  await expect
    .poll(unread)
    .toContain("Not read: Mission is out of reach. It reads again when the link is back.");
  expect(brief().textContent).toContain("plan");

  await close();
});
