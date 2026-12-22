import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { EnginesRead, Login } from "./account-contract";
import { keepLogins, loginBook, readLogins } from "./account-logins";
import { bridge } from "./bridge";
import { enginesDefaults, saveEngines } from "./engines";
import { readProfiles } from "./profiles";

// The Accounts tab's own cells and actions; the logins themselves are in account-logins.ts.

/**
 * The tab, once it shows: it reads the logins (a sign-in may have changed them), and the profiles unless fresh. The
 * profile read reads the logins too, so each refresh reads them once.
 */
export const accountsKit = resource({
  label: "accounts.kit",
  depends: { readProfiles },
  factory: ({ readProfiles }) => {
    const self = {
      shows: (box: HTMLElement | null) => {
        if (!box) return undefined;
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

/** Whether the list's filter shows this login. */
export const filterShows = operation({
  label: "accounts.filter.shows",
  run: (_, { input }: { input: { filter: string; login: Login } }) => {
    const { filter, login } = input;
    return (
      filter === "all" ||
      filter === "h:" + login.harness ||
      login.places.some((place) => filter === "s:" + place.server)
    );
  },
});

/**
 * Opens a login from "Needs you": a filter that hides it is cleared first, so its detail shows (on a phone too).
 */
export const showLogin = operation({
  label: "accounts.show",
  input: z.object({ key: z.string() }),
  depends: {
    open: openLogin.controller,
    filter: loginFilter.controller,
    book: loginBook.controller,
    filterShows,
  },
  run: ({ open, filter, book, filterShows }, { input }) => {
    const got = book.get();
    const login = got.kind === "read" ? got.logins.find((one) => one.key === input.key) : undefined;
    open.set(input.key);
    if (!login || filterShows.run({ input: { filter: filter.get(), login } })) {
      return { kind: "shown" } as const;
    }

    filter.set("all");
    return { kind: "cleared" } as const;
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

type Rotation = Extract<EnginesRead, { kind: "read" }>["rotation"];

/** The rolling with these profiles put in (last, or first) or taken out; the fallback keeps none of the rolling's. */
const rollingNext = operation({
  label: "accounts.rolling.next",
  run: (
    _,
    {
      input,
    }: {
      input: { rotation: Rotation; providers: readonly string[]; on: boolean; first?: boolean };
    },
  ) => {
    const { rotation, providers, on, first } = input;
    const ids = rotation ? rotation.rooms.map((one) => one.id) : [];
    const kept = ids.filter((id) => !providers.includes(id));

    const accounts = !on ? kept : first ? [...providers, ...kept] : [...kept, ...providers];
    // taken out: out of the fallback too (a profile turned off there is no fallback)
    const fallback = (rotation ? rotation.fallback : []).filter(
      (id) => !accounts.includes(id) && (on || !providers.includes(id)),
    );
    return accounts.length
      ? { accounts, switchAt: rotation ? rotation.switchAt : 95, fallback }
      : null;
  },
});

/**
 * Puts an account in the rolling (last) or takes it out, by its profile ids on this server; it leaves the fallback,
 * which holds no rolling account. The rest of the defaults stay as the mission config has them. Refused while the
 * defaults are not read.
 */
export const useInRolling = operation({
  label: "accounts.rolling.use",
  input: z.object({
    providers: z.array(z.string()),
    on: z.boolean(),
    first: z.optional(z.boolean()),
    /** the account the default lead goes to instead (its model stays) */
    lead: z.optional(z.string()),
  }),
  depends: { defaults: enginesDefaults.controller, saveEngines, rollingNext },
  run: async ({ defaults, saveEngines, rollingNext }, { input }) => {
    const got = defaults.get();
    if (got.kind !== "read") {
      return {
        kind: "refused",
        why: "The defaults are not read yet. Refresh to try again.",
      } as const;
    }

    const { lead, ...change } = input;
    const rotation = rollingNext.run({ input: { rotation: got.rotation, ...change } });
    return saveEngines.run({
      input: {
        lead: lead ? { ...got.lead, provider: lead } : got.lead,
        mode: got.mode,
        thinking: got.thinking,
        rotation,
      },
    });
  },
});

/** What a server row of a login shows of its actions: its menu, or one action's form. */
export type PlaceAction = "menu" | "signin" | "token" | "power";

/**
 * The server row whose actions are open ("<server>/<provider>"), and which: under the row on a desktop, in a sheet on
 * a phone (sheet). null: none.
 */
export const placeOpen = data<{ key: string; sheet: boolean; action: PlaceAction } | null>({
  label: "accounts.place.open",
  initial: null,
});

/** Opens a server row's actions (or one of them), or closes them (key null). */
export const openPlace = operation({
  label: "accounts.place.menu",
  input: z.object({
    key: z.nullable(z.string()),
    sheet: z.boolean(),
    action: z.enum(["menu", "signin", "token", "power"]),
  }),
  depends: { open: placeOpen.controller },
  run: ({ open }, { input: { key, sheet, action } }) => {
    open.set(key === null ? null : { key, sheet, action });
    return key === null ? ({ kind: "closed" } as const) : ({ kind: "open" } as const);
  },
});
