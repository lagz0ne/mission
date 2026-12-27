import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { fakeBook, fakeLogin, openAccounts, sizes } from "./accounts-place";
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
