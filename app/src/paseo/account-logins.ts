import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  type Login,
  type LoginBook,
  type LoginPlace,
  type LoginsRead,
  UNPAID,
} from "./account-contract";
import { bridge } from "./bridge";
import { readTurns } from "./read-turns";

// Accounts as logins, as a tab reads them (account-book.server.ts): each login once, with its servers. Apart from the
// tab's own cells, so a profile read (profiles.ts) reads them again too.

/** The logins as last read; `loading` until the first read answers. */
export const loginBook = data<LoginsRead | { kind: "loading" }>({
  label: "accounts.logins",
  initial: { kind: "loading" },
});

/**
 * The logins an action goes by, of the same read: with no row of a server that did not answer it (freshLogins). The
 * pages draw loginBook, which has those rows too, as they were.
 */
export const actLogins = data<LoginsRead | { kind: "loading" }>({
  label: "accounts.logins.act",
  initial: { kind: "loading" },
});

/**
 * The overview's logins as Accounts' list last read them: the server sends fewer than the management book, under
 * other keys (a home account as "<server>/<profile>"). An account page and More match the two by place.
 */
export const overviewBook = data<LoginsRead | { kind: "loading" }>({
  label: "accounts.overview",
  initial: { kind: "loading" },
});

export const selection = z.array(
  z.object({ server: z.string(), provider: z.string(), mail: z.string() }),
);

export type Selection = z.infer<typeof selection>;

/** A key can gain places or change hands during a read. Keep the places chosen at the tap and
 * the mail the overview showed there (management often has no mail). Later reads can only narrow it. */
export const actionPlaces = resource({
  label: "accounts.logins.selection",
  depends: { overview: overviewBook.controller },
  factory: ({ overview }) => {
    const email = z.email();
    const identity = (at: LoginPlace) => {
      const same = (one: Pick<LoginPlace, "server" | "provider">) =>
        one.server === at.server && one.provider === at.provider;
      const mail = (one?: LoginPlace) =>
        email.safeParse(one?.signInLabel?.trim().toLowerCase()).data ?? "";

      const book = overview.get();
      const rows = book.kind === "read" ? book.logins : [];
      const shown = rows.flatMap((one) => one.places).find(same);
      return { same, shown: mail(shown), managed: mail(at) };
    };

    const pick = (places: Login["places"], previous?: Selection) =>
      places.map((at) => {
        const { same, shown, managed } = identity(at);
        const mail = previous?.find(same)?.mail || shown || managed;
        return { server: at.server, provider: at.provider, mail };
      });
    const within = (places: Login["places"], selected?: Selection) => {
      if (!selected) return places;
      return places.filter((at) => {
        const { same, shown, managed } = identity(at);
        const before = selected.find(same);
        if (!before) return false;
        return !before.mail || [managed, shown].every((now) => !now || now === before.mail);
      });
    };
    return { pick, within };
  },
});

/** Whether the newest read of the overview still runs: its rows show meanwhile, as each server answers. */
export const overviewReads = data<boolean>({ label: "accounts.overview.reads", initial: false });

/** Whether the newest read of the logins (loginBook) still runs; `late`: it has had no answer for LATE_MS. */
export const loginsWait = data<"none" | "running" | "late">({
  label: "accounts.logins.wait",
  initial: "none",
});

/** The server gives each server 5 s (account-book.server.ts, HOST_MS): an answer after this long may never come. */
const LATE_MS = 8_000;

/** What a login needs from the human, and on which of its servers: a new sign-in, a new token or key, or a probe. */
export type LoginFix = {
  kind: "signin" | "token" | "probe";
  place: LoginPlace;
  label: string;
  why: string;
};

/** A login signed out on a server: a subscription signs in again there; a token or a key is pasted again. */
const signedOutFix = operation({
  label: "accounts.fix.signedout",
  run: (_, { input: login }: { input: Login }) => {
    const out = login.places.filter((one) => one.signedIn === false);
    const [place] = out;
    // a plan that ended needs no new sign-in
    if (!place || login.room.failed?.why === UNPAID) return null;

    const why = "Signed out on " + [...new Set(out.map((one) => one.serverName))].join(", ");
    switch (login.kind) {
      case "token":
        return { kind: "token", place, label: "Paste a new token", why } as const;
      case "apikey":
        return { kind: "token", place, label: "Paste a new key", why } as const;
      case "subscription":
        return { kind: "signin", place, label: "Sign in again", why } as const;
    }
  },
});

/** A login whose room is not known: a token is probed (again, when its last probe failed); another signs in again. */
const uncheckedFix = operation({
  label: "accounts.fix.unchecked",
  run: (_, { input: login }: { input: Login }) => {
    const place = login.places.find((one) => one.enabled) ?? login.places[0];
    if (!place) return null;

    const { failed } = login.room;
    if (login.kind === "token" && failed) {
      return {
        kind: "probe",
        place,
        label: "Probe now",
        why: "Probe failed: " + failed.why,
      } as const;
    }
    if (login.status !== "notchecked") return null;
    if (login.kind === "token") {
      return { kind: "probe", place, label: "Probe now", why: "Never probed" } as const;
    }

    // a sign-in fixes nothing where Paseo gives no usage of the harness at all: none is offered there
    const where = login.places.find((one) => one.enabled && one.usage !== "none");
    return where
      ? ({
          kind: "signin",
          place: where,
          label: "Sign in again",
          why: "Its usage does not read",
        } as const)
      : null;
  },
});

/** The logins that need the human ("Needs you"), each with its fix, in the book's order. */
export const loginFixes = data<readonly { key: string; fix: LoginFix }[]>({
  label: "accounts.fixes",
  initial: [],
});

/**
 * The logins with only what the servers said in this read: an action never goes by a row of a server that did not
 * answer. While the read runs, the rows of the servers it still waits for are in: an action that starts then waits too.
 */
export const freshLogins = operation({
  label: "accounts.logins.fresh",
  run: (_, { input: book }: { input: LoginsRead }): LoginsRead => {
    if (book.kind === "failed") return book;

    const waits = new Set(book.reading);
    return {
      ...book,
      logins: book.logins.flatMap((login) => {
        const places = login.places.filter((one) => !one.old || waits.has(one.server));
        return places.length ? [{ ...login, places }] : [];
      }),
    };
  },
});

/** The servers a login is on that did not answer the last read, each with why: an action does nothing there. */
export const silentPlaces = operation({
  label: "accounts.logins.silent",
  depends: { book: loginBook.controller, act: actLogins.controller },
  run: ({ book, act }, { input: key }: { input: string }) => {
    const [all, now] = [book.get(), act.get()];
    if (all.kind !== "read" || now.kind !== "read") return [];

    const on = (logins: readonly Login[]) =>
      new Set(logins.find((one) => one.key === key)?.places.map((one) => one.server));
    const answered = on(now.logins);
    const silent = [...on(all.logins)].filter((one) => !answered.has(one));
    return all.servers
      .filter((one) => silent.includes(one.server))
      .map(({ server, name, note }) => ({ server, name, why: note }));
  },
});

/** Keeps a read of the logins: all to show, the ones an action goes by, and the fix each of those needs. */
export const keepLogins = operation({
  label: "accounts.logins.keep",
  depends: {
    book: loginBook.controller,
    act: actLogins.controller,
    fixes: loginFixes.controller,
    freshLogins,
    signedOutFix,
    uncheckedFix,
  },
  run: (
    { book, act, fixes, freshLogins, signedOutFix, uncheckedFix },
    { input }: { input: LoginsRead },
  ) => {
    const fresh = freshLogins.run({ input });
    book.set(input);
    act.set(fresh);

    const logins = fresh.kind === "read" ? fresh.logins : [];
    fixes.set(
      logins.flatMap((login) => {
        const fix = signedOutFix.run({ input: login }) ?? uncheckedFix.run({ input: login });
        return fix ? [{ key: login.key, fix }] : [];
      }),
    );
  },
});

/** The book of a read as it comes: `show` gets it after each server's answer, but for the last, which is returned. */
const followBook = operation({
  label: "accounts.logins.follow",
  depends: { follow: bridge.api["accounts.follow"] },
  run: async (
    { follow },
    {
      input: { ask, show },
    }: {
      input: { ask: { management?: boolean; fresh?: boolean }; show: (book: LoginBook) => void };
    },
  ): Promise<LoginsRead> => {
    const lost = { kind: "failed", error: "Connection lost. Refresh to try again." } as const;
    try {
      for await (const { book, done } of await follow.run({ input: ask })) {
        if (done) return book;
        show(book);
      }
      return lost;
    } catch {
      return lost;
    }
  },
});

/**
 * Reads every server's logins through the server, and shows them as each server answers; an older read that ends late
 * never undoes a newer one. The answer has only what the servers said now (freshLogins). `automatic`: a page that
 * opens may share a read that runs; else (after a change) every server is read again.
 */
export const readLogins = operation({
  label: "accounts.logins.read",
  input: z.object({ overview: z.optional(z.boolean()), automatic: z.optional(z.boolean()) }),
  depends: {
    followBook,
    freshLogins,
    keepLogins,
    turns: readTurns,
    overview: overviewBook.controller,
    reads: overviewReads.controller,
    wait: loginsWait.controller,
  },
  run: async (
    { followBook, freshLogins, keepLogins, turns, overview, reads, wait },
    { input, clock },
  ) => {
    const mine = turns.start(input.overview ? "overview" : "logins");
    const answered = new AbortController();
    if (input.overview) {
      reads.set(true);
    } else {
      wait.set("running");
      void clock.sleep(LATE_MS, answered.signal).then(
        () => mine.newest() && wait.set("late"),
        () => undefined,
      );
    }

    const keep = (book: LoginsRead) => {
      if (!mine.newest()) return;
      if (input.overview) overview.set(book);
      else keepLogins.run({ input: book });
    };
    const fresh = input.automatic ? {} : { fresh: true };
    const ask = input.overview ? fresh : { management: true, ...fresh };
    const answer = await followBook.run({ input: { ask, show: keep } });
    answered.abort();
    // also when the keeping fails: the menu does not wait for a read that has ended
    try {
      keep(answer);
    } finally {
      mine.end();
      if (mine.newest() && input.overview) reads.set(false);
      else if (mine.newest()) wait.set("none");
    }
    return freshLogins.run({ input: answer });
  },
});

/** Reads the logins once more while something may change: not while a read runs, for its answer would be dropped. */
export const watchLogins = operation({
  label: "accounts.logins.watch",
  input: z.object({}),
  depends: { readLogins, turns: readTurns },
  run: async ({ readLogins, turns }) => {
    if (!turns.running("logins")) await readLogins.run({ input: {} });
  },
});
