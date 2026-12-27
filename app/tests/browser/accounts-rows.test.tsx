import { Outlet } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { addDraft } from "@/paseo/account-add";
import { readLogins } from "@/paseo/account-logins";

import { fakeBook, fakeGithub, openAccounts, sizes, type Accounts } from "./accounts-place";

import "@/style.css";

// Accounts is one list of rows (the human, 12-24: "hard to skim, touchbox weird"): each row is 56 px at least, the
// whole row is the target, a GitHub row is not one, and Back finds the list where it was.

/** every row: 56 px at least and under 64; the ends in one column */
function checkHeights(one: Accounts, width: number) {
  const all = one.rows();
  console.info(
    "row heights " + width,
    JSON.stringify(all.map((row) => Math.round(row.getBoundingClientRect().height))),
  );

  for (const row of all) {
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
    expect(row.getBoundingClientRect().height).toBeLessThan(64);
  }

  const ends = new Set(
    [...one.main().querySelectorAll("[data-end]")].map((end) =>
      Math.round(end.getBoundingClientRect().right),
    ),
  );
  expect(ends.size).toBe(1);
}

/** an account row is a link to its page, a GitHub login's too; a mission row names its lead's service */
function checkTargets(one: Accounts) {
  expect(one.rowOf("ann@example.com").tagName).toBe("A");
  expect(one.rowOf("40% left").getAttribute("href")).toBe("/accounts/codex-ann");
  expect(one.rowOf("Sign in again").getAttribute("href")).toBe("/accounts/claude-old");

  const github = one.rowOf("@orchard");
  expect(github.getAttribute("href")).toBe("/accounts/%40orchard");
  expect(github.querySelector(".lucide-chevron-right")).not.toBeNull();

  // words at the right ("Sign in again") stay on one line at 14 px, at the same right edge
  const words = one
    .rowOf("Sign in again")
    .querySelector<HTMLElement>("[data-end] .text-signal-text")!;
  expect(getComputedStyle(words).fontSize).toBe("14px");
  expect(words.getClientRects()).toHaveLength(1);
  expect(words.getBoundingClientRect().height).toBeLessThan(24);

  expect(one.rowOf("Orders").textContent).toContain("Claude");
  expect(one.main().querySelector(".lucide-circle-dot")).toBeNull();
}

/** a mission's name starts under its project's name, as an account's under its service's */
function checkInset(one: Accounts) {
  const nameAt = (row: HTMLElement) =>
    Math.round(row.querySelector("span.flex-1")!.getBoundingClientRect().left);
  expect(nameAt(one.rowOf("Orders"))).toBe(nameAt(one.rowOf("12% left")));

  const project = [...one.main().querySelectorAll("h3")].find(
    (h3) => h3.textContent === "mission",
  )!;
  const text = document.createRange();
  text.selectNodeContents(project.lastChild!);
  expect(nameAt(one.rowOf("Orders"))).toBe(Math.round(text.getBoundingClientRect().left));
}

test("every Accounts row is one whole target of 56 px at least, at 390 and 1400, dark and light", async () => {
  const one = await openAccounts();

  try {
    for (const theme of ["dark", "light"] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");

      for (const [width, height] of sizes) {
        await page.viewport(width, height);
        await one.atList();
        expect(one.element.scrollWidth).toBeLessThanOrEqual(width);

        checkHeights(one, width);
        checkTargets(one);
        checkInset(one);
      }
    }

    expect(one.probed.count).toBe(0);
  } finally {
    await one.close();
  }
});

/** the list, one account and More, in the theme and width now */
async function shoot(one: Accounts, name: string) {
  one.scroller().scrollTop = 0;
  await document.fonts.ready;
  await page.screenshot({ path: "../../.shots/accounts-rows-" + name + ".png" });

  for (const to of ["/accounts/claude-work", "/accounts/manage"]) {
    await one.router.navigate({ href: to });
    await expect
      .poll(() => one.main().querySelector("[data-one-account], [data-more]"))
      .not.toBeNull();
    await expect.poll(() => one.main().textContent).not.toContain("Loading");
    const what = to === "/accounts/manage" ? "more" : "one";
    await page.screenshot({ path: "../../.shots/final-" + what + "-" + name + ".png" });
  }

  await one.router.navigate({ to: "/accounts" });
  await one.atList();
}

test.skipIf(!import.meta.env.VITE_SHOT)("pictures of the list, one account and More", async () => {
  const one = await openAccounts();

  try {
    for (const theme of ["dark", "light"] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");

      for (const [width, height] of sizes) {
        await page.viewport(width, height);
        await one.atList();
        await shoot(one, theme + "-" + width);
      }
    }
  } finally {
    await one.close();
  }
});

/** the fake book with three token logins that went from the servers' answers, and one whose server the probes missed */
function bookWithKept() {
  const book = fakeBook();
  const room = {
    left: 62,
    resetsAt: "",
    source: "probe" as const,
    at: new Date(Date.now() - 180 * 60_000).toISOString(),
  };
  const kept = [
    {
      key: "tok:0123456789ab",
      name: "Night",
      room: { ...room, missed: { kind: "silent" as const, servers: "Harbor" } },
    },
    {
      key: "tok:ba9876543210",
      name: "Day",
      room: { ...room, left: 4, missed: { kind: "nowhere" as const } },
    },
    {
      key: "tok:222222222222",
      name: "Refused",
      room: { ...room, failed: { why: "request failed: status 403", at: room.at } },
    },
  ];
  const [ann, ...rest] = book.logins;
  if (!ann) throw new Error("missing fixture");

  const missed = { kind: "silent" as const, servers: "Loft" };
  return { ...book, kept, logins: [{ ...ann, room: { ...ann.room, missed } }, ...rest] };
}

test("a login with no new number keeps its last one with its age and says why, at 390 and 1400", async () => {
  const one = await openAccounts({ book: bookWithKept() });

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atList();
      expect(one.element.scrollWidth).toBeLessThanOrEqual(width);
      for (const name of ["Night", "Day", "12% left"]) {
        const { height: tall } = one.rowOf(name).getBoundingClientRect();
        expect(tall).toBeGreaterThanOrEqual(56);
        expect(tall).toBeLessThan(64);
      }

      const said = (name: string) => one.rowOf(name).textContent;
      expect(said("Night")).toBe("Night3 h ago · Harbor did not answer62% left");
      expect(said("Day")).toBe("Day3 h ago · Token on no machine4% left");
      // a refused login keeps the words it has
      expect(said("Refused")).toBe("Refused3 h ago62% leftSign in again");
      expect(said("12% left")).toBe("ann@example.com8 min ago · Loft did not answer12% left");

      // the one still on a server opens its page; the others have none, so they are no target
      expect(one.rowOf("12% left").tagName).toBe("A");
      expect(one.rowOf("Night").tagName).toBe("DIV");
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/accounts-kept-${width}.png` });
      }
    }
  } finally {
    await one.close();
  }
});

/** the title line: Read again and Add, 44 px on either screen; each does what it names */
async function checkTitleLine(one: Accounts) {
  const read = one.main().querySelector<HTMLElement>('button[aria-label="Read again"]')!;
  const add = one.main().querySelector<HTMLElement>('button[aria-label="Add"]')!;
  for (const button of [read, add]) {
    const box = button.getBoundingClientRect();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }

  const github = one.loginsNow.github;
  one.loginsNow.github = [...github, fakeGithub("@pear")];
  await one.tap(read, "left");
  await expect.poll(() => one.main().textContent).toContain("@pear");

  one.loginsNow.github = github;
  await one.tap(read, "right");
  await expect.poll(() => one.main().textContent).not.toContain("@pear");

  await one.tap(add, "left");
  await expect.poll(() => document.querySelector("[data-add-dialog]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-add-dialog]")).toBeNull();
}

/** one account's page as the list says it: its room, where it is signed in, its actions */
async function checkAnnPage(one: Accounts) {
  await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("ann@example.com");
  expect(one.main().textContent).toContain("12% left");
  expect(one.main().querySelector("[data-place]")).not.toBeNull();
  expect(one.main().textContent).toContain("Pause");
  expect(one.main().querySelector("[data-accounts-tab]")).toBeNull();
}

/** a tap at one edge of a mission row, a signed-out row and an account row opens what the row names */
async function checkEdge(one: Accounts, where: "left" | "right" | "top" | "bottom") {
  await one.tap(one.rowOf("Orders"), where);
  await expect.poll(one.at).toBe("/accounts/mission/Orders");
  await expect.poll(() => one.main().textContent).toContain("Bun");
  await one.tap(one.main().querySelector<HTMLElement>('a[aria-label="Back to accounts"]')!, "left");
  await one.atList();

  await one.tap(one.rowOf("Sign in again"), where);
  await expect.poll(one.at).toBe("/accounts/claude-old");
  await one.router.navigate({ to: "/accounts" });
  await one.atList();

  await one.tap(one.rowOf("12% left"), where);
  await expect.poll(one.at).toBe("/accounts/claude-ann");
  if (where === "left") await checkAnnPage(one);

  one.router.history.back();
  await one.atList();
}

test("the title line and a tap at each edge of a row, at 390 and 1400", async () => {
  const one = await openAccounts();
  document.documentElement.classList.add("dark");

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atList();
      await checkTitleLine(one);

      for (const where of ["left", "right", "top", "bottom"] as const) await checkEdge(one, where);
    }
  } finally {
    await one.close();
  }
});

/** only the list's card and row: every row 56 px at least, none wider than the title line, no help lines */
function checkCards(one: Accounts) {
  const column = one.main().querySelector("h1")!.parentElement!.getBoundingClientRect();
  for (const row of one.rows()) {
    const box = row.getBoundingClientRect();
    expect(box.height).toBeGreaterThanOrEqual(56);
    expect(box.left).toBeGreaterThanOrEqual(column.left - 1);
    expect(box.right).toBeLessThanOrEqual(column.right + 1);
  }

  expect(one.main().textContent).not.toMatch(
    /How it works|Where this login|No lead runs|Sign in again/,
  );
  expect(one.main().textContent).toContain("Signed in on");
  expect(one.main().querySelector("[data-main-action]")).toBeNull();
}

/** a lead count shows only beside the lead rows it counts (the old page said "1 lead" beside "No lead runs on it") */
function checkLeadCount(one: Accounts) {
  const leadRows = one.main().querySelectorAll('a[href^="/agents/"], a[href^="/hosts/"]').length;
  if (!leadRows) expect(one.main().textContent).not.toMatch(/\d+ leads?/);
}

/** each action is a whole row: a tap anywhere on it opens its dialog */
async function checkActions(one: Accounts) {
  await one.tap(one.rowOf("Move work here"), "left");
  await expect.poll(() => one.dialog()?.textContent).toContain("Move work to");
  await one.shut();

  await one.tap(one.rowOf("Pause"), "right");
  await expect.poll(() => one.dialog()?.textContent).toContain("Pause");
  await one.shut();

  await one.tap(one.rowOf("Remove"), "top");
  await expect.poll(() => one.dialog()?.textContent).toContain("Remove");
  await one.shut();

  await one.tap(one.rowOf("Defaults"), "bottom");
  await expect
    .poll(() => one.main().querySelector("[data-defaults-of]")?.checkVisibility())
    .toBe(true);
}

/** an account whose room reads asks no sign-in; a failed one opens the sign-in dialog directly */
async function checkSignIn(one: Accounts) {
  await one.atAccount("claude-ann", "ann@example.com");
  expect(one.main().textContent).not.toContain("Sign in again");

  await one.atAccount("claude-old", "old@example.com");
  const signIn = [...one.main().querySelectorAll<HTMLElement>("button[data-row]")].find(
    (row) => row.textContent === "Sign in again",
  )!;
  await one.tap(signIn, "bottom");
  await expect.poll(() => document.querySelector("[data-pair]")).not.toBeNull();
  await one.shut();

  await page.elementLocator(one.main().querySelector<HTMLElement>("[data-place-menu]")!).click();
  await expect.poll(() => document.querySelector("[data-place-sheet]")).not.toBeNull();
  await one.shut();
}

test("one account's page is the list's card and row, at 390 and 1400", async () => {
  const one = await openAccounts();
  document.documentElement.classList.add("dark");

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atAccount("claude-work", "work@example.com");
      await expect.poll(() => one.main().textContent).toContain("Move work here");

      checkCards(one);
      checkLeadCount(one);
      await checkActions(one);
      await checkSignIn(one);
    }

    expect(one.probed.count).toBe(0);
  } finally {
    await one.close();
  }
});

/** a tap on a GitHub login opens its page; Enter on a row opens it */
async function checkKeys(one: Accounts) {
  await one.tap(one.rowOf("@orchard"), "left");
  await expect.poll(one.at).toBe("/accounts/%40orchard");
  one.router.history.back();
  await one.atList();

  one.rowOf("Stock").focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(one.at).toBe("/accounts/mission/Stock");
  one.router.history.back();
  await one.atList();
}

/** Back, by the arrow or by the browser, finds the list where it was */
async function checkBack(one: Accounts, width: number) {
  const box = one.scroller();
  // A late overview answer lands between moving the list and the browser's scroll event.
  const held = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  one.loginsNow.follow = async (send) => {
    asked.resolve();
    await held.promise;
    send({ book: { ...one.loginsNow.book }, done: true });
  };
  const read = one.tab.run(readLogins, { input: { overview: true } });
  await asked.promise;
  // the row it taps shows: a tap on one that does not would scroll the list first
  one.rowOf("Labels").scrollIntoView({ block: "center" });
  const top = box.scrollTop;
  held.resolve();
  await read;
  delete one.loginsNow.follow;
  expect(top).toBeGreaterThan(0);
  expect(box.scrollTop).toBe(top);

  const started = performance.now();
  await page.elementLocator(one.rowOf("Labels")).click();
  await expect.poll(() => one.main().textContent).toContain("Bun");
  console.info("mission shown in ms " + width, Math.round(performance.now() - started));

  await page
    .elementLocator(one.main().querySelector<HTMLElement>('a[aria-label="Back to accounts"]')!)
    .click();
  await one.atList();
  await expect.poll(() => one.scroller().scrollTop).toBe(top);

  await page.elementLocator(one.rowOf("Labels")).click();
  await expect.poll(one.at).toBe("/accounts/mission/Labels");
  one.router.history.back();
  await one.atList();
  await expect.poll(() => one.scroller().scrollTop).toBe(top);
  one.scroller().scrollTop = 0;
}

test("Enter opens a row and Back finds the list where it was, at 390 and 1400", async () => {
  const one = await openAccounts();
  document.documentElement.classList.add("dark");

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atList();
      await checkKeys(one);
      await checkBack(one, width);
    }
  } finally {
    await one.close();
  }
});

// The loading place and the loaded page put the title in the same place: the page does not jump when it comes.
test("Accounts draws its title in the same place while it loads and once it has loaded", async () => {
  document.documentElement.dataset.onePlace = "1";

  const { routeTree } = await import("@/routes");
  const { openMission } = await import("./mission-screen");
  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <main className="flex h-dvh flex-col">
        <Outlet />
      </main>
    ),
  });

  const { loginsNow } = await import("./paseo-side");
  const { wait } = loginsNow;
  try {
    for (const [width, height] of [
      [390, 844],
      [1400, 900],
    ] as const) {
      await page.viewport(width, height);

      const held = Promise.withResolvers<void>();
      loginsNow.wait = () => held.promise;
      const { element, close } = await openMission("/accounts", { missions: [] });
      const place = () => {
        const one = element.querySelector("h1")?.getBoundingClientRect();
        return one ? [one.left, one.top, one.height].map(Math.round) : [];
      };

      try {
        await expect
          .poll(() => element.querySelector("[role=status]")?.textContent)
          .toBe("Loading accounts…");
        const loading = place();
        held.resolve();
        await expect.poll(() => element.textContent).toContain("Projects");
        expect(place()).toEqual(loading);
      } finally {
        loginsNow.wait = wait;
        await close();
      }
    }
  } finally {
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
});

test("on a low screen, Back finds the list where it was though it is short while it loads", async () => {
  await page.viewport(390, 560);
  const one = await openAccounts();

  try {
    await one.atList();
    await checkBack(one, 390);
  } finally {
    await one.close();
  }
});

test("each service one can add to ends in Add an account, which opens the add for that service, at 390 and 1400", async () => {
  const one = await openAccounts();
  const step = () => one.dialog()?.dataset.step;
  const picked = () => one.tab.resolve(addDraft).harness;

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atList();

      const last = [...one.main().querySelectorAll("section:has(h2) ul")].map(
        (list) => list.querySelector("li:last-child")?.textContent,
      );
      expect(last.slice(0, 3)).toEqual([
        "Add an account for Claude",
        "Add an account for Codex",
        "Add an account for GitHub",
      ]);
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/add-row-${width}.png` });
      }

      for (const [name, harness] of [
        ["Codex", "codex"],
        ["Claude", "claude"],
      ] as const) {
        const row = one.rowOf("Add an account for " + name);
        expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
        await one.tap(row, "left");

        // the service is known: it opens at the next step
        await expect.poll(step).toBe("1");
        expect(picked()).toBe(harness);
        await one.shut();
      }

      // GitHub's opens its own sign-in, not the steps of an AI account
      const github = one.rowOf("Add an account for GitHub");
      expect(github.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
      await one.tap(github, "left");
      await expect.poll(() => one.dialog()?.textContent).toContain("Add a GitHub account");
      await one.shut();

      // the "+" stays: it asks for the service first
      await page.elementLocator(one.main().querySelector("[data-add-account]")!).click();
      await expect.poll(step).toBe("0");
      await one.shut();
      expect(one.at()).toBe("/accounts");
    }
  } finally {
    await one.close();
  }
});
