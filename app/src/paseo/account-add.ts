import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { placeOpen, probeLogin } from "./account-book";
import type {
  AccountAdd,
  AccountAdded,
  AccountAddedOn,
  Login,
  LoginsRead,
} from "./account-contract";
import { actLogins, loginBook, readLogins } from "./account-logins";
import { bridge } from "./bridge";
import { readHarnesses } from "./harness";
import { signInDialog } from "./pair-dialog";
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

/**
 * The dialog as the human fills it: open, its step, each choice, what the add said and what the check found. gen counts
 * the drafts (an add that ends after its draft closed is dropped); busy: an add runs (the dialog stays open).
 */
export type AddDraft = {
  requestId?: string;
  sameRules?: boolean;
  home?: string;
  open: boolean;
  gen: number;
  busy: boolean;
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
  gen: 0,
  busy: false,
  step: 0,
  harness: "claude",
  kind: "subscription",
  servers: [],
  name: "",
  added: null,
  checks: [],
};

export const addDraft = data<AddDraft>({ label: "accounts.add.draft", initial: closed });

/** Whether an add made the account on at least one server. */
const addedSome = operation({
  label: "accounts.add.some",
  run: (_, { input: added }: { input: AccountAdded | null }) =>
    added?.kind === "added" && added.servers.some((one) => one.state === "added"),
});

/**
 * Opens the dialog on a new draft, with nothing picked but this server: at its first step, or at the next one when the
 * service is known (harness). Or closes it, not while an add runs.
 */
export const openAdd = operation({
  label: "accounts.add.open",
  input: z.object({ open: z.boolean(), harness: z.optional(z.enum(["claude", "codex"])) }),
  depends: { draft: addDraft.controller, book: loginBook.controller },
  run: ({ draft, book }, { input, random }) => {
    const was = draft.get();
    if (!input.open && was.busy) return { kind: "busy" } as const;
    if (!input.open) {
      draft.set({ ...was, open: false });
      return { kind: "closed" } as const;
    }

    const got = book.get();
    const home = got.kind === "read" ? got.home : "";
    const known = input.harness ? { harness: input.harness, step: 1 } : {};
    draft.set({
      ...closed,
      ...known,
      home,
      requestId: random.uuid(),
      open: true,
      gen: was.gen + 1,
      servers: home ? [home] : [],
    });
    return { kind: "open" } as const;
  },
});

/** The servers a kind can use: a token one (the last picked); a Codex key only this server (home). */
const usableOf = operation({
  label: "accounts.add.usable",
  run: (
    _,
    {
      input,
    }: {
      input: {
        harness: AddDraft["harness"];
        kind: AddDraft["kind"];
        servers: string[];
        home: string;
      };
    },
  ) => {
    const { harness, kind, servers, home } = input;
    const here = harness === "codex" && kind === "apikey";
    const usable = here ? servers.filter((one) => one === home) : servers;
    return kind === "token" ? usable.slice(-1) : usable;
  },
});

/**
 * The choices after a change: Codex has no token (a subscription then); a token keeps one server, the last picked; a
 * Codex key keeps only this server (home).
 */
const choiceOf = operation({
  label: "accounts.add.choice",
  depends: { usableOf },
  run: (
    { usableOf },
    {
      input: { was, input, home },
    }: {
      input: {
        was: AddDraft;
        input: { harness?: AddDraft["harness"]; kind?: AddDraft["kind"]; servers?: string[] };
        home: string;
      };
    },
  ) => {
    const harness = input.harness ?? was.harness;
    const asked = input.kind ?? was.kind;
    const kind = harness === "codex" && asked === "token" ? "subscription" : asked;

    const servers = usableOf.run({
      input: { harness, kind, servers: input.servers ?? was.servers, home },
    });
    return { harness, asked, chosen: kind, servers };
  },
});

/**
 * Sets a choice of the dialog. Codex has no token kind; a token runs on one server, so it keeps the first picked; a
 * kind only this server can take drops the others. A
 * choice changed after the add starts again from it: the add is forgotten.
 */
export const setAdd = operation({
  label: "accounts.add.set",
  input: z.object({
    harness: z.optional(z.enum(["claude", "codex"])),
    kind: z.optional(z.enum(["subscription", "token", "apikey"])),
    sameRules: z.optional(z.boolean()),
    servers: z.optional(z.array(z.string())),
    name: z.optional(z.string()),
  }),
  depends: { draft: addDraft.controller, book: loginBook.controller, choiceOf },
  run: ({ draft, book, choiceOf }, { input }) => {
    const was = draft.get();
    const got = book.get();
    const home = got.kind === "read" ? got.home : "";
    const {
      harness,
      asked,
      chosen: kind,
      servers,
    } = choiceOf.run({
      input: { was, input, home },
    });

    draft.set({
      ...was,
      harness,
      kind,
      servers,
      name: input.name ?? was.name,
      sameRules: input.sameRules ?? was.sameRules,
      added: null,
      checks: [],
    });
    return kind === asked ? ({ kind: "set" } as const) : ({ kind: "kind" } as const);
  },
});

/** Goes to a step of the dialog (0 to 5); not while an add runs. */
export const stepAdd = operation({
  label: "accounts.add.step",
  input: z.object({ step: z.number() }),
  depends: { draft: addDraft.controller },
  run: ({ draft }, { input }) => {
    if (draft.get().busy) return { kind: "busy" } as const;

    const step = Math.max(0, Math.min(ADD_STEPS.length - 1, Math.round(input.step)));
    draft.set({ ...draft.get(), step });
    return { kind: "step", step } as const;
  },
});

/** Why an answer did not put the token anywhere, in one line. */
const missOf = operation({
  label: "accounts.add.miss",
  run: (_, { input: answer }: { input: AccountAdded }) => {
    switch (answer.kind) {
      case "refused":
        return answer.why;
      case "failed":
        return answer.error;
      case "added":
        return answer.servers.map((one) => `Not saved on ${one.name}: ${one.why}.`).join(" ");
      case "elsewhere":
      case "adrift":
        return "";
    }
  },
});

/**
 * After a move left the token on no server (adrift), a try again or a put back that did not land keeps the recovery:
 * the server it left and both choices stay, with the new why. One that landed, or may have (unknown), takes over.
 */
const adriftOf = operation({
  label: "accounts.add.adrift",
  depends: { missOf },
  run: (
    { missOf },
    {
      input: { before, answer },
    }: { input: { before: Extract<AccountAdded, { kind: "adrift" }>; answer: AccountAdded } },
  ): Extract<AccountAdded, { kind: "added" | "adrift" | "elsewhere" }> => {
    // elsewhere: the token is on a server again, so the guard shows; adrift: the server's own word
    if (answer.kind === "elsewhere" || answer.kind === "adrift") return answer;
    if (answer.kind === "added" && answer.servers.some((one) => one.state !== "failed")) {
      return { ...answer, from: answer.from ?? before.from };
    }

    const left = `The token left ${before.from.name}, so it is on no server now.`;
    return { kind: "adrift", why: `${missOf.run({ input: answer })} ${left}`, from: before.from };
  },
});

/**
 * What the add says after a try again: each server that failed before takes its new word; the rest stay (one not known
 * stays not known). After adrift, see adriftOf. The first add is the answer as it is.
 */
const mergedOf = operation({
  label: "accounts.add.merged",
  depends: { adriftOf },
  run: (
    { adriftOf },
    { input }: { input: { before: AccountAdded | null; answer: AccountAdded } },
  ): AccountAdded => {
    const { before, answer } = input;
    if (before?.kind === "adrift") return adriftOf.run({ input: { before, answer } });
    if (before?.kind !== "added" || answer.kind !== "added") return answer;

    const servers = before.servers.map((one) =>
      one.state === "failed" ? (answer.servers.find((at) => at.server === one.server) ?? one) : one,
    );
    return { ...before, servers };
  },
});

/**
 * The servers an add asks: those picked; after an add, those that failed (try again); back: the server a move took the
 * token off (put it back).
 */
const targetOf = operation({
  label: "accounts.add.target",
  run: (_, { input: { was, back } }: { input: { was: AddDraft; back: boolean } }) => {
    const before = was.added?.kind === "added" ? was.added : null;
    if (back && was.added?.kind === "adrift") return { before, servers: [was.added.from.server] };

    const failed = before?.servers.flatMap((one) => (one.state === "failed" ? [one.server] : []));
    return { before, servers: failed ?? was.servers };
  },
});

/**
 * What the add asks: the draft's choices, on each server it picked; after an add, on those that failed (try again);
 * back: on the server a move took the token off.
 */
const askOf = operation({
  label: "accounts.add.ask",
  depends: { targetOf },
  run: (
    { targetOf },
    {
      input,
    }: {
      input: {
        was: AddDraft;
        secret: string | undefined;
        move: boolean | undefined;
        back: boolean | undefined;
      };
    },
  ) => {
    const { was, secret, move, back } = input;
    const { before, servers } = targetOf.run({ input: { was, back: back === true } });

    const subscription = () => {
      if (was.kind !== "subscription") return {};
      if (was.harness === "claude") {
        return { requestId: was.requestId, sameRules: was.sameRules ?? true };
      }
      return was.servers.some((server) => server !== was.home) ? { requestId: was.requestId } : {};
    };
    const ask: AccountAdd = {
      ...subscription(),
      harness: was.harness,
      kind: was.kind,
      servers,
      name: was.name,
      ...(secret === undefined ? {} : { secret }),
      ...(move ? { move: true } : {}),
    };
    return { before, ask };
  },
});

/**
 * Adds the account the dialog holds, with the token or key pasted (move: off its other server first); after an add that
 * failed on some servers, only on those (try again). Then reads the profiles (and with them the logins) and the
 * harnesses again, so it shows. The answer is kept in the dialog, unless the dialog moved to another draft meanwhile
 * (stale). failed: no server has it.
 */
export const addAccount = operation({
  label: "accounts.add.tab",
  input: z.object({
    secret: z.optional(z.string()),
    move: z.optional(z.boolean()),
    back: z.optional(z.boolean()),
  }),
  depends: {
    add: bridge.api["accounts.add"],
    draft: addDraft.controller,
    askOf,
    mergedOf,
    addedSome,
    readProfiles,
    readHarnesses,
    providers: providers.controller,
  },
  run: async (
    { add, draft, askOf, mergedOf, addedSome, readProfiles, readHarnesses, providers },
    { input },
  ) => {
    const was = draft.get();
    // not sure an earlier write arrived: nothing is written until Check again reads it (an Enter in the field too)
    if (was.added?.kind === "added" && was.added.servers.some((one) => one.state === "unknown")) {
      return { kind: "unsure" } as const;
    }
    const { ask } = askOf.run({
      input: { was, secret: input.secret, move: input.move, back: input.back },
    });
    draft.set({ ...was, busy: true });

    const answer = await add
      .run({ input: ask })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    if (draft.get().gen !== was.gen) return { kind: "stale" } as const;

    const added = mergedOf.run({ input: { before: was.added, answer } });
    draft.set({ ...draft.get(), added, busy: false });
    if (added.kind !== "added") return added;

    // a new account shows on its harness in Engines > Harnesses too, and in the new-agent pickers
    providers.set(null);
    await Promise.all([readProfiles.run({ input: {} }), readHarnesses.run({ input: {} })]);
    // not sure it arrived on some: nothing more is written there; Check again (recheckAdd) reads them
    if (added.servers.some((one) => one.state === "unknown")) return { kind: "unsure" } as const;
    return addedSome.run({ input: added })
      ? added
      : ({ kind: "failed", error: "Not added on any server: try again." } as const);
  },
});

/**
 * "Move leads first" (a token's move refused while leads run on it): the dialog closes, and the server row of the login
 * there opens on its Turn off, which moves them.
 */
export const leadsFirst = operation({
  label: "accounts.add.leads",
  input: z.object({ server: z.string(), provider: z.string(), sheet: z.boolean() }),
  depends: {
    draft: addDraft.controller,
    book: actLogins.controller,
    place: placeOpen.controller,
  },
  run: ({ draft, book, place }, { input }) => {
    draft.set({ ...draft.get(), open: false });

    const got = book.get();
    const login =
      got.kind === "read"
        ? got.logins.find((one) =>
            one.places.some((at) => at.server === input.server && at.provider === input.provider),
          )
        : undefined;
    if (!login) return { kind: "missing" } as const;

    place.set({ key: input.server + "/" + input.provider, sheet: input.sheet, action: "power" });
    return { kind: "opened", key: login.key } as const;
  },
});

/** Forgets what the add said (the token guard's Cancel): the dialog asks for the token again. */
export const forgetAdd = operation({
  label: "accounts.add.forget",
  input: z.object({}),
  depends: { draft: addDraft.controller },
  run: ({ draft }) => {
    const was = draft.get();
    // a partial add and a token on no server stay: the next paste tries again from them
    if (was.added?.kind === "added" || was.added?.kind === "adrift") {
      return { kind: "kept" } as const;
    }

    draft.set({ ...was, added: null });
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

/**
 * One server not known after an add, as the logins read again say: there (added; a token only by its fingerprint),
 * another token there or not there while that server read fine (failed), or still not known (its token unread).
 */
const foundWord = operation({
  label: "accounts.add.recheck.found",
  run: (
    _,
    {
      input: { one, login, token, read },
    }: {
      input: {
        one: AccountAddedOn;
        login: Login | undefined;
        token: boolean;
        read: boolean;
      };
    },
  ): AccountAddedOn => {
    if (!login) return read ? { ...one, state: "failed", why: "It did not arrive." } : one;
    if (!token || login.key === one.key) return { ...one, state: "added", why: "" };
    // a token known by no fingerprint: no login there can say it is this one
    if (!one.key) {
      const why = `Mission cannot tell this token from another one there. Look at its account on ${one.name}.`;
      return { ...one, why };
    }

    // a token login Mission names, with another fingerprint: another token is on it; else its token was not read
    return login.key.startsWith("tok:")
      ? { ...one, state: "failed", why: "Another token is on it." }
      : one;
  },
});

const settledOne = operation({
  label: "accounts.add.recheck.one",
  depends: { foundWord },
  run: (
    { foundWord },
    {
      input: { one, book, token },
    }: { input: { one: AccountAddedOn; book: LoginsRead; token: boolean } },
  ): AccountAddedOn => {
    if (one.state !== "unknown" || book.kind !== "read") return one;

    const login = book.logins.find((at) =>
      at.places.some((place) => place.server === one.server && place.provider === one.id),
    );
    const read = book.servers.some((at) => at.server === one.server && !at.note);
    return foundWord.run({ input: { one, login, token, read } });
  },
});

/**
 * The add after Check again: each server not known takes what the read says. A move whose token is then on no server
 * is adrift again, with both recovery choices.
 */
const settledOf = operation({
  label: "accounts.add.recheck.all",
  depends: { settledOne },
  run: (
    { settledOne },
    {
      input: { added, book, token },
    }: {
      input: {
        added: Extract<AccountAdded, { kind: "added" }>;
        book: LoginsRead;
        token: boolean;
      };
    },
  ): Extract<AccountAdded, { kind: "added" | "adrift" }> => {
    const servers = added.servers.map((one) => settledOne.run({ input: { one, book, token } }));
    const from = added.from;
    if (!from || servers.some((one) => one.state !== "failed")) return { ...added, servers };

    const names = servers.map((one) => one.name).join(", ");
    const why = `Not saved on ${names}: it did not arrive. The token left ${from.name}, so it is on no server now.`;
    return { kind: "adrift", why, from };
  },
});

/**
 * Check again, for an add not known to have arrived: the logins are read again, and nothing is written. none: no server
 * is in doubt; stale: the dialog moved to another draft meanwhile.
 */
export const recheckAdd = operation({
  label: "accounts.add.recheck",
  input: z.object({}),
  depends: {
    draft: addDraft.controller,
    readLogins,
    settledOf,
    readProfiles,
    readHarnesses,
    providers: providers.controller,
  },
  run: async ({ draft, readLogins, settledOf, readProfiles, readHarnesses, providers }) => {
    const was = draft.get();
    const added = was.added;
    if (added?.kind !== "added" || !added.servers.some((one) => one.state === "unknown")) {
      return { kind: "none" } as const;
    }

    const book = await readLogins.run({ input: {} });
    // a new draft, or a choice changed meanwhile (setAdd forgets the add): this answer is not theirs
    if (draft.get().added !== added) return { kind: "stale" } as const;
    const next = settledOf.run({ input: { added, book, token: was.kind === "token" } });
    draft.set({ ...draft.get(), added: next });

    // one that arrived shows on its harness and in the new-agent pickers too, as after an add
    const arrived = added.servers.some(
      (one, at) =>
        one.state === "unknown" && next.kind === "added" && next.servers[at]?.state === "added",
    );
    if (arrived) {
      providers.set(null);
      await Promise.all([readProfiles.run({ input: {} }), readHarnesses.run({ input: {} })]);
    }
    return { kind: "checked", added: next } as const;
  },
});

/** "Put work on it" (filled by a later step) and Done: the dialog closes and the new login opens in the list. */
export const finishAdd = operation({
  label: "accounts.add.finish",
  input: z.object({}),
  depends: {
    draft: addDraft.controller,
    book: actLogins.controller,
  },
  run: ({ draft, book }) => {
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
  depends: {
    draft: addDraft.controller,
    addAccount,
    checkAdd,
    finishAdd,
    stepAdd,
    addedSome,
    book: loginBook.controller,
    signInDialog,
    readLogins,
  },
  run: async ({
    draft,
    addAccount,
    checkAdd,
    finishAdd,
    stepAdd,
    addedSome,
    book,
    signInDialog,
    readLogins,
  }) => {
    const was = draft.get();
    if (was.step === ADD_STEPS.length - 1) {
      finishAdd.run({ input: {} });
      return { kind: "done" } as const;
    }

    const adding = () =>
      was.step === 2 && was.kind === "subscription" && !addedSome.run({ input: was.added });
    const makes = adding();
    if (makes && (await addAccount.run({ input: {} })).kind !== "added") {
      return { kind: "stopped" } as const;
    }

    const signIn = () => {
      const now = draft.get();
      const got = book.get();
      if (!now.open || now.gen !== was.gen || got.kind !== "read" || now.added?.kind !== "added") {
        return false;
      }

      const servers = now.added.servers;
      const linked = servers.find((one) => one.state === "added" && one.server !== got.home);
      if (!linked) return false;

      // For a single linked add, Cancel returns to its pending row.
      if (servers.length === 1) draft.set({ ...now, open: false });
      else stepAdd.run({ input: { step: 3 } });
      void readLogins.run({ input: { overview: true } });
      signInDialog.start({ server: linked.server, id: linked.id }, was.name.trim(), linked.name);
      return true;
    };
    if (makes && signIn()) return { kind: "step" } as const;

    stepAdd.run({ input: { step: was.step + 1 } });
    if (was.step === 3) await checkAdd.run({ input: {} });
    return { kind: "step" } as const;
  },
});
