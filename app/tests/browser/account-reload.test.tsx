import { afterEach, expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import type { OldChat } from "@/paseo/account-reload-contract";

import "@/style.css";

import { fakeBook, fakeLogin, openAccounts, sizes } from "./accounts-place";
import { oldNow } from "./paseo-side";

// After an account changed, its page and its server's sheet say how many open chats still run on the old login, with
// one button for those at rest. The server's side is account-reload.server.ts's own test. Every name is made up.

const chat = (name: string, rest = true): OldChat => ({ id: name, name, rest });

const say = (server: string, provider: string, chats: OldChat[]) => {
  oldNow.read = {
    kind: "read",
    places: chats.length ? [{ server, provider, chats }] : [],
    signing: false,
    silent: [],
  };
};

afterEach(() => {
  say("home", "claude-work", []);
  oldNow.reload = () => ({ kind: "done", failed: [] });
  oldNow.asked.length = 0;
});

const lines = (box: ParentNode) => [...box.querySelectorAll<HTMLElement>("[data-old-login]")];

const press = async (box: ParentNode) => {
  const button = lines(box)[0]?.querySelector("button");
  if (!button) throw Error("no button");
  await userEvent.click(button);
};

for (const [width, height] of sizes) {
  test(`at ${width}: the account's page counts the old chats; the button reloads those at rest, the working one after its turn`, async () => {
    await page.viewport(width, height);
    say("home", "claude-work", [chat("Notes"), chat("Orders"), chat("Fix the login", false)]);
    const one = await openAccounts();

    try {
      await one.atAccount("claude-work", "work@example.com");
      const line = () => lines(one.main())[0];
      const text = () => line()?.textContent;
      await expect
        .poll(text)
        .toBe("3 open chats still use the old loginAfter its turn: Fix the loginReload 2 chats");
      const box = line()?.getBoundingClientRect();
      expect(box?.right).toBeLessThanOrEqual(width);
      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ path: `../../.shots/reload-chats-${width}.png` });
      }
      // nothing reloads without the press
      expect(oldNow.asked).toEqual([]);

      oldNow.reload = () => {
        say("home", "claude-work", [chat("Fix the login", false)]);
        return { kind: "done", failed: [] };
      };
      await press(one.main());
      await expect
        .poll(text)
        .toBe("1 open chat still uses the old loginAfter its turn: Fix the login");
      expect(line()?.querySelector("button")).toBeNull();
      expect(oldNow.asked).toEqual([{ server: "home", provider: "claude-work" }]);

      // its turn ends: the button is there again, by itself; then nothing is left to say
      say("home", "claude-work", [chat("Fix the login")]);
      await expect
        .poll(text, { timeout: 8000 })
        .toBe("1 open chat still uses the old loginReload 1 chat");
      expect(oldNow.asked).toHaveLength(1);

      oldNow.reload = () => {
        say("home", "claude-work", []);
        return { kind: "done", failed: [] };
      };
      await press(one.main());
      await expect.poll(line).toBeUndefined();
    } finally {
      await one.close();
    }
  });
}

test("a linked server's account: its sheet says it too; a chat that did not reload is named, and stays", async () => {
  const book = fakeBook();
  const far = fakeLogin("claude", "far@example.com", 50, 1);
  book.logins.push({
    ...far,
    places: [{ ...far.places[0]!, server: "lab", serverName: "Lab", provider: "claude-far" }],
  });
  say("lab", "claude-far", [chat("Notes"), chat("Orders")]);
  const one = await openAccounts({ book });

  try {
    // another account has no old chat: no line
    await one.atAccount("claude-work", "work@example.com");
    expect(lines(document)).toEqual([]);

    await one.atAccount("claude-far", "far@example.com");
    await expect.poll(() => lines(one.main()).length).toBe(1);
    const options = one.main().querySelector('[aria-label="Options for Lab"]');
    if (!options) throw Error("no options");
    await userEvent.click(options);
    const sheet = () => document.querySelector("[data-place-sheet]");
    await expect
      .poll(() => lines(sheet() ?? document.createElement("i"))[0]?.textContent)
      .toBe("2 open chats still use the old loginReload 2 chats");

    oldNow.reload = () => {
      say("lab", "claude-far", [chat("Orders")]);
      return { kind: "done", failed: [{ name: "Orders", why: "no such session" }] };
    };
    await press(sheet() ?? document);
    await expect
      .poll(() => sheet()?.querySelector("[role=alert]")?.textContent)
      .toBe("Could not reload Orders: no such session");
    expect(lines(sheet() ?? document)[0]?.textContent).toBe(
      "1 open chat still uses the old loginReload 1 chat",
    );
    expect(oldNow.asked).toEqual([{ server: "lab", provider: "claude-far" }]);
  } finally {
    await one.close();
  }
});
