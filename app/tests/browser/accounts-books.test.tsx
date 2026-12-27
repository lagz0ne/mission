import { expect, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser/context";

import type { Login, LoginBook, LoginPlace } from "@/paseo/account-contract";
import { moveDraft, runMove, tickMove } from "@/paseo/account-move";
import { retireDraft, runRetire } from "@/paseo/account-retire";

import { openAccounts, sizes, type Accounts } from "./accounts-place";
import { enginesChanges, firstRolling } from "./paseo-side";

import "@/style.css";

// The list reads the overview book; one account's page and More read the management book. The real server gives two
// books that differ (a review of fc39a399): the overview names a home account <server>/<profile> and leaves out some
// accounts, the management book names it sub:<hash>. Each test here fakes two such books.

const at = "2026-12-21T12:00:00.000Z";
const none = { left: null, resetsAt: "", source: "none", at } as const;

function place(server: string, provider: string, more: Partial<LoginPlace> = {}): LoginPlace {
  return {
    server,
    serverName: server === "home" ? "Home" : "Box A",
    provider,
    enabled: true,
    signedIn: null,
    leads: 0,
    chats: 0,
    ...more,
  };
}

function login(key: string, name: string, places: LoginPlace[]): Login {
  return {
    key,
    name,
    harness: "claude",
    kind: "subscription",
    status: "notchecked",
    room: none,
    places,
  };
}

const servers = [
  { server: "home", name: "Home", note: "" },
  { server: "srv_a", name: "Box A", note: "" },
];

/** the overview: the home account by its place, signed in or out */
function overview(signedIn: boolean | null = null): LoginBook {
  return {
    kind: "read",
    home: "home",
    logins: [
      login("home/claude", "ann@example.com", [
        place("home", "claude", { signedIn, chats: 1, signInLabel: "ann@example.com" }),
      ]),
    ],
    servers,
    note: "",
  };
}

/** the management book: the home account by its hash, and two accounts on Box A the overview leaves out */
function management(work: Partial<LoginPlace> = {}): LoginBook {
  return {
    kind: "read",
    home: "home",
    logins: [
      {
        ...login("sub:e5841e736e85", "Claude", [
          place("home", "claude", { signedIn: true, chats: 1 }),
        ]),
        status: "ready",
        room: { left: 90, resetsAt: "", source: "usage", at },
      },
      login("srv_a/claude", "Claude on A", [place("srv_a", "claude")]),
      login("srv_a/work", "Work", [place("srv_a", "work", { leads: 1, chats: 1, ...work })]),
    ],
    servers,
    note: "",
  };
}

/** the keys of a page's account rows; a GitHub login is in no book */
function accountLinks(one: Accounts) {
  return [...one.main().querySelectorAll<HTMLAnchorElement>("a[data-row]")]
    .map((row) => row.getAttribute("href") ?? "")
    .filter((href) => /^\/accounts\/[^/]+$/.test(href) && href !== "/accounts/manage")
    .map((href) => decodeURIComponent(href.slice("/accounts/".length)))
    .filter((key) => !key.startsWith("@"));
}

/** the name each account row opens a page of */
async function namesOf(one: Accounts, keys: string[]) {
  const names: string[] = [];
  for (const login of keys) {
    await one.router.navigate({ to: "/accounts/$login", params: { login } });
    await expect.poll(() => one.main().querySelector("[data-one-account]")).not.toBeNull();
    await expect.poll(() => one.main().textContent).not.toContain("Loading");
    names.push(one.main().querySelector("h1")?.textContent ?? "");
  }

  return names;
}

test("each login of the management book has exactly one row, in the list or in More", async () => {
  const one = await openAccounts({ book: overview(), managed: management() });

  try {
    await page.viewport(1400, 900);
    await one.atList();
    const listed = accountLinks(one);

    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");
    const more = accountLinks(one);

    const names = await namesOf(one, [...listed, ...more]);
    expect(names.toSorted()).toEqual(["Claude on A", "Work", "ann@example.com"]);
  } finally {
    await one.close();
  }
});

test("an account's page says its place in rolling: first, second, only a fallback, or none", async () => {
  const kept = enginesChanges.length;
  enginesChanges.push({
    lead: { provider: "claude", model: "opus" },
    mode: "auto",
    thinking: "high",
    rotation: { accounts: ["claude", "work"], switchAt: 95, fallback: ["spare"] },
  });
  const ids = ["claude", "work", "spare", "other"];
  const logins = ids.map((id) => login("home/" + id, id, [place("home", id)]));
  const one = await openAccounts({
    book: { ...overview(), logins },
    // this server's own id: the rolling holds this server's accounts
    calls: {
      getLastServerInfoMessage: () => ({ serverId: "home" }),
      getDaemonConfig: () => ({ config: { providers: {} } }),
      getProvidersSnapshot: () => ({ entries: [] }),
      fetchAgents: () => ({ entries: [], pageInfo: { nextCursor: null } }),
    },
  });
  const said = () =>
    [...one.main().querySelectorAll("[data-row]")]
      .map((row) => row.textContent ?? "")
      .find((text) => text.startsWith("Use for new work"));

  try {
    // the made-up rolling: claude is full, so a new lead passes it by
    const words = ["Place 1 · out now", "Place 2", "Fallback", "Not in rolling"];
    for (const [index, word] of words.entries()) {
      const to = { login: "home/" + ids[index] };
      await one.router.navigate({ to: "/accounts/$login", params: to });
      await expect.poll(said).toBe("Use for new work" + word);
    }
  } finally {
    enginesChanges.length = kept;
    await one.close();
  }
});

/** a machine with two Paseos: this server and a linked one have one name */
const twin = (provider: string, more: Partial<LoginPlace> = {}) =>
  place("twin", provider, { serverName: "Home", ...more });

/** the rows under "Signed in on", as a person reads them */
const signedRows = (one: Accounts) =>
  [...one.main().querySelectorAll("[data-place]")].map((row) => row.textContent);

/** The confirmation reads the actual work at each selected place, including an idle profile. */
function workOn(harness: string, places: LoginPlace[]) {
  const here = (server = "home") => places.filter((one) => one.server === server);
  return {
    getLastServerInfoMessage: (_: readonly unknown[], server = "home") => ({ serverId: server }),
    getDaemonConfig: (_: readonly unknown[], server?: string) => ({
      config: {
        providers: Object.fromEntries(
          here(server).map(({ provider }) => [provider, { extends: harness }]),
        ),
      },
    }),
    getProvidersSnapshot: (_: readonly unknown[], server?: string) => ({
      entries: here(server).map(({ provider, enabled }) => ({
        provider,
        label: provider,
        status: "ready",
        enabled,
        source: "custom",
        models: [],
      })),
    }),
    fetchAgents: (_: readonly unknown[], server?: string) => ({
      entries: here(server).flatMap(({ provider, chats }) =>
        Array.from({ length: chats }, (_, i) => ({
          agent: {
            id: provider + i,
            provider,
            status: "idle",
            title: "Notes " + (i + 1),
            labels: {},
          },
        })),
      ),
      pageInfo: { nextCursor: null },
    }),
  };
}

async function picture(name: string, width: number) {
  if (!import.meta.env.VITE_SHOT) return;
  await document.fonts.ready;
  await Promise.allSettled(
    document
      .getAnimations()
      .filter((one) => one.effect?.getTiming().iterations !== Infinity)
      .map((one) => one.finished),
  );
  await page.screenshot({ path: "../../.shots/" + name + "-" + width + ".png" });
}

/** Hold on a phone or right-click on desktop, then open the row from its menu. */
async function openFromMenu(one: Accounts, width: number, name: string, expected: string[]) {
  const row = one.rowOf(name);
  const items = () => [
    ...document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-closed]) [role="menuitem"]'),
  ];

  if (width === 390) {
    const box = row.getBoundingClientRect();
    const touch = cdp();
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.left + 64, y: box.top + box.height / 2 }],
    });
    try {
      await expect.poll(items).not.toHaveLength(0);
    } finally {
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  } else {
    await page.elementLocator(row).click({ button: "right" });
  }

  await expect.poll(() => items().map((item) => item.textContent)).toEqual(expected);
  await expect
    .poll(() => items().some((item) => item.getAttribute("aria-disabled") === "true"))
    .toBe(false);
  await picture(expected.length === 1 ? "login-menu" : "codex-menu", width);
  await page.elementLocator(items()[0]!).click();
}

async function placeMenu(one: Accounts, row: string, words: string[]) {
  await page.elementLocator(one.rowOf(row).querySelector("[data-place-menu]")!).click();
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("[data-paseo] button")];
  await expect.poll(() => buttons().map((button) => button.textContent)).toEqual(words);
}

test("a joined row only offers actions the server's own and disabled profiles can take", async () => {
  const email = "ann@example.com";
  const places = [place("home", "work", { enabled: false }), place("srv_a", "claude")];
  const row = login(
    "home/work",
    email,
    places.map((one) => ({ ...one, signInLabel: email })),
  );
  const book = { ...overview(), logins: [row] };
  const logins = places.map((one) => login(one.provider, one.provider, [one]));
  const one = await openAccounts({
    book,
    managed: { ...book, logins },
    calls: workOn("claude", places),
  });

  try {
    await page.viewport(390, 844);
    await one.atList();
    await one.tap(one.rowOf(email), "left");
    await expect.poll(() => signedRows(one)).toHaveLength(2);
    await placeMenu(one, "Box A", ["Sign in again", "Pause"]);
    await one.shut();

    await placeMenu(one, "Home", ["Sign in again", "Paste a token or key", "Turn on", "Remove"]);
    await page
      .elementLocator(document.querySelector("[data-place-sheet] [data-action=power]")!)
      .click();
    await expect
      .poll(() => document.querySelector("[data-place-sheet]")?.textContent)
      .toContain("Enable profile");
  } finally {
    await one.close();
  }
});

const retireRows = (one: Accounts) =>
  one
    .rows()
    .map((row) => row.textContent)
    .filter((word) => /^(Pause|Remove)/.test(word ?? ""));

/** The handover in account-book.test: the old usage key spans two owners. */
function handedOver(quiet = false) {
  const book = overview();
  const managed = management();
  const login = managed.logins[0]!;
  const away = place("srv_a", "work", { chats: quiet ? 0 : 2, signedIn: quiet ? null : true });
  managed.logins = [{ ...login, places: [...login.places, away] }];

  const name = "bea@example.com";
  if (!quiet) book.logins.push({ ...login, name, places: [{ ...away, signInLabel: name }] });
  return openAccounts({ book, managed, calls: workOn("claude", managed.logins[0]!.places) });
}

test("More opens the whole login when Accounts omits its unused Home row", async () => {
  const home = place("home", "work");
  const book = { ...overview(), logins: [login("home/work", "Work", [home])] };
  const account = login("sub:work", "Work", [home, place("srv_a", "work")]);
  const one = await openAccounts({ book, managed: { ...book, logins: [account] } });

  try {
    await one.atList();
    expect(accountLinks(one)).toEqual([]);
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => accountLinks(one)).toEqual([account.key]);
    await one.tap(one.rowOf("Work"), "left");

    await expect.poll(() => signedRows(one)).toHaveLength(2);
    expect(retireRows(one)).toEqual(["Pause", "Remove"]);
  } finally {
    await one.close();
  }
});

test("an old link to Bea's key cannot borrow Ann's heading or act on both places", async () => {
  const one = await handedOver(true);
  try {
    await one.atList();
    const key = management().logins[0]!.key;
    await one.router.navigate({ to: "/accounts/$login", params: { login: key } });
    await expect
      .poll(() => one.main().querySelector("[data-one-account]")?.getAttribute("data-one-account"))
      .toBe(key);

    expect(one.main().querySelector("h1")?.textContent).not.toContain("ann@example.com");
    expect(retireRows(one)).toEqual([]);
    expect(one.main().textContent).toContain("No such account.");
  } finally {
    await one.close();
  }
});

/** The overview knows the mail, management only the shared key. The second answer arrives after the tap. */
async function latePlace(word: string, changed = false) {
  const ann = "ann@example.com";
  const bea = "bea@example.com";
  const home = place("home", "work");
  const away = place("srv_a", "work");
  const book = management();
  const owner = book.logins[0]!;

  const row = login("home/work", ann, [{ ...home, signInLabel: ann }]);
  const later = login(owner.key, bea, [{ ...(changed ? home : away), signInLabel: bea }]);
  const release = Promise.withResolvers<void>();
  const other = (at: LoginPlace) => ({ ...at, provider: "other", chats: 1 });
  const one = await openAccounts({
    calls: workOn("claude", [home, away, other(home), other(away)]),
    follow: async (send, managed) => {
      const first = managed ? { ...owner, places: [home] } : row;
      send({ book: { ...book, logins: [first], reading: ["srv_a"] }, done: false });
      await release.promise;

      const places = changed ? [home] : [home, away];
      const logins = managed ? [{ ...owner, places }] : changed ? [later] : [row, later];
      send({ book: { ...book, logins }, done: true });
    },
  });
  try {
    await one.atList();
    await expect.poll(() => one.main().textContent).toContain(ann);
    if (word === "Pause") {
      await page.elementLocator(one.rowOf(ann)).click({ button: "right" });
      await page.getByRole("menuitem", { name: word }).click();
    } else {
      await one.atAccount(row.key, ann);
      await expect.poll(() => signedRows(one)).toHaveLength(1);
      await page.getByRole("main").getByRole("button", { name: word, exact: true }).click();
    }

    const moving = word === "Move work here";
    const draft = () => (moving ? one.tab.resolve(moveDraft) : one.tab.resolve(retireDraft));
    await expect.poll(() => draft().open).toBe(true);
    expect(draft().rows).toBeNull();
    release.resolve();
    await expect.poll(() => !draft().open || draft().rows !== null).toBe(true);
    if (changed) {
      expect(draft().open).toBe(false);
    } else if (moving) {
      expect(one.tab.resolve(moveDraft).servers).toBe("Home");
      one.tab.run(tickMove, { input: { pick: "all" } });
      expect(await one.tab.run(runMove, { input: {} })).toMatchObject({
        lines: [{ server: "home", to: "work" }],
      });
    } else {
      expect(await one.tab.run(runRetire, { input: {} })).toMatchObject({
        changes: [{ server: "home", provider: "work" }],
      });
      expect(one.tab.resolve(retireDraft).serverName).toBe("Home");
    }
  } finally {
    release.resolve();
    await one.close();
  }
}

for (const word of ["Pause", "Remove", "Move work here"]) {
  test(word + " cannot take a late place of another owner", () => latePlace(word));
  test(word + " closes if the only place changed owners", () => latePlace(word, true));
}

test("after a handover the hold menu cannot act on the other owner's place", async () => {
  const one = await handedOver();
  try {
    await page.viewport(390, 844);
    await one.atList();
    await openFromMenu(one, 390, "ann@example.com", ["Open"]);
    await expect.poll(() => signedRows(one)).toHaveLength(1);
    expect(retireRows(one)).toEqual([]);
    expect(one.main().textContent).not.toContain("Move work here");

    await placeMenu(one, "Home", ["Sign in again", "Paste a token or key", "Pause"]);
    await page
      .elementLocator(document.querySelector("[data-place-sheet] [data-retire=pause]")!)
      .click();
    await expect.poll(() => document.querySelectorAll("[data-run-row]")).toHaveLength(1);
    expect(document.querySelector("[data-retire-dialog]")?.textContent).not.toContain("Box A");
  } finally {
    await one.close();
  }
});

async function linkedOnly(one: Accounts, chats: number) {
  await expect.poll(() => signedRows(one)).toHaveLength(1);
  expect(signedRows(one)[0]).toContain("Box A");
  expect(one.main().querySelector("h1")?.textContent).not.toContain("ann@example.com");
  expect(retireRows(one)).toEqual([]);
  expect(one.main().textContent).not.toContain("Move work here");

  await placeMenu(one, "Box A", ["Sign in again", "Pause", "Remove"]);
  await page
    .elementLocator(document.querySelector("[data-place-sheet] [data-retire=remove]")!)
    .click();
  const question = () => document.querySelector("[data-retire-dialog]")?.textContent;
  await expect.poll(question).toContain("Box A");
  expect(question()).not.toContain("Home");
  await expect.poll(() => document.querySelectorAll("[data-run-row]")).toHaveLength(chats);
}

test("after a handover the linked place opens alone from its own row", async () => {
  const one = await handedOver();
  try {
    await one.atList();
    await one.tap(one.rowOf("bea@example.com"), "left");
    await linkedOnly(one, 2);
  } finally {
    await one.close();
  }
});

test("after a handover More opens just the quiet linked place with its own actions", async () => {
  const one = await handedOver(true);
  try {
    await one.atList();
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => accountLinks(one)).toHaveLength(1);
    await one.tap(one.rowOf("Claude on Box A"), "left");
    await linkedOnly(one, 0);
  } finally {
    await one.close();
  }
});

for (const [width, height] of sizes) {
  test("one Codex key on five places has one set of account actions at " + width, async () => {
    const name = "river@example.com";
    const locations = ["Home", "Box A", "Box B", "Box C", "Box D"];
    const places = locations.map((serverName, i) =>
      place(i ? "linked-" + i : "home", "work", { serverName, signedIn: true, signInLabel: name }),
    );

    const account: Login = {
      ...login("sub:river", name, places),
      harness: "codex",
      status: "ready",
      room: { left: 80, resetsAt: "", source: "usage", at: new Date().toISOString() },
    };
    const book = {
      ...overview(),
      servers: places.map(({ server, serverName }) => ({ server, name: serverName, note: "" })),
      logins: [account],
    };
    const one = await openAccounts({ book, managed: book, calls: workOn("codex", places) });

    try {
      await page.viewport(width, height);
      await one.atList();
      await openFromMenu(one, width, name, ["Open", "Move work here", "Pause", "Remove"]);

      await expect.poll(() => signedRows(one)).toHaveLength(5);
      expect(retireRows(one)).toEqual(["Pause", "Remove"]);
      expect(
        one.rows().filter((row) => row.textContent?.startsWith("Use for new work")),
      ).toHaveLength(1);
      await picture("codex", width);
      if (import.meta.env.VITE_SHOT && width === 390) {
        one.rowOf("Remove").scrollIntoView({ block: "end" });
        await picture("codex-actions", width);
      }

      await placeMenu(one, "Home", [
        "Sign in again",
        "Paste a token or key",
        "Turn off",
        "Take off this server",
      ]);
      await picture("codex-place", width);
      const takeOff = document.querySelector("[data-place-sheet] [data-take-off]")!;
      if (width === 390) expect(takeOff.getBoundingClientRect().height).toBeGreaterThanOrEqual(40);
      await one.shut();

      for (const mode of ["Pause", "Remove"]) {
        await one.tap(one.rowOf(mode), "left");
        await expect.poll(() => one.dialog()?.textContent).toContain(locations.join(", "));
        await expect.poll(() => one.dialog()?.querySelector("[data-retire-empty]")).toBeTruthy();
        if (mode === "Pause") await picture("codex-confirm", width);
        await one.shut();
      }
    } finally {
      await one.close();
    }
  });

  test("one mail opens all four places and names the rolling profile at " + width, async () => {
    firstRolling.id = "other";
    const kept = enginesChanges.length;
    enginesChanges.push({
      lead: { provider: "work", model: "opus" },
      mode: "auto",
      thinking: "high",
      rotation: { accounts: ["other", "work"], switchAt: 95, fallback: [] },
    });
    const email = "ann@example.com";
    const places = [
      place("home", "claude"),
      place("home", "work", { chats: 3 }),
      place("srv_a", "work", { chats: 1 }),
      place("srv_b", "travel", { serverName: "Box B", chats: 2 }),
    ];
    const row = login(
      "home/claude",
      email,
      places.map((one) => ({ ...one, signInLabel: email })),
    );
    const book = {
      ...overview(),
      servers: [...servers, { server: "srv_b", name: "Box B", note: "" }],
      logins: [row],
    };
    const managed = {
      ...book,
      logins: places.map((one, index) => login("sub:" + index, one.provider, [one])),
    };
    const one = await openAccounts({
      book,
      managed,
      calls: workOn("claude", places),
    });

    try {
      await page.viewport(width, height);
      await one.atList();
      await openFromMenu(one, width, email, ["Open"]);
      await expect
        .poll(() => signedRows(one))
        .toEqual([
          "Home · claudeNot known · No work",
          "Home · workNot known · 3 chats",
          "Box ANot known · 1 chat",
          "Box BNot known · 2 chats",
        ]);
      await expect.poll(() => one.main().textContent).toContain("work · Place 2");
      expect(one.main().textContent).toContain("claude · Not in rolling");
      await picture("login", width);

      expect(retireRows(one)).toEqual([]);
      await placeMenu(one, "Home · work", [
        "Sign in again",
        "Paste a token or key",
        "Pause",
        "Remove",
      ]);
      const sheet = () => document.querySelector("[data-place-sheet]");
      await picture("place", width);
      const mode = width === 390 ? "Pause" : "Remove";
      const button = [...sheet()!.querySelectorAll("button")].find(
        (one) => one.textContent === mode,
      );
      await page.elementLocator(button!).click();
      const question = () => document.querySelector("[data-retire-dialog]")?.textContent;
      await expect.poll(question).toContain("Home · work");
      expect(question()).toContain(mode + " work");
      expect(question()).not.toContain("Box A");
      await expect.poll(() => document.querySelectorAll("[data-run-row]")).toHaveLength(3);
      await picture("place-confirm", width);
    } finally {
      firstRolling.id = "claude";
      enginesChanges.length = kept;
      await one.close();
    }
  });
}

test("a machine with two Paseos is one row: its chats added up, the worse word, and each Paseo's own actions", async () => {
  const signedAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const ann = login("sub:ann", "ann@example.com", [
    twin("claude-ann", { signedIn: false, signedAt, chats: 2 }),
    place("home", "claude-ann", { signedIn: true, signedAt, chats: 1 }),
    place("srv_a", "claude-ann", { signedIn: true, signedAt }),
  ]);
  const book = {
    ...overview(),
    logins: [ann],
    servers: [...servers, { server: "twin", name: "Home", note: "" }],
  };
  const checked: string[] = [];
  const one = await openAccounts({
    book,
    managed: book,
    calls: {
      getLastServerInfoMessage: (_args, server = "home") => {
        checked.push(server);
        return { serverId: server };
      },
    },
  });

  try {
    await page.viewport(390, 844);
    await one.router.navigate({ to: "/accounts/$login", params: { login: "sub:ann" } });
    await expect
      .poll(() => signedRows(one))
      .toEqual(["HomeSigned out · 5 min ago · 3 chats", "Box ASigned in · 5 min ago · No work"]);

    // each Paseo's own words and actions, this server's first
    await page.elementLocator(one.main().querySelector("[data-place-menu]")!).click();
    const sides = () => [
      ...document.querySelectorAll<HTMLElement>("[data-place-sheet] [data-paseo]"),
    ];
    await expect
      .poll(() => sides().map((side) => side.querySelector("[data-side-name]")?.textContent))
      .toEqual([
        "This serverSigned in · 5 min ago · 1 chat",
        "Linked serverSigned out · 5 min ago · 2 chats",
      ]);

    // and a tap acts on the one it stands under
    await expect.poll(() => sides()[1]!.querySelector("[data-take-off]")).not.toBeNull();
    expect(
      sides().map((side) => side.querySelector("[data-take-off]")?.getAttribute("data-take-off")),
    ).toEqual(["home", "twin"]);
    checked.length = 0;
    await page.elementLocator(sides()[1]!.querySelector("[data-action=signin]")!).click();
    await expect.poll(() => document.querySelector("[data-pair]")).not.toBeNull();
    await expect.poll(() => checked).toContain("twin");
    expect(checked).not.toContain("home");
  } finally {
    await one.close();
  }
});

test("an unknown sign-in outweighs signed in on a machine and stays unknown in the sheet", async () => {
  const signedAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const ann = login("sub:ann", "Ann", [
    place("home", "work", { signedIn: true, signedAt }),
    twin("work"),
  ]);
  const book = { ...overview(), logins: [ann] };
  const one = await openAccounts({ book, managed: book });

  try {
    await page.viewport(390, 844);
    await one.router.navigate({ to: "/accounts/$login", params: { login: ann.key } });
    await expect.poll(() => signedRows(one)).toEqual(["HomeNot known · No work"]);
    await page.elementLocator(one.main().querySelector("[data-place-menu]")!).click();
    await expect
      .poll(() =>
        [...document.querySelectorAll("[data-side-name]")].map((side) => side.textContent),
      )
      .toEqual(["This serverSigned in · 5 min ago · No work", "Linked serverNot known · No work"]);
  } finally {
    await one.close();
  }
});

test("two linked Paseos name the profile in the sheet and the take-off question", async () => {
  const ann = login("sub:ann", "Ann", [
    place("srv_a", "work", { profileLabel: "Studio" }),
    twin("work", { serverName: "Box A", profileLabel: "Travel" }),
  ]);
  const book = {
    ...overview(),
    logins: [ann],
    servers: [...servers, { server: "twin", name: "Box A", note: "" }],
  };
  const one = await openAccounts({ book, managed: book });

  try {
    await page.viewport(390, 844);
    await one.router.navigate({ to: "/accounts/$login", params: { login: ann.key } });
    await expect.poll(() => signedRows(one)).toEqual(["Box ANot known · No work"]);

    await page.elementLocator(one.main().querySelector("[data-place-menu]")!).click();
    await expect
      .poll(() =>
        [...document.querySelectorAll("[data-side-name]")].map((side) => side.textContent),
      )
      .toEqual([
        "Linked server · StudioNot known · No work",
        "Linked server · TravelNot known · No work",
      ]);

    await page.elementLocator(document.querySelectorAll("[data-take-off]")[1]!).click();
    await expect
      .poll(() => document.querySelector("[data-retire-dialog]")?.textContent)
      .toContain("Box A · Travel");
  } finally {
    await one.close();
  }
});

test("linked Paseos with no distinguishing profile keep a distinct ending through take-off", async () => {
  const places = ["first", "second"].map((word) => place(word + "-shared", "work"));
  const ann = login("sub:ann", "Ann", places);
  const book = { ...overview(), logins: [ann] };
  const one = await openAccounts({ book, managed: book });

  try {
    await page.viewport(390, 844);
    await one.router.navigate({ to: "/accounts/$login", params: { login: ann.key } });
    await expect.poll(() => signedRows(one)).toEqual(["Box ANot known · No work"]);
    await page.elementLocator(one.main().querySelector("[data-place-menu]")!).click();
    await expect
      .poll(() =>
        [...document.querySelectorAll("[data-side-name]")].map((side) => side.textContent),
      )
      .toEqual([
        "Linked server · t-sharedNot known · No work",
        "Linked server · d-sharedNot known · No work",
      ]);

    await page.elementLocator(document.querySelectorAll("[data-take-off]")[1]!).click();
    await expect
      .poll(() => document.querySelector("[data-retire-dialog]")?.textContent)
      .toContain("Box A · d-shared");
  } finally {
    await one.close();
  }
});

test("two logins of one machine stay two rows, once each, also when it runs two Paseos", async () => {
  const both = [
    place("home", "codex", { chats: 1 }),
    place("home", "mission"),
    twin("codex", { chats: 1 }),
    twin("mission", { enabled: false }),
  ];
  const book = {
    ...overview(),
    logins: [{ ...login("sub:cod", "ann@example.com", both), harness: "codex" }],
  };
  const one = await openAccounts({ book, managed: book });

  try {
    await one.router.navigate({ to: "/accounts/$login", params: { login: "sub:cod" } });
    await expect
      .poll(() => signedRows(one))
      .toEqual(["Home · codexNot known · 2 chats", "Home · missionNot known · Off · No work"]);
  } finally {
    await one.close();
  }
});

test("More names each other account by its own name", async () => {
  const one = await openAccounts({ book: overview(), managed: management() });

  try {
    await one.atList();
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");

    const rows = one.rows().map((row) => row.textContent ?? "");
    expect(rows.filter((text) => text.includes("Claude on A"))).toHaveLength(1);
    expect(rows.filter((text) => text.includes("Work"))).toHaveLength(1);
    expect(one.main().textContent).not.toContain("ann@example.com");
  } finally {
    await one.close();
  }
});

test("two accounts of one name in More name their machines, each name once", async () => {
  const managed = management();
  if (managed.kind !== "read") throw new Error("Missing the book");
  managed.servers.push({ server: "srv_b", name: "Box A", note: "" });
  managed.logins[2]?.places.push(place("srv_b", "work"));
  managed.logins.push(
    login("srv_c/work", "Work", [{ ...place("srv_c", "work"), serverName: "Box C" }]),
  );
  const one = await openAccounts({ book: overview(), managed });

  try {
    await one.atList();
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");

    const rows = one.rows().map((row) => row.textContent ?? "");
    const machines = rows.map((text) => /Box .*[AC]/.exec(text)?.[0]).filter(Boolean);
    expect(machines).toEqual(["Box A", "Box C"]);
  } finally {
    await one.close();
  }
});

test("the list's row of a home account opens its page, though the two books key it apart", async () => {
  const one = await openAccounts({ book: overview(), managed: management() });

  try {
    await one.atList();
    await one.tap(one.rowOf("ann@example.com"), "left");
    await expect.poll(one.at).toBe("/accounts/home%2Fclaude");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("ann@example.com");
    expect(one.main().textContent).not.toContain("No such account.");
  } finally {
    await one.close();
  }
});

test("a sign-in the list calls failed shows Sign in again on the account's page", async () => {
  const one = await openAccounts({ book: overview(false), managed: management() });

  try {
    await one.atList();
    expect(one.rowOf("ann@example.com").textContent).toContain("Sign in again");

    await one.tap(one.rowOf("ann@example.com"), "left");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("ann@example.com");
    const rows = [...one.main().querySelectorAll<HTMLElement>("button[data-row]")];
    expect(rows.some((row) => row.textContent === "Sign in again")).toBe(true);
  } finally {
    await one.close();
  }
});

test("a server row says Signed out and why a check failed", async () => {
  const check = { ok: false, why: "refused", at: 0, by: "heartbeat" } as const;
  const one = await openAccounts({
    book: overview(),
    managed: management({ signedIn: false, check }),
  });

  try {
    await one.atAccount("srv_a/work", "Work");
    const row = one.main().querySelector<HTMLElement>('[data-place="srv_a"]');
    await expect.poll(() => row?.textContent).toContain("Signed out");
    expect(row?.textContent).toContain("Check failed: refused");
  } finally {
    await one.close();
  }
});

/** More by its own link: it draws, and reads the overview once, not on each draw */
test("More opened by its link draws, with 3 reads at most", async () => {
  const { loginsNow } = await import("./paseo-side");
  loginsNow.reads = 0;
  const one = await openAccounts({
    book: overview(),
    managed: management(),
    from: "/accounts/manage",
  });

  try {
    await expect.poll(() => one.main().textContent).toContain("Other accounts");
    await new Promise((done) => setTimeout(done, 500));
    expect(one.main().querySelector("h1")?.textContent).toBe("More");
    expect(loginsNow.reads).toBeLessThanOrEqual(3);
  } finally {
    await one.close();
  }
});

test("one list row that holds two logins of one e-mail: the one it does not open is in More", async () => {
  const two = overview();
  const row = two.logins[0]!;
  two.logins = [{ ...row, places: [...row.places, place("home", "claude-2", { chats: 1 })] }];
  const managed = management();
  managed.logins = [
    managed.logins[0]!,
    login("sub:0b9a3c1d2e4f", "Second", [place("home", "claude-2", { signedIn: true })]),
  ];
  const one = await openAccounts({ book: two, managed });

  try {
    await one.atList();
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");
    expect(one.rows().filter((each) => each.textContent?.includes("Second"))).toHaveLength(1);
    expect(one.main().textContent).not.toMatch(/Claude(?! on)/);
  } finally {
    await one.close();
  }
});

test("the list's read failed: More lists every account", async () => {
  const { loginsNow } = await import("./paseo-side");
  loginsNow.overviewFails = true;
  const one = await openAccounts({
    book: overview(),
    managed: management(),
    from: "/accounts/manage",
  });

  try {
    await expect.poll(() => one.main().textContent).toContain("Other accounts");
    const text = one.main().textContent ?? "";
    for (const name of ["Claude on A", "Work"]) expect(text).toContain(name);
    const home = one.rows().filter((row) => /Claude(?! on A)/.test(row.textContent ?? ""));
    expect(home).toHaveLength(1);
  } finally {
    await one.close();
  }
});

for (const [from, shows] of [
  ["/accounts/claude-work", "Move work here"],
  ["/accounts/mission/Orders", "Bun"],
] as const) {
  test("a reload of " + from + " draws it, with 3 reads at most", async () => {
    const { loginsNow } = await import("./paseo-side");
    loginsNow.reads = 0;
    const one = await openAccounts({ from });

    try {
      await expect.poll(() => one.main().textContent).toContain(shows);
      await new Promise((done) => setTimeout(done, 500));
      expect(one.at()).toBe(from);
      expect(loginsNow.reads).toBeLessThanOrEqual(3);
    } finally {
      await one.close();
    }
  });
}

for (const from of ["/accounts/manage", "/harnesses"] as const) {
  test(
    "a move to Accounts from " + from + " shows the Accounts loading place while its read is held",
    async () => {
      // before the first import: the routes read it as they load
      document.documentElement.dataset.onePlace = "1";
      const { loginsNow } = await import("./paseo-side");
      const held = Promise.withResolvers<void>();
      const { wait } = loginsNow;
      loginsNow.wait = () => held.promise;

      const one = await openAccounts({ from: "/accounts/manage" });

      try {
        await expect.poll(one.at).toBe("/accounts/manage");
        await one.router.navigate({ to: from });
        await expect.poll(one.at).toBe(from);
        void one.router.navigate({ to: "/accounts" });
        await expect
          .poll(() => one.main().querySelector("[role=status]")?.textContent, { timeout: 1000 })
          .toBe("Loading accounts…");

        held.resolve();
        await one.atList();
      } finally {
        loginsNow.wait = wait;
        await one.close();
      }
    },
  );
}

test("verified without usage says Signed in on the list and its account, unknown asks for nothing", async () => {
  for (const ok of [true, null]) {
    const book = overview(ok);
    const one = await openAccounts({ book, managed: book });
    try {
      await one.atList();
      const label = ok ? "Signed in" : "Not known";
      expect(one.rowOf("ann@example.com").textContent).toContain(label);

      await one.tap(one.rowOf("ann@example.com"), "left");
      // On one server the sign-in is given once, in the reading at the top.
      await expect.poll(() => one.main().querySelector("[data-place]")).not.toBeNull();
      expect(one.main().querySelector("[data-end]")?.textContent).toContain(label);
      expect(one.main().textContent).not.toContain("Sign in again");
    } finally {
      await one.close();
    }
  }
});
