import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Login, LoginBook, LoginsFrame } from "@/paseo/account-contract";
import { loginBook, readLogins } from "@/paseo/account-logins";
import { openRetire, retireDraft } from "@/paseo/account-retire";

import { fakeLogin, openAccounts, sizes, type Accounts } from "./accounts-place";

// The Accounts list as it comes (the human, 12-25: "Loading of accounts is super slow"): the last list at once, then
// each server's rows as it answers, in their places. No server holds the page, also not one that never answers.

const SERVERS = { home: "Loft", srv_a: "Box A", srv_b: "Box B" };

type Server = keyof typeof SERVERS;

/** One login on one server; `old`: its row is from an earlier read. */
const on = (server: Server, name: string, left: number, { age = 0, old = false } = {}): Login => {
  const login = fakeLogin("claude", name, left, age);
  const places = login.places.map((one) => ({
    ...one,
    server,
    serverName: SERVERS[server],
    ...(old ? { old: login.room.at } : {}),
  }));
  return { ...login, places };
};

const silent = (login: Login, servers: string): Login => ({
  ...login,
  room: { ...login.room, missed: { kind: "silent", servers } },
});

const bookOf = (
  logins: Login[],
  { reading = [], note = "" }: { reading?: Server[]; note?: string } = {},
): LoginBook => ({
  kind: "read",
  home: "home",
  logins,
  servers: Object.entries(SERVERS).map(([server, name]) => ({
    server,
    name,
    note: server === "srv_a" ? note : "",
  })),
  ...(reading.length ? { reading } : {}),
  note: "",
});

const old = { age: 300, old: true };

/** The list as it was at the last read, while each server is asked again. */
const before = () =>
  bookOf(
    [
      on("home", "ann@example.com", 70, old),
      on("srv_a", "bea@example.com", 50, old),
      on("srv_b", "cat@example.com", 30, old),
    ],
    { reading: ["home", "srv_a", "srv_b"] },
  );

/** A read a test sends frame by frame; `end` ends every read of it. */
function frames(first?: LoginBook) {
  const sends = new Set<(frame: LoginsFrame) => void>();
  const ended = Promise.withResolvers<void>();
  let now: LoginsFrame | undefined = first && { book: first, done: false };
  return {
    follow: async (send: (frame: LoginsFrame) => void) => {
      if (now) send(now);
      if (now?.done) return;
      sends.add(send);
      await ended.promise;
    },
    say: (book: LoginBook, done = false) => {
      now = { book, done };
      for (const send of sends) send(now);
      if (done) ended.resolve();
    },
    end: ended.resolve,
  };
}

/** The accounts' rows as they read, each with its height on the page. */
const rowsOf = (one: Accounts) =>
  one
    .rows()
    .filter((row) => row.textContent?.includes("@example.com"))
    .map((row) => ({
      text: row.textContent ?? "",
      top: Math.round(row.getBoundingClientRect().top),
    }));

const names = (one: Accounts) => rowsOf(one).map(({ text }) => text.split("@")[0]);

const status = (one: Accounts) => one.main().querySelector("[role=status]")?.textContent;

/** The list with rows from before and a silent server, on screens of one size. */
async function checkKept(one: Accounts, read: ReturnType<typeof frames>, shot: string) {
  await expect.poll(() => names(one), { timeout: 1_000 }).toEqual(["ann", "bea", "cat"]);
  const [first] = rowsOf(one);
  expect(first?.text).toContain("70% left");
  expect(first?.text).toContain("5 h ago");
  expect(one.main().textContent).toContain("Projects");
  const places = rowsOf(one).map((row) => row.top);
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: "zz-shots/kept-" + shot });

  // this server and box B answer: cat has the most left now, and still no row moves
  const bea = on("srv_a", "bea@example.com", 50, old);
  const fresh = [on("home", "ann@example.com", 20), bea, on("srv_b", "cat@example.com", 90)];
  read.say(bookOf(fresh, { reading: ["srv_a"] }));
  await expect.poll(() => rowsOf(one)[0]?.text).toContain("20% left");
  expect(rowsOf(one)[2]?.text).toContain("90% left");
  expect(rowsOf(one)[1]?.text).not.toContain("did not answer");
  expect(rowsOf(one).map((row) => row.top)).toEqual(places);

  // the time of box A is up: its row stays, and says why
  const last = [fresh[0]!, silent(bea, "Box A"), fresh[2]!];
  read.say(bookOf(last, { note: "no answer in 5 s" }), true);
  await expect.poll(() => rowsOf(one)[1]?.text).toContain("Box A did not answer");
  expect(rowsOf(one)[1]?.text).toContain("50% left");
  expect(rowsOf(one).map((row) => row.top)).toEqual(places);
  expect(one.main().textContent).not.toContain("Couldn’t read all accounts.");
  if (import.meta.env.VITE_SHOT) await page.screenshot({ path: "zz-shots/silent-" + shot });
}

for (const [width, height] of sizes) {
  test(
    "the list from before shows at once, and each server's answer changes its rows in their places, at " +
      width,
    async () => {
      await page.viewport(width, height);
      const read = frames(before());
      const one = await openAccounts({ follow: read.follow });
      try {
        await checkKept(one, read, width + ".png");
      } finally {
        read.end();
        await one.close();
      }
    },
  );
}

test("the first look ever shows this server's accounts when it answers, then each other server's under them", async () => {
  const read = frames();
  const one = await openAccounts({ follow: read.follow });
  try {
    await expect.poll(() => status(one)).toBe("Loading accounts…");
    // nothing that the first accounts would push down
    expect(one.main().textContent).not.toContain("Projects");
    expect(one.main().textContent).not.toContain("No accounts.");
    const ann = on("home", "ann@example.com", 90);
    read.say(bookOf([ann], { reading: ["srv_a", "srv_b"] }));
    await expect.poll(() => names(one)).toEqual(["ann"]);
    expect(status(one)).toBeUndefined();

    const [first] = rowsOf(one);

    read.say(bookOf([ann, on("srv_b", "cat@example.com", 20)], { note: "no answer in 5 s" }), true);
    await expect.poll(() => names(one)).toEqual(["ann", "cat"]);
    expect(rowsOf(one)[0]).toEqual(first);
    // box A has no row from before: one line says that some are missing
    expect(one.main().textContent).toContain("Couldn’t read all accounts.");
  } finally {
    read.end();
    await one.close();
  }
});

test("Remove waits for the read and closes when the only place shown is gone", async () => {
  // not a server's own sign-in: that one is not removed here
  const work = (login: Login): Login => ({
    ...login,
    places: login.places.map((one) => ({ ...one, provider: "claude-work" })),
  });
  const ann = work(on("home", "ann@example.com", 30, old));
  const read = frames(bookOf([ann], { reading: ["home", "srv_a"] }));
  const one = await openAccounts({ follow: read.follow, calls: {} });

  const draft = () => one.tab.resolve(retireDraft);
  try {
    await expect.poll(() => names(one)).toEqual(["ann"]);
    await one.router.navigate({ to: "/accounts/$login", params: { login: ann.key } });
    await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe("ann@example.com");

    const opened = one.tab.run(openRetire, { input: { key: ann.key, mode: "remove" } });
    await expect.poll(() => draft().open).toBe(true);
    // long enough to read the work of the place it knows: it does not
    await new Promise((done) => setTimeout(done, 300));
    expect(draft().rows).toBeNull();

    // the login is on box A too, and gone from this server
    read.say(bookOf([work(on("srv_a", "ann@example.com", 30))]), true);
    expect((await opened).kind).toBe("missing");
    expect(draft().open).toBe(false);

    const book = one.tab.resolve(loginBook);
    expect(book.kind === "read" && book.logins[0]?.places.map((place) => place.server)).toEqual([
      "srv_a",
    ]);
  } finally {
    read.end();
    await one.close();
  }
});

// The human goes on while a server is still read: closes the dialog of one account, and opens it on another. When the
// server answers, each ask that is over must leave the screen alone.
for (const [word, title] of [
  ["Move work here", "Move work to "],
  ["Remove", "Remove "],
] as const) {
  for (const [then, [width, height]] of [
    ["none comes back", sizes[0]],
    ["the one that is open stays", sizes[1]],
  ] as const) {
    test(`"${word}" opened on two accounts and closed while a server is still read: ${then}`, async () => {
      await page.viewport(width, height);
      const ready = (name: string, more = {}): Login => {
        const login = on("home", name, 60, more);
        const places = login.places.map((one) => ({ ...one, provider: login.key }));
        return { ...login, key: login.key + "-work", status: "ready", places };
      };
      const [ann, bea] = ["ann@example.com", "bea@example.com"];
      const read = frames(bookOf([ready(ann, old), ready(bea, old)], { reading: ["home"] }));
      const one = await openAccounts({ follow: read.follow, calls: {} });

      const text = () => one.dialog()?.textContent ?? "closed";
      const openOn = async (name: string) => {
        await one.atAccount(ready(name).key, name);
        await page.getByRole("main").getByRole("button", { name: word, exact: true }).click();
        await expect.poll(text).toContain(title + name);
        expect(text()).toContain("Reading the work");
      };
      try {
        await openOn(ann);
        await one.shut();
        await openOn(bea);
        await one.shut();
        const open = then !== "none comes back";
        if (open) await openOn(ann);

        read.say(bookOf([ready(ann), ready(bea)]), true);
        if (open) await expect.poll(text).not.toContain("Reading the work");
        for (let i = 0; i < 20; i++) {
          if (open) expect(text()).toContain(title + ann);
          else expect(text()).toBe("closed");
          await new Promise((done) => setTimeout(done, 20));
        }
      } finally {
        read.end();
        await one.close();
      }
    });
  }
}

test("an account's page draws a silent server's row, with no action on it: its other server's work, and with none only Try again", async () => {
  const home = on("home", "ann@example.com", 70);
  const [here] = home.places;
  const [away] = on("srv_a", "ann@example.com", 70, old).places;
  if (!here || !away) throw Error("no place");
  const note = "no answer in 5 s";
  const one = await openAccounts({ book: bookOf([{ ...home, places: [here, away] }], { note }) });

  const buttons = () =>
    [...one.main().querySelectorAll("button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent ?? "",
    );
  try {
    await one.atAccount(home.key, "ann@example.com");
    await expect.poll(buttons).toContain("Options for Loft");
    expect(buttons()).not.toContain("Options for Box A");
    expect(buttons()).toEqual(expect.arrayContaining(["Pause", "Remove"]));
    expect(one.main().textContent).toContain("Did not answer");

    // now the only server it is on is silent
    one.loginsNow.book = bookOf([{ ...home, places: [away] }], { note });
    await one.tab.run(readLogins, { input: {} });
    await expect.poll(buttons).toContain("Try againBox A did not answer");
    expect(one.main().querySelector("h1")?.textContent).toBe("ann@example.com");
    for (const word of ["Pause", "Remove", "Move work here", "Options for Box A"]) {
      expect(buttons()).not.toContain(word);
    }

    // the tap reads every server again, and it answers. The page's own later read may take the new book before a slower
    // tap, so both are in one turn
    const count = one.loginsNow.asked.length;
    const again = [...one.main().querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Try again"),
    );
    one.loginsNow.book = bookOf([on("srv_a", "ann@example.com", 70)]);
    again?.click();
    await expect
      .poll(() => one.loginsNow.asked.slice(count))
      .toContainEqual({ management: true, fresh: true });
    await expect.poll(buttons).toContain("Options for Box A");
    expect(buttons()).toEqual(expect.arrayContaining(["Pause", "Remove"]));
  } finally {
    await one.close();
  }
});

test("a page that opens may share a read that runs; Read again asks every server again", async () => {
  const one = await openAccounts();
  try {
    await one.atList();
    const lists = () => one.loginsNow.asked.filter((ask) => !ask.management);
    expect(lists().at(-1)).toEqual({});

    const count = lists().length;
    await page.getByRole("button", { name: "Read again" }).click();
    await expect.poll(() => lists().length).toBe(count + 1);
    expect(lists().at(-1)).toEqual({ fresh: true });
  } finally {
    await one.close();
  }
});

test.each(sizes)(
  "the first account replaces its outline in place at %i px",
  async (width, height) => {
    await page.viewport(width, height);
    const read = frames();
    const one = await openAccounts({ follow: read.follow });
    try {
      const shape = () => one.main().querySelector("[data-loading-row]");
      await expect.poll(() => shape()?.checkVisibility({ visibilityProperty: true })).toBe(true);
      expect(one.main().querySelectorAll("[role=status]")).toHaveLength(1);
      expect(status(one)).toBe("Loading accounts…");
      expect(shape()?.closest('[aria-hidden="true"]')).toBeTruthy();

      const box = (el?: Element | null) => el?.getBoundingClientRect().toJSON();
      const title = box(one.main().querySelector("h1"));
      const before = box(shape());

      read.say(bookOf([on("home", "ann@example.com", 90)]), true);
      await expect.poll(() => names(one)).toEqual(["ann"]);
      expect(shape()).toBeNull();
      expect(box(one.main().querySelector("h1"))).toEqual(title);
      expect(box(one.rows()[0])).toEqual(before);
    } finally {
      read.end();
      await one.close();
    }
  },
);
