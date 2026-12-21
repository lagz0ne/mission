import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { loginFilter, openLogin, probeLogin } from "./account-book";
import type {
  AccountAdd,
  AccountAdded,
  AccountAddedOn,
  Login,
  LoginsRead,
} from "./account-contract";
import { loginBook, readLogins } from "./account-logins";
import { bridge } from "./bridge";
import { readHarnesses } from "./harness";
import { readProfiles } from "./profiles";
import { providers } from "./start-agent";

// Accounts > Add an account (docs/research/horrible-account/ux.md 5.1): the dialog's own cells and steps. The token or
// key pasted is never in a cell: the form gives it to the add, and the page forgets it.

/** The steps of the dialog, in order. */
export const ADD_STEPS = [
  "Harness",
  "Kind",
  "Server and name",
  "Sign in",
  "Check",
  "Put work on it",
] as const;

/** What the check found on one server: signed in there, signed out, not known, not seen yet; its room; why not. */
export type AddCheck = {
  server: string;
  name: string;
  state: "signedin" | "signedout" | "unknown" | "missing" | "failed";
  room: number | null;
  why: string;
};

/** The dialog as the human fills it: open, its step, each choice, what the add said and what the check found. */
export type AddDraft = {
  open: boolean;
  step: number;
  harness: AccountAdd["harness"];
  kind: AccountAdd["kind"];
  servers: string[];
  name: string;
  added: AccountAdded | null;
  checks: AddCheck[];
};

const closed: AddDraft = {
  open: false,
  step: 0,
  harness: "claude",
  kind: "subscription",
  servers: [],
  name: "",
  added: null,
  checks: [],
};

export const addDraft = data<AddDraft>({ label: "accounts.add.draft", initial: closed });

/** Opens the dialog at its first step, with nothing picked but this server; or closes it. */
export const openAdd = operation({
  label: "accounts.add.open",
  input: z.object({ open: z.boolean() }),
  depends: { draft: addDraft.controller, book: loginBook.controller },
  run: ({ draft, book }, { input }) => {
    if (!input.open) {
      draft.set({ ...draft.get(), open: false });
      return { kind: "closed" } as const;
    }

    const got = book.get();
    const home = got.kind === "read" ? got.servers.at(0)?.server : undefined;
    draft.set({ ...closed, open: true, servers: home ? [home] : [] });
    return { kind: "open" } as const;
  },
});

/** The choices after a change: Codex has no token (a subscription then); a token keeps one server, the last picked. */
const choiceOf = operation({
  label: "accounts.add.choice",
  run: (
    _,
    {
      input: { was, input },
    }: {
      input: {
        was: AddDraft;
        input: { harness?: AddDraft["harness"]; kind?: AddDraft["kind"]; servers?: string[] };
      };
    },
  ) => {
    const harness = input.harness ?? was.harness;
    const asked = input.kind ?? was.kind;
    const kind = harness === "codex" && asked === "token" ? "subscription" : asked;
    const servers = input.servers ?? was.servers;
    return {
      harness,
      asked,
      chosen: kind,
      servers: kind === "token" ? servers.slice(-1) : servers,
    };
  },
});

/**
 * Sets a choice of the dialog. Codex has no token kind; a token runs on one server, so it keeps the first picked. A
 * choice changed after the add starts again from it: the add is forgotten.
 */
export const setAdd = operation({
  label: "accounts.add.set",
  input: z.object({
    harness: z.optional(z.enum(["claude", "codex"])),
    kind: z.optional(z.enum(["subscription", "token", "apikey"])),
    servers: z.optional(z.array(z.string())),
    name: z.optional(z.string()),
  }),
  depends: { draft: addDraft.controller, choiceOf },
  run: ({ draft, choiceOf }, { input }) => {
    const was = draft.get();
    const { harness, asked, chosen: kind, servers } = choiceOf.run({ input: { was, input } });

    draft.set({
      ...was,
      harness,
      kind,
      servers,
      name: input.name ?? was.name,
      added: null,
      checks: [],
    });
    return kind === asked ? ({ kind: "set" } as const) : ({ kind: "kind" } as const);
  },
});

/** Goes to a step of the dialog (0 to 5). */
export const stepAdd = operation({
  label: "accounts.add.step",
  input: z.object({ step: z.number() }),
  depends: { draft: addDraft.controller },
  run: ({ draft }, { input }) => {
    const step = Math.max(0, Math.min(ADD_STEPS.length - 1, Math.round(input.step)));
    draft.set({ ...draft.get(), step });
    return { kind: "step", step } as const;
  },
});

/**
 * Adds the account the dialog holds, with the token or key pasted (move: off its other server first); then reads the
 * profiles (and with them the logins) and the harnesses again, so it shows. The answer is kept in the dialog.
 */
export const addAccount = operation({
  label: "accounts.add.tab",
  input: z.object({ secret: z.optional(z.string()), move: z.optional(z.boolean()) }),
  depends: {
    add: bridge.api["accounts.add"],
    draft: addDraft.controller,
    readProfiles,
    readHarnesses,
    providers: providers.controller,
  },
  run: async ({ add, draft, readProfiles, readHarnesses, providers }, { input }) => {
    const was = draft.get();
    const answer = await add
      .run({
        input: {
          harness: was.harness,
          kind: was.kind,
          servers: was.servers,
          name: was.name,
          ...(input.secret === undefined ? {} : { secret: input.secret }),
          ...(input.move ? { move: true } : {}),
        },
      })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    draft.set({ ...draft.get(), added: answer });
    if (answer.kind !== "added") return answer;

    // a new account shows on its harness in Engines > Harnesses too, and in the new-agent pickers
    providers.set(null);
    await Promise.all([readProfiles.run({ input: {} }), readHarnesses.run({ input: {} })]);
    return answer;
  },
});

/** Forgets what the add said (the token guard's Cancel): the dialog asks for the token again. */
export const forgetAdd = operation({
  label: "accounts.add.forget",
  input: z.object({}),
  depends: { draft: addDraft.controller },
  run: ({ draft }) => {
    draft.set({ ...draft.get(), added: null });
    return { kind: "forgot" } as const;
  },
});

/** A server the logins do not show the account on yet: why its read failed, else not seen yet. */
const missingOf = operation({
  label: "accounts.add.check.missing",
  run: (
    _,
    { input: { one, book } }: { input: { one: AccountAddedOn; book: LoginsRead } },
  ): AddCheck => {
    const servers = book.kind === "read" ? book.servers : [];
    const note = servers.find((at) => at.server === one.server)?.note;
    return {
      server: one.server,
      name: one.name,
      state: "missing",
      room: null,
      why: note || "Not seen yet. Read again in a moment.",
    };
  },
});

/** What the check says of one server: not added there, not seen yet (or why its read failed), or its sign-in and room. */
const checkOf = operation({
  label: "accounts.add.check.one",
  depends: { missingOf },
  run: (
    { missingOf },
    {
      input: { one, book, login },
    }: { input: { one: AccountAddedOn; book: LoginsRead; login: Login | undefined } },
  ): AddCheck => {
    const said = { server: one.server, name: one.name };
    if (one.state === "failed") return { ...said, state: "failed", room: null, why: one.why };

    const place = login?.places.find((at) => at.server === one.server && at.provider === one.id);
    if (!login || !place) return missingOf.run({ input: { one, book } });

    const room = login.room.left;
    const why = login.room.failed ? "Probe failed: " + login.room.failed.why : "";
    if (place.signedIn === false) {
      return {
        ...said,
        state: "signedout",
        room: null,
        why: "Paseo says its sign-in expired or was refused.",
      };
    }
    return { ...said, state: place.signedIn ? "signedin" : "unknown", room, why };
  },
});

/**
 * Checks the account on each server it was added on: the logins read again (a token probed once first), then each
 * server's word: signed in, signed out, not known, not seen yet, or why it failed; and its room.
 */
export const checkAdd = operation({
  label: "accounts.add.check",
  input: z.object({}),
  depends: { draft: addDraft.controller, readLogins, probeLogin, checkOf },
  run: async ({ draft, readLogins, probeLogin, checkOf }) => {
    const added = draft.get().added;
    if (added?.kind !== "added") return { kind: "none" } as const;

    let book = await readLogins.run({ input: {} });
    const placed = (server: string, id: string) =>
      book.kind === "read"
        ? book.logins.find((login) =>
            login.places.some((place) => place.server === server && place.provider === id),
          )
        : undefined;

    // a token's room comes from a probe: one now
    if (draft.get().kind === "token") {
      for (const one of added.servers) {
        const login = one.state === "added" ? placed(one.server, one.id) : undefined;
        if (!login) continue;
        await probeLogin.run({ input: { key: login.key, server: one.server, provider: one.id } });
        book = await readLogins.run({ input: {} });
      }
    }

    const checks = added.servers.map((one) =>
      checkOf.run({ input: { one, book, login: placed(one.server, one.id) } }),
    );
    draft.set({ ...draft.get(), checks });
    return { kind: "checked", checks } as const;
  },
});

/** "Put work on it" (filled by a later step) and Done: the dialog closes and the new login opens in the list. */
export const finishAdd = operation({
  label: "accounts.add.finish",
  input: z.object({}),
  depends: {
    draft: addDraft.controller,
    book: loginBook.controller,
    open: openLogin.controller,
    filter: loginFilter.controller,
  },
  run: ({ draft, book, open, filter }) => {
    const was = draft.get();
    draft.set({ ...was, open: false });

    const got = book.get();
    const first =
      was.added?.kind === "added"
        ? was.added.servers.find((one) => one.state === "added")
        : undefined;
    const login =
      first && got.kind === "read"
        ? got.logins.find((one) =>
            one.places.some(
              (place) => place.server === first.server && place.provider === first.id,
            ),
          )
        : undefined;
    if (!login) return { kind: "closed" } as const;

    filter.set("all");
    open.set(login.key);
    return { kind: "opened", key: login.key } as const;
  },
});

/**
 * Next: the last step closes the dialog (as Done); from "Server and name" a subscription's profiles are made first (once;
 * a refusal stays on the step); from "Sign in" the check runs. stopped: the add said no, and the step stays.
 */
export const nextAdd = operation({
  label: "accounts.add.next",
  input: z.object({}),
  depends: { draft: addDraft.controller, addAccount, checkAdd, finishAdd, stepAdd },
  run: async ({ draft, addAccount, checkAdd, finishAdd, stepAdd }) => {
    const was = draft.get();
    if (was.step === ADD_STEPS.length - 1) {
      finishAdd.run({ input: {} });
      return { kind: "done" } as const;
    }

    const makes = was.step === 2 && was.kind === "subscription" && was.added?.kind !== "added";
    if (makes && (await addAccount.run({ input: {} })).kind !== "added") {
      return { kind: "stopped" } as const;
    }

    stepAdd.run({ input: { step: was.step + 1 } });
    if (was.step === 3) await checkAdd.run({ input: {} });
    return { kind: "step" } as const;
  },
});
