import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import type { LoginBook } from "@/paseo/account-contract";

import { fakeBook, openAccounts, type Accounts } from "./accounts-place";

import "@/style.css";

// An account row's menu while the read behind it is slow, short of a server, or lost (seen on a phone, 12-25: the menu
// had only "Open" after 20 s, and said nothing). The list and the menu read two books: only the menu's is slow here.

/** what the server answers when Loft did not answer it in time: a read, with none of Loft's accounts */
const short: LoginBook = {
  ...fakeBook(),
  logins: [],
  servers: [{ server: "home", name: "Loft", note: "no answer in 5 s" }],
};

const menu = () => document.querySelector<HTMLElement>('[role="menu"]:not([data-closed])');
const items = () => [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
const actions = () => items().filter((one) => !one.hasAttribute("data-menu-wait"));
const words = () => actions().map((one) => one.textContent);

/** the actions that take a tap */
const on = () =>
  actions()
    .filter((one) => one.getAttribute("aria-disabled") !== "true")
    .map((one) => one.textContent);

/** the line that says what the menu waits for */
const waits = () => menu()?.querySelector<HTMLElement>("[data-menu-wait]");

/** where each action is on the screen */
const places = () =>
  actions().map((one) => [one.textContent, Math.round(one.getBoundingClientRect().top)]);

const hold = async (one: Accounts, row: string) =>
  page.elementLocator(one.rowOf(row)).click({ button: "right" });

const shut = async () => {
  await userEvent.keyboard("{Escape}");
  await expect.poll(menu).toBeNull();
};

const again = async () => {
  const line = waits();
  if (!line) throw Error("no line to try again");
  await page.elementLocator(line).click();
};

const all = ["Open", "Move work here", "Pause", "Remove"];

const sizes = [
  [390, 844],
  [1280, 800],
  // a short window: the menu has no room under the finger
  [390, 300],
] as const;

test("a server that answers late: the menu shows its actions at once, says what it waits for, and tries again; no row moves", async () => {
  const one = await openAccounts();

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atList();
      one.rowOf("83% left").scrollIntoView({ block: "center" });

      let gate = Promise.withResolvers<void>();
      one.loginsNow.managed = short;
      one.loginsNow.wait = () => gate.promise;
      await hold(one, "83% left");
      await expect.poll(words).toEqual(all);
      // a read before this one may have told the menu what it can do: this one is short
      gate.resolve();
      await expect.poll(on).toEqual(["Open"]);
      await expect.poll(() => waits()?.textContent).toBe("Loft did not answer.Try again");
      const at = places();
      const inView = () => {
        const box = waits()?.getBoundingClientRect();
        return box ? box.top >= 0 && box.bottom <= height : null;
      };
      expect(inView()).toBe(true);
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/menu-late-${width}-${height}.png` });
      }

      // again, and the server answers: the line goes, the actions work, each where it was
      gate = Promise.withResolvers<void>();
      one.loginsNow.managed = fakeBook();
      await again();
      await expect.poll(() => waits()?.textContent).toContain("Loading…");
      expect(inView()).toBe(true);
      expect(places()).toEqual(at);
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/menu-waits-${width}-${height}.png` });
      }

      gate.resolve();
      await expect.poll(on).toEqual(all);
      expect(waits()).toBeNull();
      expect(places()).toEqual(at);
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/menu-ready-${width}-${height}.png` });
      }
      await shut();
    }
  } finally {
    one.loginsNow.wait = async () => undefined;
    await one.close();
  }
});

test("a server that never answers: the menu says so, and a second read gives the actions", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts();
  // only as the test ends, so its scope can close
  const never = Promise.withResolvers<void>();

  try {
    await one.atList();
    one.loginsNow.wait = () => never.promise;
    await hold(one, "83% left");
    await expect.poll(words).toEqual(all);
    expect(on()).toEqual(["Open"]);
    await expect.poll(() => waits()?.textContent).toContain("Loading…");
    await expect
      .poll(() => waits()?.textContent, { timeout: 12_000 })
      .toBe("No answer yet.Try again");

    one.loginsNow.wait = async () => undefined;
    await again();
    await expect.poll(on).toEqual(all);
    await shut();
  } finally {
    never.resolve();
    one.loginsNow.wait = async () => undefined;
    await one.close();
  }
});
