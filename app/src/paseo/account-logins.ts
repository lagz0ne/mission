import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Login, LoginBook, LoginPlace, LoginsRead } from "./account-contract";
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
 * The overview's logins as Accounts' list last read them: the server sends fewer than the management book, under
 * other keys (a home account as "<server>/<profile>"). An account page and More match the two by place.
 */
export const overviewBook = data<LoginsRead | { kind: "loading" }>({
  label: "accounts.overview",
  initial: { kind: "loading" },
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
    if (!place) return null;

    const why = "Signed out on " + out.map((one) => one.serverName).join(", ");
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

/** Keeps a read of the logins, and the fix each one needs. */
export const keepLogins = operation({
  label: "accounts.logins.keep",
  depends: { book: loginBook.controller, fixes: loginFixes.controller, signedOutFix, uncheckedFix },
  run: ({ book, fixes, signedOutFix, uncheckedFix }, { input }: { input: LoginsRead }) => {
    book.set(input);

    const logins = input.kind === "read" ? input.logins : [];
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

/** The logins with only what the servers said in this read: an action never goes by a row from before. */
export const freshLogins = operation({
  label: "accounts.logins.fresh",
  run: (_, { input: book }: { input: LoginsRead }): LoginsRead =>
    book.kind === "failed"
      ? book
      : {
          ...book,
          logins: book.logins.flatMap((login) => {
            const places = login.places.filter((one) => !one.old);
            return places.length ? [{ ...login, places }] : [];
          }),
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
