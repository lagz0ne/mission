import { expect, onTestFinished, test } from "vite-plus/test";
import type {} from "vite-plus/test/browser-playwright";
import { cdp, page } from "vite-plus/test/browser/context";

import "@/style.css";
import type { LoginBook } from "@/paseo/account-contract";

// On a phone the dock stays at the foot of the screen on every page (the human, 12-28: "the account page the dock
// insnt docked, it will move as we scroll"). The app's own frame, in the page's own flow: a stand-in frame that is
// fixed cannot show this fault. A finger is sent by the browser's own protocol. The bounce of a page pulled past its
// end is an iPhone's: here only the rule that stops it is read.

const names = Array.from({ length: 40 }, (_, at) => "Mission " + String(at + 1).padStart(2, "0"));

/** What stands for each part of a route's path that varies. A new one here has none: the test says so. */
const params: Record<string, string> = {
  project: "mission",
  slug: "app",
  agent: "lead-app",
  terminal: "t1",
  space: "w1",
  server: "srv-far",
  login: "claude-ann",
  id: "claude",
  plugin: "sample",
  screen: "main",
};

/** The app on a phone, every page of it: the missions, a chat, accounts of each kind, a linked server. */
async function open(path: string, width: number) {
  await page.viewport(width, 844);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  document.documentElement.dataset.onePlace = "1";

  const { fakeBook, fakeGithub } = await import("./accounts-place");
  const { memoryStore, mission, openMission } = await import("./mission-screen");
  const { assignmentsNow, loginsNow } = await import("./paseo-side");
  const book: LoginBook = fakeBook();
  loginsNow.book = book;
  loginsNow.github = [fakeGithub("@orchard")];
  assignmentsNow.answer = ({ project }) => ({
    project,
    missions: [],
    tools: [],
    unreachable: [],
    error: "",
  });

  const screen = await openMission(path, {
    appRoutes: true,
    frame: true,
    store: memoryStore(),
    missions: [mission("app", []), ...names.map((name) => mission(name, []))],
    leads: { app: "idle" },
    farLeads: { far: "idle" },
  });
  onTestFinished(async () => {
    await screen.close();
    loginsNow.github = [];
    delete document.documentElement.dataset.onePlace;
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await page.viewport(1024, 768);
  });
  await expect.poll(() => screen.element.querySelector("[data-phone-dock]")).not.toBeNull();
  return { ...screen, book };
}

const the = (within: ParentNode, selector: string) => {
  const found = within.querySelector<HTMLElement>(selector);
  if (!found) throw new Error("no " + selector);
  return found;
};

/** The dock's top and foot on the screen. */
const dockAt = (element: HTMLElement) => {
  const { top, bottom } = the(element, "[data-phone-dock]").getBoundingClientRect();
  return { top: Math.round(top), bottom: Math.round(bottom) };
};

/** A plugin that is not on: words, and no list. */
const short = new Set(["/plugins/sample/main"]);

/** How far the page itself can go: nothing. */
const pageGoes = () => {
  const root = document.documentElement;
  window.scrollTo(0, 100_000);
  const went = Math.round(window.scrollY);
  window.scrollTo(0, 0);
  return { taller: root.scrollHeight - root.clientHeight, went };
};
const still = { taller: 0, went: 0 };

const boxes = (element: HTMLElement) =>
  [...the(element, "main").querySelectorAll<HTMLElement>("*")].filter(
    (one) =>
      one.checkVisibility() &&
      /auto|scroll/.test(getComputedStyle(one).overflowY) &&
      one.clientHeight > 150,
  );

test.each([390, 320])(
  "%i px wide: no page of the app moves the dock, however long",
  async (width) => {
    const { element, router, tab } = await open("/accounts", width);
    // only redirects, and the page of the kit's own samples
    const skip = new Set(["/queue", "/asks", "/engines", "/tinker", "/accounts/$id"]);
    const paths = Object.values(router.routesById)
      .filter((route) => "path" in route.options && !skip.has(route.fullPath))
      .map((route) =>
        route.fullPath.replace(/\$(\w+)/g, (_: string, name: string) => {
          const value = params[name];
          if (!value) throw new Error("no sample for $" + name + " of " + route.fullPath);
          return value;
        }),
      );
    for (const more of [
      "/accounts/claude-old",
      "/accounts/codex-ann",
      "/accounts/@orchard",
      "/accounts/cloudflare:one",
    ])
      paths.push(more);
    expect(paths).toContain("/settings");

    // no harness file is read here: the list as a server with none answers
    const { harnessRows } = await import("@/paseo/harness");
    const harnesses = tab.controller(harnessRows);

    const wrong: string[] = [];
    const start = dockAt(element);
    expect(start.bottom).toBe(844);
    for (const path of new Set(paths)) {
      await router.navigate({ href: path });
      await expect.poll(() => router.state.isLoading).toBe(false);
      if (path.startsWith("/harnesses"))
        harnesses.set({ kind: "read", harnesses: [], offline: [] });
      if (!short.has(path))
        await expect.poll(() => boxes(element).length, { message: path }).toBeGreaterThan(0);

      // each box of the page that scrolls gets a longer list, with a label for screen readers at its end
      const found = boxes(element);
      for (const box of found) {
        const more = document.createElement("div");
        more.style.minHeight = "2400px";
        const label = document.createElement("span");
        label.className = "sr-only";
        label.textContent = "Label";
        const gap = document.createElement("div");
        gap.style.height = "2300px";
        more.append(gap, label);
        box.append(more);
      }
      const says = (what: string, seen: object, want: object) => {
        if (JSON.stringify(seen) !== JSON.stringify(want))
          wrong.push(path + " " + what + ": " + JSON.stringify(seen));
      };
      says("the page", pageGoes(), still);
      for (const box of found) {
        for (const part of [0, 0.5, 1]) {
          box.scrollTop = (box.scrollHeight - box.clientHeight) * part;
          says("the dock", dockAt(element), start);
        }
      }
      if (getComputedStyle(document.documentElement).overscrollBehaviorY !== "none")
        wrong.push(path + " can be pulled");
    }
    expect(wrong).toEqual([]);
  },
);

const finger = (type: "touchStart" | "touchMove" | "touchEnd", at: { x: number; y: number }[]) =>
  cdp().send("Input.dispatchTouchEvent", { type, touchPoints: at });

/** One swipe up or down the middle of the screen; `seen` hears each step. */
const swipe = async (from: number, to: number, seen: () => void) => {
  const x = 160;
  await finger("touchStart", [{ x, y: from }]);
  for (let step = 1; step <= 8; step++) {
    await finger("touchMove", [{ x, y: Math.round(from + ((to - from) * step) / 8) }]);
    seen();
  }
  await finger("touchEnd", []);
  await new Promise((done) => setTimeout(done, 60));
  seen();
};

test.each([390, 320])(
  "%i px wide: a finger scrolls the long Accounts list to its end and back, and only the list moves",
  async (width) => {
    const { element, router } = await open("/accounts", width);
    await expect
      .poll(() => element.querySelector("main")?.textContent, { timeout: 10_000 })
      .toContain("Mission 40");
    await expect.poll(() => router.state.isLoading).toBe(false);
    const list = the(element, "main h1").closest<HTMLElement>(".overflow-y-auto");
    if (!list) throw new Error("no list");
    const start = dockAt(element);
    const end = () => list.scrollHeight - list.clientHeight - list.scrollTop < 2;
    expect(end()).toBe(false);
    expect(pageGoes()).toEqual(still);

    const seen: { top: number; bottom: number; page: number; list: number }[] = [];
    const look = () =>
      seen.push({
        ...dockAt(element),
        page: Math.round(window.scrollY),
        list: Math.round(list.scrollTop),
      });
    for (let at = 0; at < 40 && !end(); at++) await swipe(700, 150, look);
    expect(end()).toBe(true);
    // pulled on past its end
    await swipe(700, 150, look);

    // the last row stands over the dock, and a tap opens it
    const last = [...list.querySelectorAll<HTMLElement>("[data-row]")].at(-1);
    if (!last) throw new Error("no row");
    const box = last.getBoundingClientRect();
    expect(box.bottom).toBeLessThanOrEqual(start.top);

    for (let at = 0; at < 40 && list.scrollTop > 0; at++) await swipe(150, 700, look);
    expect(list.scrollTop).toBe(0);
    await swipe(150, 700, look);
    expect(seen.map(({ top, bottom, page }) => ({ top, bottom, page }))).toEqual(
      seen.map(() => ({ ...start, page: 0 })),
    );

    list.scrollTop = list.scrollHeight;
    const now = last.getBoundingClientRect();
    const tap = { x: Math.round(now.x + now.width / 2), y: Math.round(now.y + now.height / 2) };
    await finger("touchStart", [tap]);
    await finger("touchEnd", []);
    await expect.poll(() => router.state.location.pathname).toBe("/accounts/manage");
  },
);

test("the dock goes with the keyboard of a chat's box and comes back to the same place", async () => {
  const { element } = await open("/m/mission/app", 390);
  await expect
    .poll(() => element.querySelector("[data-composer] textarea"), { timeout: 10_000 })
    .not.toBeNull();
  const root = document.documentElement;
  onTestFinished(() => void root.style.removeProperty("--app-h"));
  root.style.setProperty("--app-h", "844px");
  const start = dockAt(element);
  const field = the(element, "[data-composer] textarea");

  field.focus();
  root.style.setProperty("--app-h", "460px");
  expect(the(element, "[data-phone-dock]").clientHeight).toBe(0);
  expect(pageGoes()).toEqual(still);

  field.blur();
  root.style.setProperty("--app-h", "844px");
  expect(dockAt(element)).toEqual(start);
  // also once the frame has let go of the keyboard's height
  await expect
    .poll(() => the(element, "[data-frame]").style.getPropertyValue("--dock-rest"))
    .toBe("");
  expect(dockAt(element)).toEqual(start);
});
