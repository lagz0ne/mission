import { operation } from "@tinkered/core";
import { expect, test } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import type { LoginBook } from "@/paseo/account-contract";
import { retireDraft } from "@/paseo/account-retire";

import { fakeBook, openAccounts, sizes, type Accounts } from "./accounts-place";
import { enginesChanges, enginesDown } from "./paseo-side";

import "@/style.css";

// An account row's options on a right click, a hold and Shift+F10 (the human, 12-24: "better to hold and also right
// click to show options"). The list and the dialogs read two books: here, as on the real server, under other keys.

/** the list's book: the account that can take work under its place's key, and a login that is on no machine */
function listBook(): LoginBook {
  const book = fakeBook();
  const room = {
    left: 62,
    resetsAt: "",
    source: "probe" as const,
    at: new Date().toISOString(),
    missed: { kind: "nowhere" as const },
  };
  return {
    ...book,
    logins: book.logins.map((one) =>
      one.key === "claude-work" ? { ...one, key: "home/claude-work" } : one,
    ),
    kept: [{ key: "tok:0123456789ab", name: "Night", room }],
  };
}

const openList = () => openAccounts({ book: listBook(), managed: fakeBook() });

const menu = () => document.querySelector<HTMLElement>('[role="menu"]:not([data-closed])');
const items = () => [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
const words = () => items().map((one) => one.textContent);

/** the options that take a tap */
const on = () =>
  items()
    .filter((one) => one.getAttribute("aria-disabled") !== "true")
    .map((one) => one.textContent);

const item = (word: string) => {
  const found = items().find((one) => one.textContent === word);
  if (!found) throw Error("no option " + word);
  return page.elementLocator(found);
};

const rightClick = async (one: Accounts, row: string) =>
  page.elementLocator(one.rowOf(row)).click({ button: "right" });

const shut = async () => {
  await userEvent.keyboard("{Escape}");
  await expect.poll(menu).toBeNull();
};

/** each row, and what its menu offers: what its account's page does */
const offered = [
  ["83% left", ["Open", "Move work here", "Pause", "Remove"]],
  ["12% left", ["Open", "Pause", "Remove"]],
  ["Sign in again", ["Open", "Pause", "Remove"]],
  ["40% left", ["Open", "Pause", "Remove"]],
] as const;

/** whether the open dialog is past its first step, or shows a change */
const begun = (one: Accounts) => {
  const { step = "0" } = one.dialog()?.dataset ?? {};
  return step !== "0" || Boolean(one.dialog()?.querySelector("[data-change]"));
};

test("a right click on an account row shows what works on it, each action with its dialog, at 390 and 1400", async () => {
  const one = await openList();

  try {
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      await one.atList();

      for (const [row, expected] of offered) {
        await rightClick(one, row);
        await expect.poll(words).toEqual(expected);
        expect(one.at()).toBe("/accounts");

        const box = menu()!.getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        if (import.meta.env.VITE_SHOT && row === "83% left") {
          await page.screenshot({ path: `../../.shots/row-menu-${width}.png` });
        }
        await shut();
      }

      // each opens its dialog at the first step, on this account: nothing changes before its confirm step
      for (const [word, title] of [
        ["Move work here", "Move work to work@example.com"],
        ["Pause", "Pause work@example.com"],
        ["Remove", "Remove work@example.com"],
      ] as const) {
        await rightClick(one, "83% left");
        await expect.poll(words).toContain(word);

        await item(word).click();
        await expect.poll(() => one.dialog()?.textContent).toContain(title);
        expect(begun(one)).toBe(false);
        await one.shut();
        expect(one.at()).toBe("/accounts");
      }

      await rightClick(one, "83% left");
      await item("Open").click();
      await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("work@example.com");
      one.router.history.back();
      await one.atList();

      // no page and no action behind these: no menu
      for (const row of ["@orchard", "Night"]) {
        await rightClick(one, row);
        expect(menu()).toBeNull();
      }
    }

    expect(one.probed.count).toBe(0);
  } finally {
    await one.close();
  }
});

test("the menu opens at once; its actions work when the accounts are read, and it says so when they can't be read", async () => {
  const one = await openList();
  const { wait } = one.loginsNow;

  try {
    await one.atList();
    const gate = Promise.withResolvers<void>();
    one.loginsNow.wait = () => gate.promise;
    await rightClick(one, "83% left");
    await expect.poll(words).toEqual(["Open", "Move work here", "Pause", "Remove", "Loading…"]);
    expect(on()).toEqual(["Open"]);

    gate.resolve();
    await expect.poll(on).toEqual(["Open", "Move work here", "Pause", "Remove"]);
    expect(menu()?.textContent).not.toContain("Loading…");
    await shut();

    one.loginsNow.wait = () => Promise.reject(Error("out of reach"));
    await rightClick(one, "83% left");
    await expect.poll(on).toEqual(["Open", "Couldn’t read accounts.Try again"]);
    await shut();
  } finally {
    one.loginsNow.wait = wait;
    await one.close();
  }
});

test("Shift+F10 on a row shows its options; Escape gives the row its focus back, Enter still opens it", async () => {
  const one = await openList();

  try {
    await one.atList();
    const row = one.rowOf("12% left");
    row.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect.poll(words).toEqual(["Open", "Pause", "Remove"]);
    await shut();
    await expect.poll(() => document.activeElement === one.rowOf("12% left")).toBe(true);

    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect.poll(words).toEqual(["Open", "Pause", "Remove"]);
    // the arrow goes to the last, then one up is Pause
    await userEvent.keyboard("{End}{ArrowUp}{Enter}");
    await expect.poll(() => one.dialog()?.textContent).toContain("Pause ann@example.com");
    await one.shut();

    one.rowOf("12% left").focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(one.at).toBe("/accounts/claude-ann");
  } finally {
    await one.close();
  }
});

test("a server's own sign-in: Remove says why it cannot, with Pause beside it, from the menu and its page", async () => {
  await page.viewport(390, 844);
  const one = await openList();
  const said = () => one.dialog()?.querySelector("[data-own-login]")?.textContent;

  try {
    await one.atList();
    await rightClick(one, "40% left");
    await expect.poll(words).toContain("Remove");
    await item("Remove").click();
    await expect
      .poll(said)
      .toBe("This is Loft’s own Codex sign-in. Pause it here, or sign out on Loft.");
    await one.shut();

    await one.tap(one.rowOf("12% left"), "left");
    await expect.poll(one.at).toBe("/accounts/claude-ann");
    await expect.poll(() => one.main().textContent).toContain("Remove");
    await one.tap(one.rowOf("Remove"), "top");
    await expect
      .poll(said)
      .toBe("This is Loft’s own Claude sign-in. Pause it here, or sign out on Loft.");
    if (import.meta.env.VITE_SHOT) {
      await Promise.all(
        one
          .dialog()
          ?.getAnimations()
          .map((it) => it.finished) ?? [],
      );
      await page.screenshot({ path: "../../.shots/own-login-390.png" });
    }

    await press(one, "data-pause-own");
    await expect.poll(() => one.dialog()?.textContent).toContain("Pause ann@example.com");
    expect(said()).toBeUndefined();
    await one.shut();
  } finally {
    await one.close();
  }
});

/** Remove's last step, done: the server took the account off (account-retire.test.tsx has the steps before it) */
const removed = operation({
  label: "test.menu.removed",
  depends: { draft: retireDraft.controller },
  run: ({ draft }) => {
    const server = "home";
    const change = { server, serverName: "Loft", provider: "claude-work", state: "done" as const };
    draft.set({ ...draft.get(), began: true, changes: [{ ...change, said: "Removed." }] });
  },
});

test("an account removed from its row's menu leaves the list, and the dialog keeps its last step", async () => {
  const one = await openList();

  try {
    await one.atList();
    await rightClick(one, "83% left");
    await expect.poll(words).toContain("Remove");
    await item("Remove").click();
    await expect.poll(() => one.dialog()?.textContent).toContain("Remove work@example.com");
    // opened, and nothing changed: the list is not read again
    const { reads, book } = one.loginsNow;
    await new Promise((done) => setTimeout(done, 200));
    expect(one.loginsNow.reads).toBe(reads);

    one.loginsNow.book = {
      ...book,
      logins: book.logins.filter((it) => it.name !== "work@example.com"),
    };
    await one.tab.run(removed);
    await expect.poll(() => one.main().textContent).not.toContain("work@example.com");
    expect(one.loginsNow.reads).toBe(reads + 1);
    expect(one.dialog()?.querySelector("[data-change-state='done']")).not.toBeNull();
    await one.shut();
  } finally {
    await one.close();
  }
});

/**
 * A daemon with the account the test server's rolling holds ("work", after "claude"), on from /accounts: a pause or a
 * move is written to its config and its agents, in memory.
 */
function daemonWithWork() {
  const providers: Record<string, { extends: string; enabled?: boolean }> = {
    claude: { extends: "claude" },
    work: { extends: "claude" },
  };
  const agents = [
    { id: "chat-1", provider: "claude", status: "idle", title: "Notes", labels: {} as object },
  ];
  const calls: Record<string, (args: readonly unknown[]) => unknown> = {
    getLastServerInfoMessage: () => ({ serverId: "home" }),
    getDaemonConfig: () => ({ config: { providers: structuredClone(providers) } }),
    patchDaemonConfig: ([patch]) => {
      const { providers: sets } = z
        .object({ providers: z.record(z.string(), z.object({ enabled: z.boolean() })) })
        .parse(patch);
      for (const [id, set] of Object.entries(sets)) {
        providers[id] = { extends: "claude", ...providers[id], ...set };
      }
      return {};
    },
    getProvidersSnapshot: () => ({
      entries: Object.entries(providers).map(([provider, set]) => ({
        provider,
        label: provider,
        status: "ready",
        enabled: set.enabled ?? true,
        source: "custom",
        models: [{ id: "opus", label: "Opus" }],
      })),
    }),
    fetchAgents: () => ({
      entries: agents.map((agent) => ({ agent: { ...agent } })),
      pageInfo: { nextCursor: null },
    }),
  };

  const book = fakeBook();
  const logins = book.logins.map((one) =>
    one.key === "claude-work"
      ? { ...one, places: one.places.map((at) => ({ ...at, provider: "work" })) }
      : one,
  );
  return { providers, agents, calls, book: { ...book, logins } };
}

/** a tap on the dialog's button of this mark, once it takes one */
const press = async (one: Accounts, mark: string) => {
  const button = () => one.dialog()?.querySelector<HTMLElement>("[" + mark + "]:not([disabled])");
  await expect.poll(button).toBeTruthy();
  await page.elementLocator(button()!).click();
};

/** Pause from the row's menu to its end, from the list alone: no account's page was open */
const pauseWork = async (one: Accounts) => {
  await one.atList();
  await rightClick(one, "83% left");
  await expect.poll(words).toContain("Pause");
  await item("Pause").click();

  await press(one, "data-hand-over");
  await expect.poll(() => one.dialog()?.querySelector("[data-change-state='done']")).not.toBeNull();
};

test("an account paused from the list leaves the rolling too, with no account's page opened before", async () => {
  const daemon = daemonWithWork();
  const one = await openAccounts({ book: daemon.book, calls: daemon.calls });
  const before = enginesChanges.length;

  try {
    await pauseWork(one);
    expect(daemon.providers.work?.enabled).toBe(false);

    await expect.poll(() => enginesChanges.length).toBe(before + 1);
    expect(enginesChanges.at(-1)?.rotation?.accounts).toEqual(["claude"]);
    expect(one.dialog()?.querySelector("[data-rolled-why]")).toBeNull();
    await one.shut();
  } finally {
    await one.close();
  }
});

test("the defaults can't be read: a pause from the list says that the rolling may still name the account", async () => {
  const daemon = daemonWithWork();
  const one = await openAccounts({ book: daemon.book, calls: daemon.calls });
  const before = enginesChanges.length;
  enginesDown.now = true;

  try {
    await pauseWork(one);

    await expect
      .poll(() => one.dialog()?.querySelector("[data-rolled-why]")?.textContent)
      .toBe("Not taken out of rolling: Couldn’t read the defaults. Check New leads, under More.");
    expect(enginesChanges).toHaveLength(before);
    await one.shut();
  } finally {
    enginesDown.now = false;
    await one.close();
  }
});

test("Move work here from the list can also put the account first in the rolling", async () => {
  const daemon = daemonWithWork();
  const one = await openAccounts({ book: daemon.book, calls: daemon.calls });

  try {
    await one.atList();
    await rightClick(one, "83% left");
    await expect.poll(words).toContain("Move work here");
    await item("Move work here").click();
    await press(one, "data-tick-all");
    await press(one, "data-next");
    await press(one, "data-move-first");
    await press(one, "data-move-them");

    // the rolling is asked after the moves, whatever they said (account-move.test.tsx has the moves)
    await expect.poll(() => enginesChanges.at(-1)?.rotation?.accounts).toEqual(["work", "claude"]);
    expect(one.dialog()?.querySelector("[data-rolled-why]")).toBeNull();
    await one.shut();
  } finally {
    await one.close();
  }
});

test("a hold on a phone shows the options and does not open the row; a tap does, and a scroll shows none", async () => {
  await page.viewport(390, 844);
  const one = await openList();
  const input = cdp();
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: { x: number; y: number }) =>
    input.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
  const middle = () => {
    const box = one.rowOf("83% left").getBoundingClientRect();
    return { x: Math.round(box.left + 90), y: Math.round(box.top + box.height / 2) };
  };

  try {
    await one.atList();
    const at = middle();
    await touch("touchStart", at);
    await expect.poll(words).toEqual(["Open", "Move work here", "Pause", "Remove"]);
    await touch("touchEnd");
    await new Promise((done) => setTimeout(done, 400));
    // iOS sends the row a click as the finger lifts
    one.rowOf("83% left").click();
    expect(one.at()).toBe("/accounts");
    expect(menu()).not.toBeNull();
    await shut();

    // a finger that moves before the hold scrolls
    await touch("touchStart", at);
    await touch("touchMove", { x: at.x, y: at.y - 30 });
    await touch("touchMove", { x: at.x, y: at.y - 60 });
    await new Promise((done) => setTimeout(done, 700));
    expect(menu()).toBeNull();
    await touch("touchEnd");
    expect(one.at()).toBe("/accounts");

    const now = middle();
    await touch("touchStart", now);
    await touch("touchEnd");
    await expect.poll(one.at).toBe("/accounts/home%2Fclaude-work");
  } finally {
    await one.close();
  }
});
