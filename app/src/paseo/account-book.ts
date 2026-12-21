import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Login, LoginPlace, LoginsRead } from "./account-contract";
import { bridge } from "./bridge";
import { enginesDefaults, saveEngines } from "./engines";
import { readProfiles } from "./profiles";

// Accounts as logins, as a tab reads them (account-book.server.ts): each login once, with its servers.

/** The logins as last read; `loading` until the first read answers. */
export const loginBook = data<LoginsRead | { kind: "loading" }>({
  label: "accounts.logins",
  initial: { kind: "loading" },
});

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

    return login.kind === "token"
      ? ({ kind: "probe", place, label: "Probe now", why: "Never probed" } as const)
      : ({
          kind: "signin",
          place,
          label: "Sign in again",
          why: "Its usage does not read",
        } as const);
  },
});

/** The logins that need the human ("Needs you"), each with its fix, in the book's order. */
export const loginFixes = data<readonly { key: string; fix: LoginFix }[]>({
  label: "accounts.fixes",
  initial: [],
});

/** Keeps a read of the logins, and the fix each one needs. */
const keepLogins = operation({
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

/** Reads every server's logins through the server. */
export const readLogins = operation({
  label: "accounts.logins.read",
  input: z.object({}),
  depends: { read: bridge.api["accounts.book"], keepLogins },
  run: async ({ read, keepLogins }) => {
    const answer = await read
      .run({ input: {} })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    keepLogins.run({ input: answer });
    return answer;
  },
});

/** The tab, once it shows: it reads the logins when none are read yet, and the profiles unless a read is fresh. */
export const accountsKit = resource({
  label: "accounts.kit",
  depends: { book: loginBook.controller, readLogins, readProfiles },
  factory: ({ book, readLogins, readProfiles }) => {
    const self = {
      shows: (box: HTMLElement | null) => {
        if (!box) return undefined;
        if (book.get().kind === "loading") void readLogins.run({ input: {} });
        void readProfiles.run({ input: { automatic: true } });
        return undefined;
      },
    };
    return self;
  },
});

/** The login open in the detail (its key); null: the list alone (on a phone, the list shows). */
export const openLogin = data<string | null>({ label: "accounts.open", initial: null });

/** Opens a login in the detail, or goes back to the list (null). */
export const pickLogin = operation({
  label: "accounts.pick",
  input: z.object({ key: z.nullable(z.string()) }),
  depends: { open: openLogin.controller },
  run: ({ open }, { input }) => {
    open.set(input.key);
    return input.key === null ? ({ kind: "list" } as const) : ({ kind: "detail" } as const);
  },
});

/** The list's filter: "all", "h:<harness>" or "s:<server>". */
export const loginFilter = data<string>({ label: "accounts.filter", initial: "all" });

/** Shows the logins of one harness or one server, or all of them. */
export const filterLogins = operation({
  label: "accounts.filter.set",
  input: z.object({ filter: z.string() }),
  depends: { filter: loginFilter.controller },
  run: ({ filter }, { input }) => {
    filter.set(input.filter);
    return input.filter === "all" ? ({ kind: "all" } as const) : ({ kind: "some" } as const);
  },
});

/** The sheet of the rolling and the new-lead defaults is open. */
export const rollingOpen = data<boolean>({ label: "accounts.rolling.open", initial: false });

/** Opens or closes the sheet of the rolling and the new-lead defaults. */
export const openRolling = operation({
  label: "accounts.rolling.sheet",
  input: z.object({ open: z.boolean() }),
  depends: { sheet: rollingOpen.controller },
  run: ({ sheet }, { input }) => {
    sheet.set(input.open);
    return input.open ? ({ kind: "open" } as const) : ({ kind: "closed" } as const);
  },
});

/**
 * "Probe now" on a token login: its new room shows at once; then the logins are read again, so its word and a failed
 * probe's reason are the server's.
 */
export const probeLogin = operation({
  label: "accounts.probe.tab",
  input: z.object({ key: z.string(), server: z.string(), provider: z.string() }),
  depends: {
    probe: bridge.api["accounts.probe"],
    book: loginBook.controller,
    keepLogins,
    readLogins,
  },
  run: async ({ probe, book, keepLogins, readLogins }, { input }) => {
    const { key, server, provider } = input;
    const answer = await probe
      .run({ input: { server, provider } })
      .catch(() => ({ kind: "refused", why: "Connection lost. Refresh to try again." }) as const);
    const was = book.get();
    if (answer.kind === "probed" && was.kind === "read") {
      const logins = was.logins.map((one) =>
        one.key === key ? { ...one, room: answer.room } : one,
      );
      keepLogins.run({ input: { ...was, logins } });
    }

    await readLogins.run({ input: {} });
    return answer;
  },
});

/**
 * Puts an account in the rolling (last) or takes it out, by its profile id on this server; the rest of the defaults
 * stay as the mission config has them. Refused while the defaults are not read.
 */
export const useInRolling = operation({
  label: "accounts.rolling.use",
  input: z.object({ provider: z.string(), on: z.boolean() }),
  depends: { defaults: enginesDefaults.controller, saveEngines },
  run: async ({ defaults, saveEngines }, { input }) => {
    const got = defaults.get();
    if (got.kind !== "read") {
      return {
        kind: "refused",
        why: "The defaults are not read yet. Refresh to try again.",
      } as const;
    }

    const was = got.rotation?.rooms.map((one) => one.id) ?? [];
    const kept = was.filter((id) => id !== input.provider);
    const accounts = input.on ? [...kept, input.provider] : kept;
    return saveEngines.run({
      input: {
        lead: got.lead,
        mode: got.mode,
        thinking: got.thinking,
        rotation: accounts.length ? { accounts, switchAt: got.rotation?.switchAt ?? 95 } : null,
      },
    });
  },
});
