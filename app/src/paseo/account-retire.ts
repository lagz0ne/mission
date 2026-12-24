import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { useInRolling } from "./account-book";
import type { EnginesRead, Login, LoginBook, LoginStatus } from "./account-contract";
import { loginBook, readLogins } from "./account-logins";
import { followWord, type MoveView, serverMove } from "./account-move";
import type { Work, WorkRead } from "./account-move-contract";
import type { AccountRetired, RetireAsk } from "./account-retire-contract";
import { bridge } from "./bridge";
import { knownEngines } from "./engines";

// Accounts > Hand-over (docs/research/horrible-account/ux.md 5.5): pause, remove, or take an account off a server. Its
// leads and chats move first, each to an account on its own server (a lead cannot change server), each verified. The
// account changes on a server only when every move from it there is verified (account-retire.server.ts).

/** The steps of the dialog, in order. */
export const RETIRE_STEPS = ["What runs on it", "Where it goes", "Confirm", "Hand over"] as const;

/** pause: off on every server; remove: off every server; takeoff: off one server, the rest stay. */
export type RetireMode = "pause" | "remove" | "takeoff";

/** Where the work goes: rolling picks (the account with most room on its server), one account for all, each its own. */
export type RetireHow = "roll" | "one" | "each";

/** An account work may go to on one server: another login of the same harness, ready or low, on there and on. */
export type Taker = {
  server: string;
  provider: string;
  key: string;
  name: string;
  room: number | null;
};

/** One lead or chat on the account: its server, and the profile it goes to ("" when no account there can take it). */
export type RetireRow = Work & { server: string; serverName: string; to: string };

/**
 * One profile's change on one server: waits (a move from it waits for its turn), held (a move from it failed: it
 * does not change), done, failed, or unknown (Paseo's answer did not come: check again).
 */
export type RetireChange = {
  server: string;
  serverName: string;
  provider: string;
  state: "waits" | "held" | "done" | "failed" | "unknown";
  said: string;
};

/**
 * The dialog: the login (key), how it retires (mode; takeoff: from server), its step; the work on it (null while
 * read), why a server shows none; the accounts that may take the work and the ones that may not (with their word);
 * where the work goes; the tick to delete its login folder; each move's line and each change's line. gen counts the
 * dialogs; busy: the hand-over runs.
 */
export type RetireDraft = {
  open: boolean;
  gen: number;
  key: string;
  /** the login's harness: the default lead goes to it when no account is left in the rolling */
  harness: string;
  mode: RetireMode;
  server: string;
  step: number;
  rows: RetireRow[] | null;
  notes: { server: string; name: string; why: string }[];
  takers: Taker[];
  blocked: { key: string; name: string; word: LoginStatus }[];
  how: RetireHow;
  one: string;
  wipe: boolean;
  lines: MoveView[];
  changes: RetireChange[];
  /** why the profiles could not leave the rolling ("" when they did, or none was in it) */
  rolled: string;
  busy: boolean;
};

const closed: RetireDraft = {
  open: false,
  gen: 0,
  key: "",
  harness: "",
  mode: "pause",
  server: "",
  step: 0,
  rows: null,
  notes: [],
  takers: [],
  blocked: [],
  how: "roll",
  one: "",
  wipe: false,
  lines: [],
  changes: [],
  rolled: "",
  busy: false,
};

export const retireDraft = data<RetireDraft>({ label: "accounts.retire.draft", initial: closed });

/** The places a hand-over changes: takeoff, the ones on its server; else every one. */
export const placesOf = operation({
  label: "accounts.retire.places",
  run: (_, { input }: { input: { login: Login; mode: RetireMode; server: string } }) =>
    input.mode === "takeoff"
      ? input.login.places.filter((one) => one.server === input.server)
      : input.login.places,
});

/**
 * The login a hand-over opens on, and the places it changes. missing: it is not in the list, or not there; own: a
 * remove or take off of the harness's own login (only a pause is offered for it).
 */
export const retireTarget = operation({
  label: "accounts.retire.target",
  depends: { placesOf },
  run: (
    { placesOf },
    {
      input,
    }: {
      input: {
        book: LoginBook;
        key: string;
        mode?: RetireMode | undefined;
        server?: string | undefined;
      };
    },
  ) => {
    const login = input.book.logins.find((one) => one.key === input.key);
    const mode = input.mode ?? "pause";
    const server = input.server ?? "";
    const places = login ? placesOf.run({ input: { login, mode, server } }) : [];
    if (!login || !places.length) return { kind: "missing" } as const;

    // the harness's own login cannot be removed: say so before any work moves
    const own = mode !== "pause" && places.some((one) => one.provider === login.harness);
    return own
      ? ({ kind: "own" } as const)
      : ({ kind: "found", login, mode, server, places } as const);
  },
});

/**
 * The accounts that may take the work on these servers: the other logins of the harness, ready or low, with a place
 * there that is on. blocked: the rest of the harness's logins on these servers, with their word.
 */
export const takersOf = operation({
  label: "accounts.retire.takers",
  run: (_, { input }: { input: { book: LoginBook; login: Login; servers: readonly string[] } }) => {
    const { book, login, servers } = input;
    const others = book.logins.filter(
      (one) =>
        one.key !== login.key &&
        one.harness === login.harness &&
        one.places.some((at) => servers.includes(at.server)),
    );

    const fit = (one: Login) => one.status === "ready" || one.status === "low";
    const takers: Taker[] = others.filter(fit).flatMap((one) =>
      one.places
        .filter((at) => at.enabled && at.signedIn !== false && servers.includes(at.server))
        .map((at) => ({
          server: at.server,
          provider: at.provider,
          key: one.key,
          name: one.name,
          room: one.room.left,
        })),
    );
    const blocked = others
      .filter((one) => !takers.some((taker) => taker.key === one.key))
      .map((one) => ({ key: one.key, name: one.name, word: one.status }));
    return { takers, blocked };
  },
});

/** Where each row goes, by how: the account with most room on its server, the one picked for all, or its own pick. */
export const routeRows = operation({
  label: "accounts.retire.route",
  run: (
    _,
    {
      input,
    }: {
      input: { rows: readonly RetireRow[]; takers: readonly Taker[]; how: RetireHow; one: string };
    },
  ) => {
    const { rows, takers, how, one } = input;
    const most = (server: string) =>
      takers
        .filter((taker) => taker.server === server)
        .reduce<Taker | undefined>(
          (best, taker) => (best && (best.room ?? -1) >= (taker.room ?? -1) ? best : taker),
          undefined,
        )?.provider ?? "";
    const there = (row: RetireRow, key: string) =>
      takers.find((taker) => taker.server === row.server && taker.key === key)?.provider ?? "";
    const valid = (row: RetireRow) =>
      takers.some((taker) => taker.server === row.server && taker.provider === row.to);

    return rows.map((row) => {
      if (how === "one") return { ...row, to: there(row, one) };
      return how === "each" && valid(row) ? row : { ...row, to: most(row.server) };
    });
  },
});

/** Reads the work on each place (one that fails says why): the leads and chats on that profile now. */
const readRetire = operation({
  label: "accounts.retire.read",
  depends: { work: bridge.api["accounts.work"] },
  run: async ({ work }, { input: places }: { input: Login["places"] }) => {
    const rows: RetireRow[] = [];
    const notes: RetireDraft["notes"] = [];
    const lost = "Connection lost. Refresh to try again.";
    for (const place of places) {
      const read = await work
        .run({ input: { server: place.server, to: place.provider } })
        .catch((): WorkRead => ({ kind: "failed", error: lost }));
      if (read.kind !== "read") {
        const why = read.kind === "refused" ? read.why : read.error;
        notes.push({ server: place.server, name: place.serverName, why });
        continue;
      }

      const here = read.work.filter((one) => one.on === place.provider);
      rows.push(
        ...here.map((one) => ({
          ...one,
          server: place.server,
          serverName: place.serverName,
          to: "",
        })),
      );
    }
    return { rows, notes };
  },
});

/** Whether a hand-over is still on: it runs, or a move of it waits for its turn. */
const handOn = operation({
  label: "accounts.retire.on",
  run: (_, { input: was }: { input: RetireDraft }) =>
    was.busy || was.lines.some((line) => line.state === "waits"),
});

/**
 * Opens the dialog on a login, to pause, remove or take off a server (its work read at once); or closes it (key
 * null; not while the hand-over runs). missing: the login is not in the list, or not on that server; stale: another
 * dialog opened while the work was read.
 */
export const openRetire = operation({
  label: "accounts.retire.open",
  input: z.object({
    key: z.nullable(z.string()),
    mode: z.optional(z.enum(["pause", "remove", "takeoff"])),
    server: z.optional(z.string()),
  }),
  depends: {
    draft: retireDraft.controller,
    book: loginBook.controller,
    handOn,
    retireTarget,
    takersOf,
    readRetire,
    routeRows,
  },
  run: async (
    { draft, book, handOn, retireTarget, takersOf, readRetire, routeRows },
    { input },
  ) => {
    const was = draft.get();
    if (input.key === null) {
      if (was.busy) return { kind: "busy" } as const;
      draft.set({ ...was, open: false });
      return { kind: "closed" } as const;
    }
    // a hand-over that runs, or waits for a turn, stays until it is done: it opens again, not a new one
    if (handOn.run({ input: was })) {
      draft.set({ ...was, open: true });
      return { kind: "pending" } as const;
    }

    const got = book.get();
    if (got.kind !== "read") return { kind: "missing" } as const;
    const ask = { key: input.key, mode: input.mode, server: input.server };
    const target = retireTarget.run({ input: { book: got, ...ask } });
    if (target.kind === "missing") return target;
    if (target.kind === "own") {
      return {
        kind: "refused",
        why: "This is the harness's own login. Pause it instead.",
      } as const;
    }

    const { login, mode, server, places } = target;
    const gen = was.gen + 1;
    const servers = places.map((one) => one.server);
    const { takers, blocked } = takersOf.run({ input: { book: got, login, servers } });
    draft.set({
      ...closed,
      open: true,
      gen,
      key: login.key,
      harness: login.harness,
      mode,
      server,
      takers,
      blocked,
    });

    const found = await readRetire.run({ input: places });
    if (draft.get().gen !== gen) return { kind: "stale" } as const;
    const rows = routeRows.run({ input: { rows: found.rows, takers, how: "roll", one: "" } });
    draft.set({ ...draft.get(), rows, notes: found.notes });
    return { kind: "open", rows: rows.length } as const;
  },
});

/** Where the work goes: how, the one account for all (a login key), or one row's own ("<server>/<id>" to a profile). */
export const routeRetire = operation({
  label: "accounts.retire.where",
  input: z.object({
    how: z.optional(z.enum(["roll", "one", "each"])),
    one: z.optional(z.string()),
    row: z.optional(z.string()),
    to: z.optional(z.string()),
  }),
  depends: { draft: retireDraft.controller, routeRows },
  run: ({ draft, routeRows }, { input }) => {
    const was = draft.get();
    if (was.busy || was.rows === null) return { kind: "busy" } as const;

    const how = input.row ? "each" : (input.how ?? was.how);
    const one = input.one ?? was.one;
    const picked = was.rows.map((row) =>
      row.server + "/" + row.id === input.row ? { ...row, to: input.to ?? "" } : row,
    );
    const rows = routeRows.run({ input: { rows: picked, takers: was.takers, how, one } });
    draft.set({ ...was, how, one, rows });
    return { kind: "routed", nowhere: rows.filter((row) => !row.to).length } as const;
  },
});

/** Goes to a step (0 to 2; the hand-over's step comes from runRetire), and the tick to delete its login folder. */
export const setRetire = operation({
  label: "accounts.retire.set",
  input: z.object({ step: z.optional(z.number()), wipe: z.optional(z.boolean()) }),
  depends: { draft: retireDraft.controller },
  run: ({ draft }, { input }) => {
    const was = draft.get();
    if (was.busy) return { kind: "busy" } as const;

    const step = Math.max(0, Math.min(2, Math.round(input.step ?? was.step)));
    draft.set({ ...was, step, wipe: input.wipe ?? was.wipe });
    return { kind: "set", step } as const;
  },
});

/** What a change's answer says, as its line. */
export const changeWord = operation({
  label: "accounts.retire.word",
  run: (
    _,
    { input: { change, answer } }: { input: { change: RetireChange; answer: AccountRetired } },
  ): RetireChange => {
    switch (answer.kind) {
      case "done":
        return { ...change, state: "done", said: answer.said };
      case "refused":
        return { ...change, state: "failed", said: answer.why };
      case "failed":
        return { ...change, state: "failed", said: answer.error };
      case "unknown":
        return { ...change, state: "unknown", said: answer.why };
    }
  },
});

/** One change by its moves: kept when done; held when a move from it failed; waits while one waits; else sent. */
export const oneChange = operation({
  label: "accounts.retire.one",
  depends: { retire: bridge.api["accounts.retire"], changeWord },
  run: async (
    { retire, changeWord },
    { input }: { input: { change: RetireChange; lines: readonly MoveView[]; ask: RetireAsk } },
  ): Promise<RetireChange> => {
    const { change, lines, ask } = input;
    if (change.state === "done") return change;
    if (lines.some((line) => line.state === "failed")) {
      return { ...change, state: "held", said: "A move from it failed, so it does not change." };
    }
    if (lines.some((line) => line.state !== "moved")) {
      return { ...change, state: "waits", said: "" };
    }

    const lost = (): AccountRetired => ({ kind: "unknown", why: "Connection lost. Check again." });
    const answer = await retire.run({ input: ask }).catch(lost);
    return changeWord.run({ input: { change, answer } });
  },
});

/**
 * The account the default lead goes to when its account left this server: the first one left in the rolling, else the
 * harness itself. undefined when the lead's account stays.
 */
export const nextLead = operation({
  label: "accounts.retire.lead",
  run: (
    _,
    {
      input,
    }: {
      input: { lead: string; gone: readonly string[]; rolling: readonly string[]; harness: string };
    },
  ) => {
    if (!input.gone.includes(input.lead)) return undefined;

    return input.rolling.find((id) => !input.gone.includes(id)) ?? input.harness;
  },
});

/**
 * A profile that left this server leaves the rolling; when it was the default lead's account, the lead goes to
 * nextLead's (else the defaults would name an account that is gone, and their save would be refused). No write when
 * it was neither. "" when done, else why it may still be named.
 */
type Rotation = Extract<EnginesRead, { kind: "read" }>["rotation"];

/** The gone profiles the rolling or its fallback still names. */
const rollingOut = operation({
  label: "accounts.retire.out",
  run: (
    _,
    { input: { gone, rotation } }: { input: { gone: readonly string[]; rotation: Rotation } },
  ) => {
    const named = [...(rotation?.rooms.map((one) => one.id) ?? []), ...(rotation?.fallback ?? [])];
    return gone.filter((id) => named.includes(id));
  },
});

export const leaveRolling = operation({
  label: "accounts.retire.rolling",
  depends: { knownEngines, useInRolling, nextLead, rollingOut },
  run: async (
    { knownEngines, useInRolling, nextLead, rollingOut },
    { input }: { input: { changes: readonly RetireChange[]; home: string; harness: string } },
  ) => {
    const gone = input.changes
      .filter((one) => one.state === "done" && one.server === input.home)
      .map((one) => one.provider);
    if (!gone.length) return "";

    const got = await knownEngines.run();
    if (got.kind !== "read") return "Couldn’t read the defaults. Check New leads, under More.";

    const rolling = got.rotation?.rooms.map((one) => one.id) ?? [];
    const out = rollingOut.run({ input: { gone, rotation: got.rotation } });
    const lead = nextLead.run({
      input: { lead: got.lead.provider, gone, rolling, harness: input.harness },
    });
    if (!out.length && lead === undefined) return "";

    const said = await useInRolling.run({ input: { providers: out, on: false, lead } });
    return said.kind === "refused" ? said.why : "";
  },
});

/**
 * One change's moves (the lines from its profile on its server) and its ask: pause or remove; its folder deleted only
 * on the tick, and only on this server.
 */
const changeAsk = operation({
  label: "accounts.retire.ask",
  run: (_, { input }: { input: { was: RetireDraft; change: RetireChange; home: string } }) => {
    const { was, change, home } = input;
    const mode = was.mode === "pause" ? ("pause" as const) : ("remove" as const);
    const fromOf = (line: MoveView) =>
      was.rows?.find((row) => row.server === line.server && row.id === line.id)?.on;

    const lines = was.lines.filter(
      (line) => line.server === change.server && fromOf(line) === change.provider,
    );
    const wipe = was.wipe && mode === "remove" && change.server === home;
    return { lines, ask: { server: change.server, id: change.provider, mode, wipe } };
  },
});

/**
 * Each change that is not done, by the moves from its profile (oneChange): its folder deleted only on the tick and
 * only on this server. Then a profile that left this server leaves the rolling.
 */
const runChanges = operation({
  label: "accounts.retire.change",
  depends: {
    draft: retireDraft.controller,
    book: loginBook.controller,
    changeAsk,
    oneChange,
    leaveRolling,
  },
  run: async (
    { draft, book, changeAsk, oneChange, leaveRolling },
    { input: states }: { input: readonly RetireChange["state"][] },
  ) => {
    const was = draft.get();
    const got = book.get();
    const home = (got.kind === "read" ? got.servers.at(0)?.server : undefined) ?? "";

    const changes = [...was.changes];
    for (const [at, change] of was.changes.entries()) {
      if (!states.includes(change.state)) continue;

      const { lines, ask } = changeAsk.run({ input: { was, change, home } });
      changes[at] = await oneChange.run({ input: { change, lines, ask } });
      draft.set({ ...draft.get(), changes: [...changes] });
    }

    const rolled = await leaveRolling.run({ input: { changes, home, harness: was.harness } });
    draft.set({ ...draft.get(), rolled });
    return changes;
  },
});

/** The moves, one server and account at a time (in parts): each line Moving, then its word, shown as it comes. */
const moveRows = operation({
  label: "accounts.retire.moves",
  depends: { draft: retireDraft.controller, serverMove },
  run: async ({ draft, serverMove }, { input }: { input: MoveView[] }) => {
    let lines = input;
    for (const group of [...new Set(lines.map((line) => line.server + "\n" + line.to))]) {
      const mine = (line: MoveView) => line.server + "\n" + line.to === group;
      lines = lines.map((line) => (mine(line) ? { ...line, state: "moving" } : line));
      draft.set({ ...draft.get(), lines });

      const said = await serverMove.run({ input: lines.filter(mine) });
      lines = lines.map((line) => said.find((one) => mine(line) && one.id === line.id) ?? line);
      draft.set({ ...draft.get(), lines });
    }
    return lines;
  },
});

/**
 * The rows a hand-over may run with now; null while it runs or a move waits, before the work is read, or when a row
 * has nowhere to go.
 */
const handRows = operation({
  label: "accounts.retire.rows",
  run: (_, { input: was }: { input: RetireDraft }) => {
    const waits = was.lines.some((line) => line.state === "waits");
    if (was.busy || waits || !was.rows) return null;

    return was.rows.every((row) => row.to) ? was.rows : null;
  },
});

/**
 * "Hand over": each row moves to where it goes (one server and account at a time, in parts), each line Queued, then
 * Moving, then its word; then each change (runChanges), and the logins are read again. none: nothing to hand over
 * yet, or a row has nowhere to go.
 */
export const runRetire = operation({
  label: "accounts.retire.run",
  input: z.object({}),
  depends: {
    draft: retireDraft.controller,
    book: loginBook.controller,
    placesOf,
    handRows,
    moveRows,
    runChanges,
    readLogins,
  },
  run: async ({ draft, book, placesOf, handRows, moveRows, runChanges, readLogins }) => {
    const was = draft.get();
    const got = book.get();
    const login = got.kind === "read" ? got.logins.find((one) => one.key === was.key) : undefined;
    const rows = handRows.run({ input: was });
    if (!rows || !login) return { kind: "none" } as const;

    const places = placesOf.run({ input: { login, mode: was.mode, server: was.server } });
    const changes = places.map((place): RetireChange => ({
      server: place.server,
      serverName: place.serverName,
      provider: place.provider,
      state: "waits",
      said: "",
    }));
    const lines = rows.map((row): MoveView => ({
      server: row.server,
      id: row.id,
      name: row.name,
      to: row.to,
      state: "queued",
      why: "",
    }));
    draft.set({ ...was, step: 3, busy: true, lines, changes, rolled: "" });

    const moved = await moveRows.run({ input: lines });
    const done = await runChanges.run({ input: ["waits"] });
    draft.set({ ...draft.get(), busy: false });
    await readLogins.run({ input: {} });
    return { kind: "handed", lines: moved, changes: done } as const;
  },
});

/**
 * Reads again each move that waits for its turn, one read for each server and account (followWord says its word);
 * then each server's change whose moves are all done runs. none: nothing waits, or the hand-over runs.
 */
export const followRetire = operation({
  label: "accounts.retire.follow",
  input: z.object({}),
  depends: {
    draft: retireDraft.controller,
    work: bridge.api["accounts.work"],
    followWord,
    runChanges,
    readLogins,
  },
  run: async ({ draft, work, followWord, runChanges, readLogins }) => {
    const was = draft.get();
    const waits = was.lines.filter((line) => line.state === "waits");
    if (!waits.length || was.busy) return { kind: "none" } as const;
    // one follow at a time, and no other hand-over meanwhile (openRetire shows this one while it is busy)
    draft.set({ ...was, busy: true });

    const reads = new Map<string, WorkRead | null>();
    for (const line of waits) {
      const pair = line.server + "\n" + line.to;
      if (reads.has(pair)) continue;
      reads.set(
        pair,
        await work.run({ input: { server: line.server, to: line.to } }).catch(() => null),
      );
    }

    const lines = draft.get().lines.map((line) =>
      line.state === "waits"
        ? followWord.run({
            input: { line, read: reads.get(line.server + "\n" + line.to) ?? null },
          })
        : line,
    );
    // each server's change runs as soon as its own moves are done (oneChange keeps the rest waiting)
    draft.set({ ...draft.get(), lines });
    const changes = await runChanges.run({ input: ["waits"] });
    draft.set({ ...draft.get(), busy: false });

    // a server that changed now shows at once in Accounts; so does the end, whatever it said
    const newly = changes.some(
      (one, at) => one.state === "done" && was.changes[at]?.state !== "done",
    );
    const waiting = lines.filter((line) => line.state === "waits").length;
    if (newly || !waiting) await readLogins.run({ input: {} });
    return { kind: "followed", waiting, changes } as const;
  },
});

/** "Check again": the changes that failed or are not known are sent again. none: none to send, or it runs. */
export const checkRetire = operation({
  label: "accounts.retire.check",
  input: z.object({}),
  depends: { draft: retireDraft.controller, runChanges, readLogins },
  run: async ({ draft, runChanges, readLogins }) => {
    const was = draft.get();
    const again = was.changes.some((one) => one.state === "failed" || one.state === "unknown");
    if (was.busy || !again) return { kind: "none" } as const;

    draft.set({ ...was, busy: true });
    const changes = await runChanges.run({ input: ["failed", "unknown"] });
    draft.set({ ...draft.get(), busy: false });
    await readLogins.run({ input: {} });
    return { kind: "checked", changes } as const;
  },
});
