import { afterEach, expect, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser/context";

import type { Login, LoginRoom } from "@/paseo/account-contract";

import { fakeBook, fakeLogin, openAccounts, sizes, type Accounts } from "./accounts-place";

import "@/style.css";

// When an account resets (the human, 12-26: "The current account of subscription doesn't show when they'll reset"):
// on its row at every level, and each limit on its page. Fake accounts only.

const hour = 60 * 60_000;

const from = (hours: number) => new Date(Date.now() + hours * hour).toISOString();

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { timeStyle: "short" });

const day = (iso: string) =>
  new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });

/** an account with this room, read that many minutes ago */
const account = (
  name: string,
  age: number,
  room: Partial<LoginRoom>,
  harness = "claude",
): Login => {
  const login = fakeLogin(harness, name, room.left ?? null, age);
  return { ...login, room: { ...login.room, ...room } };
};

const soon = from(3);

const later = from(75);

const limits = {
  left: 50,
  resetsAt: soon,
  of: "5 hours",
  windows: [
    { name: "5 hours", left: 50, resetsAt: soon },
    { name: "Week", left: 72, resetsAt: later },
    { name: "Week · Opus", left: 4, resetsAt: from(-1) },
  ],
};

const long = "a-person-with-a-very-long-name.and-more@a-long-company.example.com";

const book = () => {
  const made = fakeBook();
  if (made.kind !== "read") throw Error("no book");
  made.logins = [
    account("ann@example.com", 13, limits),
    account(long, 13, { left: 61, resetsAt: later, of: "Week" }),
    account("empty@example.com", 5, { left: 0, resetsAt: later, of: "Week" }),
    // reset since it was read
    account("passed@example.com", 40, { left: 30, resetsAt: from(-0.1), of: "5 hours" }),
    account("none@example.com", 3, { left: 64, resetsAt: "" }),
    account("ann@example.com", 1, { left: 88, resetsAt: soon, of: "5 hours" }, "codex"),
  ];
  return made;
};

const line = (row: HTMLElement) =>
  row.querySelector("[data-end]")?.previousElementSibling?.lastElementChild;

/** a row's small line and its number */
const parts = (row: HTMLElement) => [
  line(row)?.textContent,
  row.querySelector("[data-end] > span")?.textContent,
];

const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: "__shots__/" + name + ".png" });
};

/** each row's line is one line, and nothing goes past the edge */
function fits(one: Accounts) {
  for (const row of one.rows()) {
    expect(row.getBoundingClientRect().height).toBeLessThan(64);
  }
  expect(one.main().scrollWidth).toBeLessThanOrEqual(one.main().clientWidth);
}

afterEach(async () => {
  await cdp().send("Emulation.setLocaleOverride", {});
});

for (const [width, height] of sizes) {
  const locale = width === 390 ? "en-US" : "fr-FR";

  test("each row says when it resets, and how old the reading is — " + width, async () => {
    await page.viewport(width, height);
    await cdp().send("Emulation.setLocaleOverride", { locale });
    const one = await openAccounts({ book: book() });
    try {
      await one.atList();
      const said = (name: string) => parts(one.rowOf(name));

      expect(said("50% left")).toEqual(["Resets " + clock(soon) + " · 13 min ago", "50% left"]);
      expect(said(long)).toEqual(["Week resets " + day(later) + " · 13 min ago", "61% left"]);
      expect(said("empty@")).toEqual(["Back " + day(later) + ", " + clock(later), "0% left"]);
      expect(said("passed@")).toEqual(["40 min ago", "30% left"]);
      expect(said("none@")).toEqual(["3 min ago", "64% left"]);
      expect(said("88% left")[0]).toBe("Resets " + clock(soon) + " · 1 min ago");
      fits(one);
      await shot("reset-list-" + width);
    } finally {
      await one.close();
    }
  });

  test(
    "an account's page has each limit with its bar, what is left and its reset — " + width,
    async () => {
      await page.viewport(width, height);
      await cdp().send("Emulation.setLocaleOverride", { locale });
      const one = await openAccounts({ book: book() });
      try {
        await one.atList();
        await one.tap(one.rowOf("50% left"), "left");
        await expect.poll(() => one.main().textContent).toContain("Week · Opus");

        const row = (name: string) =>
          one
            .rows()
            .find((each) => each.querySelector("span.flex-1")?.firstChild?.textContent === name)!;
        expect(parts(row("5 hours"))).toEqual(["Resets " + clock(soon), "50% left"]);
        expect(parts(row("Week"))).toEqual([
          "Resets " + day(later) + ", " + clock(later),
          "72% left",
        ]);
        // it has reset since: neither its number nor a time is known
        expect(parts(row("Week · Opus"))).toEqual(["", "Not known"]);

        const bar = (name: string) => row(name).querySelector<HTMLElement>("[data-bar] > span");
        expect(bar("5 hours")?.style.width).toBe("50%");
        expect(bar("Week")?.checkVisibility({ visibilityProperty: true })).toBe(true);
        expect(bar("Week · Opus")?.checkVisibility({ visibilityProperty: true })).toBe(false);

        // the number is said once: the first row keeps only the age
        expect(line(one.rowOf("Claude"))?.textContent).toBe("13 min ago");
        expect(one.main().innerText.split("50% left")).toHaveLength(2);
        fits(one);
        await shot("reset-page-" + width);
      } finally {
        await one.close();
      }
    },
  );
}

test("a room kept from before limits were read still says its number and its reset on the page", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ book: book() });
  try {
    await one.atList();
    await one.tap(one.rowOf(long), "left");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe(long);
    expect(parts(one.rowOf("61% left"))[0]).toBe("Week resets " + day(later) + " · 13 min ago");
  } finally {
    await one.close();
  }
});
