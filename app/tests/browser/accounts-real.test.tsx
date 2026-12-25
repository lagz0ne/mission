import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Harness, Login, LoginBook, LoginPlace } from "@/paseo/account-contract";
import { harnessRows } from "@/paseo/harness";

import { openAccounts, type Accounts } from "./accounts-place";

import "@/style.css";

// Books shaped as the real server's (release 9 on real data, 12-24): the overview names a row by its e-mail and reads
// its room; the management book names the same login "Claude" with no room, and lists seven harnesses with no login
// on each of three servers. A lead runs on a profile ("claude-work").

/** 23 letters, and 40 */
const short = "jordan.mitchell@mail.co";
const long = "alexandra.konstantinopoulou1@example.org";

const servers = [
  { server: "home", name: "Home", note: "" },
  { server: "srv_a", name: "Box A", note: "" },
  { server: "srv_b", name: "Box B", note: "" },
];

const nameOf = (server: string) => servers.find((one) => one.server === server)!.name;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const none = { left: null, resetsAt: "", source: "none", at: ago(0) } as const;

function place(server: string, provider: string, more: Partial<LoginPlace> = {}): LoginPlace {
  const base = { server, serverName: nameOf(server), provider, enabled: true, signedIn: null };
  return { ...base, leads: 0, chats: 0, ...more };
}

function login(
  key: string,
  harness: string,
  name: string,
  at: LoginPlace,
  more: Partial<Login> = {},
): Login {
  return {
    key,
    name,
    harness,
    kind: "subscription",
    status: "notchecked",
    room: none,
    places: [at],
    ...more,
  };
}

const harnesses = ["copilot", "opencode", "pi", "omp", "antigravity", "mistral", "muse"];

function books(): { book: LoginBook; managed: LoginBook } {
  const room = (left: number, minutes: number) =>
    ({ left, resetsAt: "", source: "usage", at: ago(minutes) }) as const;
  const book: LoginBook = {
    kind: "read",
    home: "home",
    logins: [
      login(
        "home/claude",
        "claude",
        short,
        place("home", "claude", { signInLabel: short, chats: 1 }),
        {
          room: room(49, 6),
        },
      ),
      login(
        "srv_a/codex",
        "codex",
        long,
        place("srv_a", "codex", { signInLabel: long, leads: 1 }),
        {
          room: room(70, 3),
        },
      ),
    ],
    github: [],
    servers,
    note: "",
  };
  const managed: LoginBook = {
    kind: "read",
    home: "home",
    logins: [
      login(
        "sub:1a2b3c4d5e6f",
        "claude",
        "Claude",
        place("home", "claude", { signedIn: true, chats: 1 }),
      ),
      login(
        "sub:6f5e4d3c2b1a",
        "codex",
        "Codex",
        place("srv_a", "codex", { signedIn: true, leads: 1 }),
      ),
      login("srv_a/claude", "claude", "Claude", place("srv_a", "claude")),
      login("srv_b/claude", "claude", "Claude", place("srv_b", "claude")),
      ...servers.flatMap(({ server }) =>
        harnesses.map((id) => login(server + "/" + id, id, "", place(server, id))),
      ),
    ],
    github: [],
    servers,
    note: "",
  };
  return { book, managed };
}

/** the page a row opens says the row's name, age and number */
async function checkOpens(one: Accounts, name: string, words: string[]) {
  await one.atList();
  await one.tap(one.rowOf(name), "left");
  await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe(name);
  for (const word of words) await expect.poll(() => one.main().textContent).toContain(word);

  one.router.history.back();
}

test("a row's page shows the row's name, age and number, not the management book's", async () => {
  const one = await openAccounts(books());

  try {
    await page.viewport(1400, 900);
    await checkOpens(one, short, ["49% left", "6 min ago"]);
    await checkOpens(one, long, ["70% left", "3 min ago"]);
  } finally {
    await one.close();
  }
});

test("More lists Claude and Codex logins with no row, told apart by machine; no login-less harness", async () => {
  const one = await openAccounts(books());

  try {
    await one.atList();
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");

    const others = one.rows().filter((row) => row.getAttribute("href")?.startsWith("/accounts/"));
    expect(others.map((row) => row.textContent)).toEqual(["ClaudeBox A", "ClaudeBox B"]);
    expect(one.main().textContent).not.toMatch(/Not known|copilot|opencode|muse/i);
  } finally {
    await one.close();
  }
});

test("a mission whose lead runs on a profile shows its service, not a key", async () => {
  const one = await openAccounts({ ...books(), leadProvider: "claude-work" });

  try {
    await one.atList();
    const row = one.rowOf("Orders");
    expect(row.querySelector("[title]")?.getAttribute("title")).toBe("Claude");
    expect(row.querySelector(".lucide-key-round, .lucide-key")).toBeNull();
  } finally {
    await one.close();
  }
});

test("on a phone a 23-letter e-mail fits, a 40-letter one is cut, each row 56 px; the page shows it whole", async () => {
  const one = await openAccounts(books());
  const name = (text: string) => one.rowOf(text).querySelector<HTMLElement>(".truncate")!;

  try {
    await page.viewport(390, 844);
    await one.atList();
    expect(name(short).scrollWidth).toBeLessThanOrEqual(name(short).clientWidth);
    expect(name(long).scrollWidth).toBeGreaterThan(name(long).clientWidth);

    for (const row of [one.rowOf(short), one.rowOf(long)]) {
      expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
      expect(row.getBoundingClientRect().height).toBeLessThan(64);
    }

    await one.tap(one.rowOf(long), "left");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe(long);
  } finally {
    await one.close();
  }
});

test("two rows that open one login: each page shows its own row, and only its own sign-in", async () => {
  const room = (left: number) => ({ left, resetsAt: "", source: "usage", at: ago(2) }) as const;
  const a = place("home", "claude", { signInLabel: "a@example.com", signedIn: false });
  const b = place("home", "claude-work", { signInLabel: "b@example.com", chats: 1 });
  const book: LoginBook = {
    kind: "read",
    home: "home",
    logins: [
      login("sub:1a2b3c4d5e6f", "claude", "a@example.com", a, { room: room(49) }),
      login("home/claude-work", "claude", "b@example.com", b, { room: room(70) }),
    ],
    github: [],
    servers,
    note: "",
  };
  const both = place("home", "claude", { signedIn: true });
  const managed: LoginBook = {
    ...book,
    logins: [
      {
        ...login("sub:1a2b3c4d5e6f", "claude", "Claude", both),
        places: [both, place("home", "claude-work", { signedIn: true })],
      },
    ],
  };
  const one = await openAccounts({ book, managed });
  const signIn = () =>
    [...one.main().querySelectorAll("button[data-row]")].some(
      (row) => row.textContent === "Sign in again",
    );

  try {
    await one.atList();
    await one.atAccount("home/claude-work", "b@example.com");
    await expect.poll(() => one.main().textContent).toContain("70% left");
    expect(signIn()).toBe(false);

    await one.atAccount("sub:1a2b3c4d5e6f", "a@example.com");
    await expect.poll(signIn).toBe(true);
  } finally {
    await one.close();
  }
});

test("one row with a refused place of another login: that login's page and More row ask for the sign-in", async () => {
  const room = { left: 60, resetsAt: "", source: "usage", at: ago(2) } as const;
  const row = {
    ...login(
      "sub:1a2b3c4d5e6f",
      "claude",
      "a@example.com",
      place("home", "claude", { signInLabel: "a@example.com" }),
      { room },
    ),
  };
  row.places = [...row.places, place("home", "work", { signedIn: false })];
  const book: LoginBook = {
    kind: "read",
    home: "home",
    logins: [row],
    github: [],
    servers,
    note: "",
  };
  const managed: LoginBook = {
    ...book,
    logins: [
      login("sub:1a2b3c4d5e6f", "claude", "Claude", place("home", "claude", { signedIn: true })),
      login("home/work", "claude", "Work", place("home", "work")),
    ],
  };
  const one = await openAccounts({ book, managed });
  const signIn = () =>
    [...one.main().querySelectorAll<HTMLElement>("button[data-row]")].find(
      (each) => each.textContent === "Sign in again",
    );

  try {
    await one.atList();
    await one.tap(one.rowOf("a@example.com"), "left");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("a@example.com");
    await expect.poll(() => one.main().textContent).toContain("60% left");
    expect(signIn()).toBeUndefined();

    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");
    expect(one.rowOf("Work").textContent).toContain("Sign in again");

    await one.tap(one.rowOf("Work"), "left");
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("Work");
    await expect.poll(signIn).toBeDefined();
    await one.tap(signIn()!, "left");
    await expect.poll(() => document.querySelector("[data-place-sheet]")).not.toBeNull();
    await one.shut();
  } finally {
    await one.close();
  }
});

test("More: switched-off harnesses stay under Harnesses; Claude, then Codex, then the rest, the machine on two of a name", async () => {
  const { book, managed } = books();
  managed.logins = [
    ...managed.logins.slice(0, 2),
    login("srv_b/copilot", "copilot", "", place("srv_b", "copilot", { chats: 1 })),
    login("srv_b/codex", "codex", "", place("srv_b", "codex", { enabled: false })),
    login("srv_a/claude", "claude", "Claude", place("srv_a", "claude"), {
      room: { left: 30, resetsAt: "", source: "usage", at: ago(2) },
    }),
    login("srv_b/claude", "claude", "Claude", place("srv_b", "claude")),
    ...servers.flatMap(({ server }) =>
      harnesses.map((id) =>
        login(server + "/" + id + "-off", id, "", place(server, id, { enabled: false })),
      ),
    ),
  ];
  const one = await openAccounts({ book, managed });

  try {
    await one.atList();
    await one.router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => one.main().textContent).toContain("Other accounts");

    const others = one.rows().filter((row) => row.getAttribute("href")?.startsWith("/accounts/"));
    const texts = others.map((row) => row.textContent ?? "");
    expect(texts).toHaveLength(4);
    for (const [at, start] of [
      "ClaudeBox A",
      "ClaudeBox B",
      "Codex on Box B",
      "copilot on Box B",
    ].entries()) {
      expect(texts[at]).toMatch(new RegExp("^" + start));
    }
    expect(others[0]!.textContent).toContain("Box A · 2 min ago");
    expect(others[1]!.textContent).toContain("Box B");

    // a harness row counts the models pinned, and says nothing with none
    const harness = (label: string, pins: string[]): Harness => ({
      id: label.toLowerCase(),
      label,
      inUse: true,
      pins,
      compact: { off: false, window: null, pct: null },
      compacts: false,
      models: [],
      servers: [],
    });
    one.tab.controller(harnessRows).set({
      kind: "read",
      harnesses: [harness("Claude", ["opus", "sonnet"]), harness("Copilot", [])],
      offline: [],
    });
    const pinned = () =>
      one
        .rows()
        .filter((row) => row.getAttribute("href")?.startsWith("/harnesses/"))
        .map((row) => row.textContent);
    await expect.poll(pinned).toEqual(["Claude2 pinned", "Copilot"]);
  } finally {
    await one.close();
  }
});
