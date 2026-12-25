import { afterEach, expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import type { Login, LoginPlace } from "@/paseo/account-contract";

import "@/style.css";

import { type Accounts, fakeBook, fakeLogin, openAccounts, sizes } from "./accounts-place";
import { loginsNow, oldNow, tokenNow } from "./paseo-side";

// Replace token on a linked server, from the account's page: the server's sheet, with the server's name. The server's
// side is account-token.server.ts's own test. Every name and token is made up.

const none = tokenNow.answer;

/** Each read from now on waits; `free` answers the oldest one that does. */
const holdReads = (one: { wait: () => Promise<void> }) => {
  const held: (() => void)[] = [];
  one.wait = () => new Promise((done) => void held.push(done));

  const free = () => held.shift()?.();
  const all = () => {
    one.wait = async () => undefined;
    while (held.length) free();
  };
  return { held, free, all };
};

afterEach(() => {
  vi.useRealTimers();
  loginsNow.wait = async () => undefined;
  oldNow.wait = async () => undefined;

  tokenNow.answer = none;
  tokenNow.asked.length = 0;
  oldNow.read = { kind: "read", places: [], signing: false, silent: [] };
});

const before = "tok:0123456789ab";
const after = "tok:ba9876543210";

const at = (server: string, serverName: string, more: Partial<LoginPlace> = {}): LoginPlace => ({
  ...fakeLogin("claude", "far@example.com", 50, 1).places[0]!,
  server,
  serverName,
  provider: "claude-far",
  ...more,
});

const farLogin = (key: string, places: LoginPlace[], more: Partial<Login> = {}): Login => ({
  ...fakeLogin("claude", "far@example.com", 50, 1),
  key,
  kind: "token",
  places,
  ...more,
});

const bookOf = (...logins: Login[]) => {
  const book = fakeBook();
  return { ...book, logins: [...book.logins, ...logins] };
};

const sheet = () => document.querySelector<HTMLElement>("[data-place-sheet]");

/** The words of a part of the open sheet; null: it is not there. */
const words = (part: string) => sheet()?.querySelector(part)?.textContent ?? null;

/** Opens a server's sheet from the account's page. */
const options = async (one: Accounts, name: string) => {
  const button = one.main().querySelector(`[aria-label="Options for ${name}"]`);
  if (!button) throw Error("no options for " + name);
  await userEvent.click(button);
  await expect.poll(() => sheet()?.querySelector("h2")?.textContent).toBe(name);
};

const choice = () => sheet()?.querySelector<HTMLElement>("[data-action=token]");

/** Pastes a token in the open form and saves it. */
const save = async (token: string) => {
  const field = () => sheet()?.querySelector<HTMLInputElement>("input[name=token]");
  await expect.poll(field).toBeTruthy();
  await userEvent.fill(field()!, token);
  await userEvent.click(sheet()!.querySelector("button[type=submit]")!);
};

for (const [width, height] of sizes) {
  test(`at ${width}: a new token for one of two servers; the page stays, says the old chats, and a login that comes back`, async () => {
    await page.viewport(width, height);
    const shed = at("shed", "Shed");
    const one = await openAccounts({
      book: bookOf(farLogin(before, [at("lab", "Lab"), shed])),
    });

    try {
      await one.atAccount(before, "far@example.com");
      await options(one, "Lab");
      expect(choice()?.textContent).toBe("Replace token");
      await userEvent.click(choice()!);

      await expect.poll(() => words("form")).toContain("it stays in Lab's Paseo config");
      expect(words("form")).not.toContain("Shed");
      // no terminal of this server makes one there
      expect(words("form")).not.toContain("Make one");
      const box = sheet()!.querySelector("form")!.getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(width);
      if (import.meta.env.VITE_SHOT) {
        await sheet()!.getAnimations({ subtree: true }).at(0)?.finished;
        await page.screenshot({ path: `../../.shots/far-token-${width}.png` });
      }

      tokenNow.answer = () => {
        // its key is the token's hash: it is another one now, and the login of Shed stays
        one.loginsNow.book = bookOf(farLogin(after, [at("lab", "Lab")]), farLogin(before, [shed]));
        oldNow.read = {
          kind: "read",
          places: [
            {
              server: "lab",
              provider: "claude-far",
              chats: [{ id: "a1", name: "Notes", rest: true }],
            },
          ],
          signing: false,
          silent: [],
        };
        return { kind: "saved" };
      };
      await save("fake-token-1");
      await expect.poll(() => words("form [role=status]")).toBe("Saved on Lab.");
      expect(tokenNow.asked).toEqual([{ server: "lab", id: "claude-far", length: 12 }]);
      expect(sheet()!.querySelector("input")!.value).toBe("");
      await expect
        .poll(() => words("[data-old-login]"))
        .toBe("1 open chat still uses the old loginReload 1 chat");
      expect(one.main().textContent).not.toContain("No such account.");
      expect(one.main().querySelectorAll("[data-place]")).toHaveLength(1);
      expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(
        "fake-token-1",
      );

      // something on Lab writes the token before back: the page says it by itself, and claims no success
      one.loginsNow.book = bookOf(farLogin(before, [at("lab", "Lab", { other: true }), shed]));
      const other = "This server uses another login now";
      await expect.poll(() => sheet()!.textContent, { timeout: 8000 }).toContain(other);
      expect(sheet()!.textContent).not.toContain("Saved");
      expect(words("[data-old-login]")).toBeNull();
      const row = (server: string) =>
        one.main().querySelector(`[data-place=${server}]`)!.textContent;
      expect(row("lab")).toContain(other);
      expect(row("shed")).not.toContain(other);
    } finally {
      await one.close();
    }
  });
}

test("a read slower than the 5 s between two: its answer still counts, and none starts beside it", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ book: bookOf(farLogin(before, [at("lab", "Lab")])) });
  const holds: ReturnType<typeof holdReads>[] = [];
  try {
    await one.atAccount(before, "far@example.com");
    await options(one, "Lab");
    await userEvent.click(choice()!);

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    tokenNow.answer = () => {
      one.loginsNow.book = bookOf(farLogin(after, [at("lab", "Lab")]));
      const chats = [{ id: "a1", name: "Notes", rest: true }];
      const places = [{ server: "lab", provider: "claude-far", chats }];
      oldNow.read = { kind: "read", places, signing: false, silent: [] };
      return { kind: "saved" };
    };
    await save("fake-token-1");
    await expect.poll(() => words("form [role=status]")).toBe("Saved on Lab.");
    await expect.poll(() => words("[data-old-login]")).toContain("1 open chat");

    // the login before is back; another server does not answer, so each read takes long
    one.loginsNow.book = bookOf(farLogin(before, [at("lab", "Lab", { other: true })]));
    const logins = holdReads(loginsNow);
    oldNow.read = { kind: "read", places: [], signing: false, silent: [] };
    const old = holdReads(oldNow);
    holds.push(logins, old);
    for (let at = 0; at < 3; at++) await vi.advanceTimersByTimeAsync(5000);
    await expect.poll(() => [logins.held.length, old.held.length]).toEqual([1, 1]);

    logins.free();
    old.free();
    await expect.poll(() => sheet()!.textContent).toContain("This server uses another login now");
    expect(words("[data-old-login]")).toBeNull();

    // answered: the next one starts at the next 5 s
    await vi.advanceTimersByTimeAsync(5000);
    await expect.poll(() => logins.held.length).toBe(1);
  } finally {
    for (const hold of holds) hold.all();
    await one.close();
  }
});

test("a token that did not arrive: the dialog says why, and the account stays as it was", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ book: bookOf(farLogin(before, [at("lab", "Lab")])) });
  try {
    await one.atAccount(before, "far@example.com");
    await options(one, "Lab");
    await userEvent.click(choice()!);

    const error = "the server said no. The old token stays on Lab.";
    tokenNow.answer = () => ({ kind: "failed", error });
    await save("fake-token-1");
    await expect.poll(() => words("[role=alert]")).toBe("Could not save it: " + error);
    expect(sheet()?.querySelector("input")?.value).toBe("fake-token-1");
    expect(sheet()?.textContent).not.toContain("Saved");
  } finally {
    await one.close();
  }
});

test("a linked login Mission cannot write a token for has no such button", async () => {
  await page.viewport(390, 844);
  const lab = (signInLabel: string) => [at("lab", "Lab", { signInLabel })];
  const one = await openAccounts({
    book: bookOf(
      farLogin("sub:0123456789ab", lab("sub@example.com"), { kind: "subscription" }),
      farLogin("key:0123456789ab", lab("Key"), { kind: "apikey" }),
      farLogin("key:ba9876543210", lab("Codex key"), { kind: "apikey", harness: "codex" }),
    ),
  });
  try {
    for (const [key, name] of [
      ["sub:0123456789ab", "sub@example.com"],
      ["key:0123456789ab", "Key"],
      ["key:ba9876543210", "Codex key"],
    ] as const) {
      await one.atAccount(key, name);
      await options(one, "Lab");
      expect(sheet()?.querySelector("[data-action=signin]")).toBeTruthy();
      expect(choice()).toBeNull();
      await one.shut();
    }
  } finally {
    await one.close();
  }
});
