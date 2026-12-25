import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Login, LoginBook, LoginPlace } from "@/paseo/account-contract";

import { fakeLogin, openAccounts, sizes, type Accounts } from "./accounts-place";

// An account's page says for each machine whether it is signed in there, and when that was last read (the human,
// 12-24: "onto one machine or many machines, integrity check"). Nothing says it: "Not known", never a guess.

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** One account on these machines, each with what is known of its sign-in there. */
function bookOf(places: Partial<LoginPlace>[], login: Partial<Login> = {}): LoginBook {
  const one = fakeLogin("claude", "ann@example.com", 40, 3);
  const [first] = one.places;
  return {
    kind: "read",
    home: "home",
    logins: [
      { ...one, places: places.map((place) => ({ ...first!, leads: 0, ...place })), ...login },
    ],
    servers: places.map((place) => ({
      server: place.server ?? "",
      name: place.serverName ?? "",
      note: place.server === "den" ? "no answer in 5 s" : "",
    })),
    note: "",
  };
}

const lines = (one: Accounts) =>
  Object.fromEntries(
    [...one.main().querySelectorAll<HTMLElement>("[data-place]")].map((row) => [
      row.dataset.place,
      row.textContent,
    ]),
  );

const many = [
  { server: "home", serverName: "Loft", signedIn: true, signedAt: ago(5) },
  { server: "lab", serverName: "Lab", signedIn: false, signedAt: ago(120) },
  { server: "attic", serverName: "Attic", signedIn: null, chats: 1 },
  // the check is newer than the usage read
  {
    server: "shed",
    serverName: "Shed",
    signedIn: false,
    signedAt: ago(600),
    check: { ok: true, why: "", at: Date.now() - 60 * 60_000, by: "heartbeat" as const },
  },
  // from before: it does not answer now
  { server: "den", serverName: "Den", signedIn: true, signedAt: ago(300), old: ago(300) },
];

for (const [width, height] of sizes) {
  test(
    "an account on many machines says of each: signed in or not, and when that was read, at " +
      width,
    async () => {
      await page.viewport(width, height);
      const one = await openAccounts({ book: bookOf(many) });
      try {
        await one.atAccount("claude-ann", "ann@example.com");
        await expect
          .poll(() => lines(one))
          .toEqual({
            home: "LoftSigned in · 5 min ago · No work",
            lab: "LabSigned out · 2 h ago · No work",
            attic: "AtticNot known · 1 chat",
            shed: "ShedSigned in · 1 h ago · No work",
            den: "DenDid not answer · Signed in · 5 h ago · No work",
          });
        if (import.meta.env.VITE_SHOT) {
          await page.screenshot({ path: "zz-shots/places-" + width + ".png" });
        }
      } finally {
        await one.close();
      }
    },
  );
}

test("on one machine it says so only when something is wrong; a token's good probe says it for each machine", async () => {
  const [home, lab, attic] = many;
  const told = async (book: LoginBook) => {
    const one = await openAccounts({ book });
    try {
      await one.atAccount("claude-ann", "ann@example.com");
      await expect.poll(() => Object.keys(lines(one))).toHaveLength(book.logins[0]!.places.length);
      return Object.values(lines(one));
    } finally {
      await one.close();
    }
  };

  expect(await told(bookOf([home!]))).toEqual(["LoftNo work"]);
  expect(await told(bookOf([{ ...attic, chats: 0 }]))).toEqual(["AtticNo work"]);
  expect(await told(bookOf([lab!]))).toEqual(["LabSigned out · 2 h ago · No work"]);

  const room = { source: "probe", left: 40, at: ago(20), resetsAt: "" } as const;
  const both = [{ ...home, signedIn: null }, attic!];
  expect(await told(bookOf(both, { kind: "token", room }))).toEqual([
    "LoftSigned in · 20 min ago · No work",
    "AtticSigned in · 20 min ago · 1 chat",
  ]);
  // a probe that failed proves nothing
  const failed = { why: "request failed: status 500", at: ago(1) };
  expect(await told(bookOf(both, { kind: "token", room: { ...room, failed } }))).toEqual([
    "LoftNot known · No work",
    "AtticNot known · 1 chat",
  ]);
});
