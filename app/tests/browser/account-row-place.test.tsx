import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { fakeBook, fakeLogin, openAccounts, silentBook, sizes } from "./accounts-place";
import { pairNow } from "./paseo-side";

import "@/style.css";

function mixedBook() {
  const book = fakeBook();
  book.servers.push(
    { server: "away", name: "Studio", note: "" },
    { server: "other", name: "Desk", note: "" },
  );
  const mixed = (name: string, refused: string[]) => {
    const login = fakeLogin("codex", name, 49, 1);
    login.places = book.servers.map(({ server, name }) => ({
      ...login.places[0]!,
      server,
      serverName: name,
      signedIn: !refused.includes(server),
    }));
    return login;
  };

  const pending = fakeLogin("claude", "studio.projects.and.research@example.com", null, 0);
  Object.assign(pending.places[0]!, { unchecked: true, server: "away", serverName: "Studio" });
  book.logins = [
    mixed("ann@example.com", ["away"]),
    mixed("jo@example.com", ["away", "other"]),
    mixed("lee@example.com", ["home", "away", "other"]),
    fakeLogin("claude", "team@example.com", 83, 2),
    pending,
    fakeLogin("claude", "development.and.operations@example.com", null, 0),
  ];
  return book;
}

test("a mixed login keeps its full bar and opens sign-in on the refused server", async () => {
  const one = await openAccounts({ book: mixedBook() });
  pairNow.answer = () => ({ phase: "waiting", attempt: "fake", message: "Getting the link…" });
  try {
    await one.atList();
    const ann = one.rowOf("ann@example.com");
    expect(ann.textContent).toContain("Sign in again on Studio");
    expect(ann.textContent).toContain("49% left");
    expect(getComputedStyle(ann.querySelector("[data-end] span")!).opacity).toBe("1");
    expect(getComputedStyle(ann.querySelector("[data-bar]")!).opacity).toBe("1");

    expect(one.rowOf("jo@example.com").textContent).toContain("Sign in again on 2 servers");
    expect(one.rowOf("lee@example.com").textContent).toMatch(/Sign in again$/);
    await one.tap(ann, "left");
    const sign = () =>
      one
        .rows()
        .find((row) => row.matches("button") && row.textContent?.startsWith("Sign in again"));
    await expect.poll(() => sign()?.textContent).toContain("Studio");

    await one.tap(sign()!, "bottom");
    await expect
      .poll(() => document.querySelector("[data-pair]")?.textContent)
      .toContain("Sign in to ann@example.com on Studio");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    delete pairNow.answer;
    await one.close();
  }
});

test("short sign-in states take one line beside long addresses", async () => {
  const one = await openAccounts({ book: mixedBook() });
  try {
    await one.atList();
    for (const [width, height] of sizes) {
      await page.viewport(width, height);
      for (const label of ["Not checked yet", "Not known"]) {
        const row = one.rowOf(label);
        const text = document.createRange();
        text.selectNodeContents(row.querySelector("[data-end] span")!);

        expect.soft(text.getClientRects(), label).toHaveLength(1);
        expect(getComputedStyle(row.querySelector(".truncate")!).textOverflow).toBe("ellipsis");
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      }
      expect(one.element.scrollWidth).toBeLessThanOrEqual(width);
      if (import.meta.env.VITE_SHOT) {
        await document.fonts.ready;
        for (const theme of ["dark", "light"]) {
          document.documentElement.classList.toggle("dark", theme === "dark");
          await page.screenshot({ path: "../../.shots/row-place-" + width + "-" + theme + ".png" });
        }
      }
    }
  } finally {
    document.documentElement.classList.remove("dark");
    await one.close();
  }
});

test("a partial refusal leaves old, reset and missed readings faded", async () => {
  const book = mixedBook();
  const updates = [
    { at: new Date(Date.now() - 60 * 60_000).toISOString() },
    { resetsAt: new Date(Date.now() - 1000).toISOString() },
    { missed: { kind: "silent", servers: "Desk" } },
    { failed: { why: "timeout", at: new Date().toISOString() } },
  ] as const;
  const mixed = book.logins[0]!;
  book.logins = updates.map((update, i) => ({
    ...mixed,
    key: "codex-" + i,
    name: "team" + i + "@example.com",
    places: mixed.places.map((place) => ({ ...place, signInLabel: "team" + i + "@example.com" })),
    room: { ...mixed.room, ...update },
  }));

  const one = await openAccounts({ book });
  try {
    await one.atList();
    for (const login of book.logins) {
      const row = one.rowOf(login.name);
      expect(row.textContent).toContain("Sign in again on Studio");
      expect
        .soft(getComputedStyle(row.querySelector("[data-end] span")!).opacity, login.key)
        .toBe("0.6");
      expect
        .soft(getComputedStyle(row.querySelector("[data-bar]")!).opacity, login.key)
        .toBe("0.6");
    }
  } finally {
    await one.close();
  }
});

test("a refused place goes offline: retry there, never start on a working server", async () => {
  const book = mixedBook();
  const login = book.logins[0]!;
  login.room.failed = { why: "rejected", at: login.room.at };
  const started: string[] = [];
  pairNow.answer = (req) => {
    if (req.action === "start") started.push(req.server ?? "home");
    return { phase: "waiting", attempt: "fake", message: "Getting the link…" };
  };
  const one = await openAccounts({ book, managed: silentBook(book, "away") });
  const button = (word: string) =>
    one.rows().find((row) => row.matches("button") && row.textContent?.startsWith(word));

  try {
    await one.atList();
    await one.tap(one.rowOf(login.name), "left");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe(login.name);
    await expect.poll(() => button("Try again")?.textContent).toContain("Studio did not answer");
    expect(button("Sign in again")).toBeUndefined();
    one.loginsNow.managed = book;

    await one.tap(button("Try again")!, "bottom");
    await expect.poll(() => button("Sign in again")?.textContent).toContain("Studio");
    expect(started).toEqual([]);

    await one.tap(button("Sign in again")!, "bottom");
    await expect.poll(() => started).toEqual(["away"]);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    delete pairNow.answer;
    await one.close();
  }
});

test("retry reads both books and a newer sign-in beats Studio's old refusal", async () => {
  const book = mixedBook();
  const login = book.logins[0]!;
  login.places[1]!.signedAt = login.room.at;
  login.room.failed = { why: "rejected", at: login.room.at };
  const one = await openAccounts({ book, managed: silentBook(book, "away") });

  try {
    await one.atList();
    await one.tap(one.rowOf(login.name), "left");
    await expect.poll(() => one.main().textContent).toContain("Studio did not answer");
    const answered = mixedBook();
    const studio = answered.logins[0]!.places[1]!;
    studio.signedIn = true;
    studio.signedAt = new Date().toISOString();

    one.loginsNow.managed = answered;
    one.loginsNow.asked.length = 0;
    await one.tap(one.rowOf("Try again"), "left");
    await expect
      .poll(() =>
        one.main().querySelector('[data-place="away"] [data-sign]')?.getAttribute("data-sign"),
      )
      .toBe("in");
    expect.soft(one.main().textContent).not.toContain("Sign in again");
    expect.soft(one.loginsNow.asked).toContainEqual({ fresh: true });
    expect(one.loginsNow.asked).toContainEqual({ management: true, fresh: true });
  } finally {
    await one.close();
  }
});

for (const [label, listed, managed, count, offer, managedAge = 1] of [
  ["one unknown place with a usage refusal", null, null, 1, true],
  ["one working place with a usage refusal", null, true, 1, false],
  ["two unknown places with a usage refusal", null, null, 2, false],
  ["a newer refusal of one of two places", true, false, 2, true],
  ["a newer positive answer on the one place", false, true, 1, false],
  ["the overview has the newer positive answer", true, false, 2, false, 8],
] as const) {
  test("subscription sign-in target: " + label, async () => {
    const account = (signedIn: boolean | null, age: number) => {
      const book = fakeBook();
      const login = fakeLogin("claude", "pat@example.com", null, age);
      Object.assign(login.places[0]!, { signedIn, signedAt: login.room.at });

      if (count === 2) {
        book.servers.push({ server: "away", name: "Studio", note: "" });
        login.places.push({
          ...login.places[0]!,
          server: "away",
          serverName: "Studio",
          signedIn: null,
        });
      }
      if (age === 5) login.room.failed = { why: "request failed: status 401", at: login.room.at };
      book.logins = [login];
      return book;
    };
    const started: string[] = [];
    pairNow.answer = (req) => {
      if (req.action === "start") started.push(req.server ?? "home");
      return { phase: "waiting", attempt: "fake", message: "Getting the link…" };
    };
    const one = await openAccounts({
      book: account(listed, 5),
      managed: account(managed, managedAge),
    });
    try {
      await one.atList();
      await one.tap(one.rowOf("pat@example.com"), "left");
      await expect.poll(() => one.main().querySelector("[data-place]")).toBeTruthy();
      const sign = one
        .rows()
        .find((row) => row.matches("button") && row.textContent?.startsWith("Sign in again"));
      expect(Boolean(sign)).toBe(offer);
      if (!sign) {
        expect(one.main().querySelector('[data-sign="out"]')).toBeNull();
        return;
      }

      await one.tap(sign, "bottom");
      await expect.poll(() => started).toEqual(["home"]);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    } finally {
      delete pairNow.answer;
      await one.close();
    }
  });
}
