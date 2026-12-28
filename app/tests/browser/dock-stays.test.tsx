import { expect, onTestFinished, test } from "vite-plus/test";
import type {} from "vite-plus/test/browser-playwright";
import { cdp, page, userEvent } from "vite-plus/test/browser/context";

import type { LoginBook } from "@/paseo/account-contract";

import "@/style.css";
import type { Link } from "@/paseo/bridge.server";

import { firstSide } from "./first-doer";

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
async function open(path: string, width: number, more: object = {}) {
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
    ...more,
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

/** A list made longer, with a label for screen readers at its end. */
const lengthen = (box: HTMLElement) => {
  const more = document.createElement("div");
  more.style.minHeight = "2400px";
  const gap = document.createElement("div");
  gap.style.height = "2300px";

  const label = document.createElement("span");
  label.className = "sr-only";
  label.textContent = "Label";
  more.append(gap, label);
  box.append(more);
};

/** What moves on a page once each box of it that scrolls holds a longer list: the page, the dock, or a pull of it. */
const moves = (element: HTMLElement, start: ReturnType<typeof dockAt>) => {
  const wrong: string[] = [];
  const says = (what: string, seen: object, want: object) => {
    if (JSON.stringify(seen) !== JSON.stringify(want)) {
      wrong.push(what + ": " + JSON.stringify(seen));
    }
  };

  const found = boxes(element);
  found.forEach(lengthen);
  says("the page", pageGoes(), still);
  for (const box of found) {
    for (const part of [0, 0.5, 1]) {
      box.scrollTop = (box.scrollHeight - box.clientHeight) * part;
      says("the dock", dockAt(element), start);
    }
  }

  if (getComputedStyle(document.documentElement).overscrollBehaviorY !== "none") {
    wrong.push("can be pulled");
  }
  return wrong;
};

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
    paths.push("/accounts/claude-old", "/accounts/codex-ann");
    paths.push("/accounts/@orchard", "/accounts/cloudflare:one");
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
      if (path.startsWith("/harnesses")) {
        harnesses.set({ kind: "read", harnesses: [], offline: [] });
      }
      if (!short.has(path)) {
        await expect.poll(() => boxes(element).length, { message: path }).toBeGreaterThan(0);
      }

      wrong.push(...moves(element, start).map((what) => path + " " + what));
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

const middle = (one: Element) => {
  const { x, y, width, height } = one.getBoundingClientRect();
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
};

/** All of it stands on the screen over the keyboard (460 px), and a finger in its middle hits it. */
const reached = (one?: Element | null) => {
  if (!one) return "not there";

  const { left, top, right, bottom } = one.getBoundingClientRect();
  const { x, y } = middle(one);
  const hit = document.elementFromPoint(x, y);
  const inside = [top >= 0, left >= 0, right <= innerWidth, bottom <= 460].every(Boolean);
  return inside && one.contains(hit) ? "reached" : JSON.stringify({ top, bottom, x, y });
};

const press = async (one?: Element | null) => {
  if (!one) throw new Error("nothing to press");

  await finger("touchStart", [middle(one)]);
  await finger("touchEnd", []);
};

/** Takes a file as the daemon does. */
const upload: Link["upload"] = async (_agent, { fileName, mimeType, bytes }) => ({
  requestId: "r1",
  file: {
    type: "uploaded_file",
    id: fileName,
    fileName,
    mimeType,
    size: bytes.length,
    path: "/uploads/" + fileName,
  },
  error: null,
});

/** The first doer that did not start: its reason and its moves stand over the box. */
const blocked = firstSide(() => ({
  kind: "read",
  status: {
    state: "blocked",
    reason: {
      code: "launch_refused",
      message: "Paseo refused the launch: the model is not offered by this account.",
    },
    requestId: "r1",
    revision: 1,
    canRetry: true,
    canCancel: true,
    canRelease: false,
    since: "2026-12-25T07:00:00Z",
    stale: false,
  },
}));

/** A chat on a phone, its box with ten files and these words, and the keyboard up. */
async function withFiles(words: string, width: number, bar: boolean) {
  const sent: { text: unknown; files: unknown }[] = [];
  const sendAgentMessage = ([, text, how]: readonly unknown[]) => {
    const files: unknown = Reflect.get(Object(how), "attachments");
    sent.push({ text, files: Array.isArray(files) ? files.length : 0 });
    return true;
  };
  const { element } = await open("/m/mission/app", width, {
    upload,
    calls: { sendAgentMessage },
    ...(bar ? { firstDoer: blocked } : {}),
  });
  await expect
    .poll(() => element.querySelector("[data-composer] textarea"), { timeout: 10_000 })
    .not.toBeNull();

  const root = document.documentElement;
  onTestFinished(() => void root.style.removeProperty("--app-h"));
  root.style.setProperty("--app-h", "844px");

  const composer = the(element, "[data-composer]");
  const field = the(composer, "textarea");
  const picker = composer.querySelector<HTMLInputElement>("input[type=file]");
  if (!picker) throw new Error("no way to add a file");

  const carried = new DataTransfer();
  for (const at of Array.from({ length: 10 }, (_, one) => one + 1)) {
    const type = "application/pdf";
    carried.items.add(new File(["x"], "a-long-plan-name-" + at + ".pdf", { type }));
  }
  picker.files = carried.files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  const files = () => composer.querySelectorAll("[data-box-file=ready]").length;
  await expect.poll(files).toBe(10);

  await userEvent.fill(field, words);
  root.style.setProperty("--app-h", "460px");
  return { element, composer, field, files, sent, send: the(composer, "[aria-label='Send']") };
}

test.each([
  { width: 390, bar: false },
  { width: 390, bar: true },
  { width: 320, bar: true },
])(
  "ten files and a long text over the keyboard, $width px, a bar over the box: $bar: the words, Send and each file's way off can be reached",
  async ({ width, bar }) => {
    const words = Array.from({ length: 14 }, (_, at) => "Line " + (at + 1)).join("\n");
    const page = await withFiles(words, width, bar);
    const { element, composer, field, files, sent, send } = page;
    const over = () => [...element.querySelectorAll("[data-first-doer] button")];
    await expect.poll(() => over().length).toBe(bar ? 2 : 0);

    /** Send, the bar's moves, and at least one line of the words, inside their box. */
    const all = () => {
      const acts = the(composer, "[data-box-acts]").getBoundingClientRect();
      const text = field.getBoundingClientRect();
      const line = text.height >= 24 && text.bottom <= acts.top + 1 ? "reached" : "no line";
      return [line, ...[send, field, ...over()].map(reached)].filter((one) => one !== "reached");
    };
    await expect.poll(all).toEqual([]);
    expect(pageGoes()).toEqual(still);

    // the first file's way off, then the last one's, after a finger scrolled the files
    const offs = () => [...composer.querySelectorAll("[data-box-file] [aria-label$=' off']")];
    expect(reached(offs().at(0))).toBe("reached");
    await press(offs().at(0));
    await expect.poll(files).toBe(9);

    // a finger that starts on the files, and goes on over what stands above them
    const carries = the(composer, "[data-box-carries]");
    const foot = () => carries.getBoundingClientRect().bottom;
    for (let at = 0; at < 30 && reached(offs().at(-1)) !== "reached"; at++) {
      await swipe(Math.round(foot() - 6), 10, () => undefined);
    }
    // The swipe's glide can still move the list; wait for it to rest over five frames
    // while the last file's way off stays reached, so the browser does not use the tap
    // to stop the glide and drop the click.
    let last = carries.scrollTop;
    let same = 1;
    for (let frame = 0; frame < 120 && same < 5; frame++) {
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      const top = carries.scrollTop;
      same = Math.abs(top - last) < 0.5 ? same + 1 : 1;
      last = top;
    }
    if (same < 5) throw new Error("the files list did not come to rest");
    expect(reached(offs().at(-1))).toBe("reached");
    await press(offs().at(-1));
    await expect.poll(files).toBe(8);
    expect(all()).toEqual([]);

    await press(send);
    await expect.poll(() => sent).toEqual([{ text: words, files: 8 }]);
  },
);

test("the box with one line and no files keeps its height", async () => {
  const { element } = await open("/m/mission/app", 390);
  await expect
    .poll(() => element.querySelector("[data-composer] textarea"), { timeout: 10_000 })
    .not.toBeNull();

  // its line, its buttons and its own edges: the least height adds nothing to them
  const acts = the(element, "[data-box-acts]").getBoundingClientRect();
  const field = the(element, "[data-composer] textarea").getBoundingClientRect();
  expect(field.height).toBe(24);
  expect(Math.abs(acts.top - field.bottom)).toBeLessThan(1);
});
