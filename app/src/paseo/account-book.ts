import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { EnginesRead, EnginesSaved } from "./account-contract";
import { keepLogins, loginBook, readLogins } from "./account-logins";
import { bridge } from "./bridge";
import { knownEngines, saveEngines } from "./engines";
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

/**
 * Where a login's profiles here stand in the rolling, in words: the place of the first, "out now" when a new lead passes
 * it by; only the fallback (a lead goes there when every rolling account is out); or neither.
 */
export const rollingWords = resource({
  label: "accounts.rolling.words",
  factory: () => (rotation: Rotation, local: readonly string[]) => {
    const rooms = rotation?.rooms ?? [];
    const first = rooms.find((one) => local.includes(one.id));
    if (first) return "Place " + (rooms.indexOf(first) + 1) + (first.out ? " · out now" : "");

    return rotation?.fallback.some((one) => local.includes(one)) ? "Fallback" : "Not in rolling";
  },
});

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
  depends: { knownEngines, saveEngines, rollingNext },
  run: async ({ knownEngines, saveEngines, rollingNext }, { input }) => {
    const { lead, ...change } = input;
    const put = async (): Promise<EnginesSaved> => {
      const got = await knownEngines.run();
      if (got.kind === "failed" && "wrong" in got) return { kind: "refused", why: got.error };
      if (got.kind !== "read") {
        return { kind: "refused", why: "The defaults are not read yet. Refresh to try again." };
      }

      const rotation = rollingNext.run({ input: { rotation: got.rotation, ...change } });
      return saveEngines.run({
        input: {
          lead: lead ? { ...got.lead, provider: lead } : got.lead,
          mode: got.mode,
          thinking: got.thinking,
          rotation,
        },
      });
    };

    // the file changed since the page read it: the same button once more, on what it says now
    const said = await put();
    return said.kind === "refused" && said.changed ? put() : said;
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
