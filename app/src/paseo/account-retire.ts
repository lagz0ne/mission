import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";

import { useInRolling } from "./account-book";
import type { EnginesRead, Login, LoginBook, LoginsRead } from "./account-contract";
import {
  actionPlaces,
  actLogins,
  readLogins,
  selection,
  type Selection,
  silentPlaces,
} from "./account-logins";
import { followWord, type MoveView, serverMove } from "./account-move";
import type { Work, WorkRead } from "./account-move-contract";
import { movesOf, picksOf, planWords, type Seen, targetsOf, wordOf } from "./account-plan";
import type { AccountArchived, AccountRetired, RetireAsk } from "./account-retire-contract";
import { bridge } from "./bridge";
import { knownEngines } from "./engines";
import { readTurns } from "./read-turns";

// Accounts > Hand-over (docs/research/horrible-account/ux.md 5.5): pause, remove, or take an account off a server. What
// is alive on it moves first, to one account on its own server (a lead cannot change server), each verified; the rest is
// archived (account-plan.ts). The account changes on a server only when all of that is done there
// (account-retire.server.ts).

/** pause: off on every server; remove: off every server; takeoff: off one server, the rest stay. */
export type RetireMode = "pause" | "remove" | "takeoff";

/** An account work may go to on one server: another login of the same harness, ready or low, on there and on. */
export type Taker = {
  server: string;
  provider: string;
  key: string;
  name: string;
  room: number | null;
};

/**
 * One lead or chat on the account: its server; whether it moves or is archived (pick), the human's own pick (want), and
 * only: it can only move; the profile it moves to ("" when no account there can take it, or it is archived).
 */
export type RetireRow = Work & {
  server: string;
  serverName: string;
  want?: "move" | "archive" | undefined;
  pick: "move" | "archive";
  only: boolean;
  to: string;
};

/** One archive: queued, archived, failed (why), or stopped (something failed before it, so it was not tried). */
export type ArchiveView = {
  server: string;
  from: string;
  id: string;
  name: string;
  state: "queued" | "archived" | "failed" | "stopped";
  why: string;
};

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
 * The dialog: the login (key), how it retires (mode; takeoff: from server); own: the servers whose own sign-in it is, so
 * it cannot be removed; done: the hand-over began; the work on it (null while read), why a server shows none, the rows
 * that changed since the human saw them; the accounts that may take the work and the one picked ("": the one with most
 * room); the tick to delete its login folder; each move's, archive's and change's line. gen counts the dialogs; busy:
 * the hand-over runs.
 */
export type RetireDraft = {
  selected: Selection;
  open: boolean;
  gen: number;
  key: string;
  /** the login's harness: the default lead goes to it when no account is left in the rolling */
  harness: string;
  mode: RetireMode;
  server: string;
  serverName?: string | undefined;
  provider?: string | undefined;
  own: string[];
  began: boolean;
  rows: RetireRow[] | null;
  notes: { server: string; name: string; why: string }[];
  changed: string[];
  takers: Taker[];
  one: string;
  wipe: boolean;
  lines: MoveView[];
  archives: ArchiveView[];
  changes: RetireChange[];
  /** why the profiles could not leave the rolling ("" when they did, or none was in it) */
  rolled: string;
  busy: boolean;
};

const closed: RetireDraft = {
  selected: [],
  open: false,
  gen: 0,
  key: "",
  harness: "",
  mode: "pause",
  server: "",
  own: [],
  began: false,
  rows: null,
  notes: [],
  changed: [],
  takers: [],
  one: "",
  wipe: false,
  lines: [],
  archives: [],
  changes: [],
  rolled: "",
  busy: false,
};

export const retireDraft = data<RetireDraft>({ label: "accounts.retire.draft", initial: closed });

/** The places a hand-over changes: takeoff, the ones on its server; else every one. */
export const placesOf = operation({
  label: "accounts.retire.places",
  depends: { actionPlaces },
  run: (
    { actionPlaces },
    {
      input,
    }: {
      input: {
        selected?: Selection | undefined;
        login: Login;
        mode: RetireMode;
        server: string;
        provider?: string | undefined;
      };
    },
  ) => {
    const { login, mode, server, provider } = input;
    const places = actionPlaces.within(login.places, input.selected);
    if (provider !== undefined) {
      return places.filter((one) => one.server === server && one.provider === provider);
    }
    return mode === "takeoff" ? places.filter((one) => one.server === server) : places;
  },
});

/**
 * The login a hand-over opens on, and the places it changes. missing: it is not in the list, or not there; own: the
 * servers whose own sign-in it is, for a remove or a take off (only a pause is offered for it).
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
        selected?: Selection | undefined;
        mode?: RetireMode | undefined;
        server?: string | undefined;
        provider?: string | undefined;
      };
    },
  ) => {
    const login = input.book.logins.find((one) => one.key === input.key);
    const mode = input.mode ?? "pause";
    const server = input.server ?? "";
    const places = login
      ? placesOf.run({
          input: { login, mode, server, provider: input.provider, selected: input.selected },
        })
      : [];
    if (!login || !places.length) return { kind: "missing" } as const;

    // a server's own sign-in cannot be removed: say so before any work moves
    const own = places.filter((one) => mode !== "pause" && one.provider === login.harness);
    return {
      kind: "found",
      login,
      mode,
      server,
      places,
      own: own.map((one) => one.serverName),
    } as const;
  },
});

/** The accounts that may take the work on these servers: other logins of the harness, ready or low, on there and on. */
export const takersOf = operation({
  label: "accounts.retire.takers",
  run: (
    _,
    { input }: { input: { book: LoginBook; login: Login; servers: readonly string[] } },
  ): Taker[] => {
    const { book, login, servers } = input;
    return book.logins
      .filter((one) => one.key !== login.key && one.harness === login.harness)
      .filter((one) => one.status === "ready" || one.status === "low")
      .flatMap((one) =>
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
  },
});

/** What the picks are read against now: the retired missions on the board, and the time. */
const seenNow = operation({
  label: "accounts.retire.seen",
  depends: { missions: board.live.missions.where({}) },
  run: ({ missions }, { clock }: { clock: { currentTimeMillis: () => number } }): Seen => ({
    retired: missions
      .get()
      .filter((one) => one.retired)
      .map((one) => one.project + "/" + one.slug),
    now: clock.currentTimeMillis(),
  }),
});

/**
 * What each row does (picksOf), and where the ones that move go: the account picked for all when it can take them all,
 * else the one with most room; when no one account is on all their servers, each to the one with most room on its own.
 */
export const routeRows = operation({
  label: "accounts.retire.route",
  depends: { seenNow, picksOf, targetsOf },
  run: (
    { seenNow, picksOf, targetsOf },
    { input }: { input: { rows: readonly RetireRow[]; takers: readonly Taker[]; one: string } },
  ): RetireRow[] => {
    const { takers, one } = input;
    const rows = picksOf.run({ input: { rows: input.rows, seen: seenNow.run() } });
    const moves = rows.filter((row) => row.pick === "move");
    const fit = targetsOf.run({ input: { rows: moves, takers } });
    const key = fit.find((to) => to.key === one)?.key ?? fit[0]?.key;

    return rows.map((row) => {
      if (row.pick === "archive") return { ...row, to: "" };
      const [most] = targetsOf.run({ input: { rows: [row], takers } });
      const goes = takers.find((to) => to.server === row.server && to.key === (key ?? most?.key));
      return { ...row, to: goes?.provider ?? "" };
    });
  },
});

/**
 * Reads the work on each place (one that fails says why): the leads and chats on that profile now. A server that did
 * not answer the logins' read is named too: nothing is read or done there. `server`: only that one is asked about.
 */
const readRetire = operation({
  label: "accounts.retire.read",
  depends: { work: bridge.api["accounts.work"], silentPlaces },
  run: async (
    { work, silentPlaces },
    {
      input: { key, server, places },
    }: { input: { key: string; server: string; places: Login["places"] } },
  ) => {
    const rows: RetireRow[] = [];
    const notes: RetireDraft["notes"] = silentPlaces
      .run({ input: key })
      .filter((one) => !server || one.server === server);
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
          pick: "move" as const,
          only: false,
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

type RetireBegin = {
  selected?: Selection | undefined;
  gen: number;
  key: string;
  mode?: RetireMode | undefined;
  server?: string | undefined;
  serverName?: string | undefined;
  provider?: string | undefined;
};

/** The dialog of one ask as the logins read so far have it: its login, the places it changes and the accounts to move to. */
const beginRetire = operation({
  label: "accounts.retire.begin",
  depends: {
    draft: retireDraft.controller,
    book: actLogins.controller,
    retireTarget,
    actionPlaces,
    takersOf,
  },
  run: (
    { draft, book, retireTarget, takersOf, actionPlaces },
    { input: { gen, ...ask } }: { input: RetireBegin },
  ) => {
    const got = book.get();
    if (got.kind !== "read") return { kind: "missing" } as const;
    const target = retireTarget.run({ input: { book: got, ...ask } });
    if (target.kind === "missing") return target;

    const { login, mode, server, places, own } = target;
    const servers = places.map((one) => one.server);
    const names = places.map((one) => one.serverName);
    const distinct = new Set(names).size === names.length;
    const scope = distinct ? names : places.map((one) => one.serverName + " · " + one.provider);

    const takers = takersOf.run({ input: { book: got, login, servers } });
    draft.set({
      ...closed,
      open: true,
      gen,
      key: login.key,
      harness: login.harness,
      mode,
      server,
      selected: actionPlaces.pick(places, ask.selected),
      serverName:
        ask.serverName ??
        (scope.length > 1 || places.length < login.places.length ? scope.join(", ") : undefined),
      provider: ask.provider,
      own,
      takers,
    });
    return target;
  },
});

/**
 * Recheck only the places the dialog opened on once both books have answered. stale: the human closed the
 * dialog, or opened another, while the read ran.
 */
const beginWhole = operation({
  label: "accounts.retire.begin.whole",
  depends: { draft: retireDraft.controller, turns: readTurns, beginRetire },
  run: async ({ draft, turns, beginRetire }, { input }: { input: RetireBegin }) => {
    const target = beginRetire.run({ input });
    if (target.kind === "missing" || (!turns.running("logins") && !turns.running("overview"))) {
      return target;
    }

    const begun = draft.get();
    await Promise.all([turns.over("logins"), turns.over("overview")]);
    const now = draft.get();
    if (now.gen !== begun.gen || now.open !== begun.open) return { kind: "stale" } as const;

    const whole = beginRetire.run({ input: { ...input, selected: begun.selected } });
    if (whole.kind === "missing") draft.set({ ...now, open: false });
    return whole;
  },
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
    selected: z.optional(selection),
    mode: z.optional(z.enum(["pause", "remove", "takeoff"])),
    server: z.optional(z.string()),
    serverName: z.optional(z.string()),
    provider: z.optional(z.string()),
  }),
  depends: {
    draft: retireDraft.controller,
    handOn,
    beginWhole,
    readRetire,
    routeRows,
  },
  run: async ({ draft, handOn, beginWhole, readRetire, routeRows }, { input }) => {
    const was = draft.get();
    const { key } = input;
    if (key === null) {
      if (was.busy) return { kind: "busy" } as const;
      draft.set({ ...was, open: false });
      return { kind: "closed" } as const;
    }
    // a hand-over that runs, or waits for a turn, stays until it is done: it opens again, not a new one
    if (handOn.run({ input: was })) {
      draft.set({ ...was, open: true });
      return { kind: "pending" } as const;
    }

    const gen = was.gen + 1;
    const target = await beginWhole.run({ input: { ...input, key, gen } });
    if (target.kind === "missing" || target.kind === "stale") return target;
    if (target.own.length) return { kind: "own" } as const;

    const found = await readRetire.run({
      input: { key: target.login.key, server: target.server, places: target.places },
    });
    const { takers, ...now } = draft.get();
    if (now.gen !== gen) return { kind: "stale" } as const;
    const rows = routeRows.run({ input: { rows: found.rows, takers, one: "" } });
    draft.set({ ...draft.get(), rows, notes: found.notes });
    return { kind: "open", rows: rows.length } as const;
  },
});

/** The human's picks: the one account for all moves (a login key), or a row ("<server>/<id>") to the other group. */
export const routeRetire = operation({
  label: "accounts.retire.where",
  input: z.object({ one: z.optional(z.string()), row: z.optional(z.string()) }),
  depends: { draft: retireDraft.controller, routeRows },
  run: ({ draft, routeRows }, { input }) => {
    const was = draft.get();
    if (was.busy || was.began || was.rows === null) return { kind: "busy" } as const;

    const one = input.one ?? was.one;
    const picked = was.rows.map((row): RetireRow =>
      row.server + "/" + row.id === input.row && !row.only
        ? { ...row, want: row.pick === "move" ? "archive" : "move" }
        : row,
    );
    const rows = routeRows.run({ input: { rows: picked, takers: was.takers, one } });
    draft.set({ ...was, one, rows });
    return { kind: "routed" } as const;
  },
});

/** The tick to delete its login folder. */
export const setRetire = operation({
  label: "accounts.retire.set",
  input: z.object({ wipe: z.boolean() }),
  depends: { draft: retireDraft.controller },
  run: ({ draft }, { input }) => {
    const was = draft.get();
    if (!was.busy) draft.set({ ...was, wipe: input.wipe });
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

type LineState = MoveView["state"] | ArchiveView["state"];

/** One change by its lines (moves, archives): kept when done; held when one failed; waits while one waits; else sent. */
export const oneChange = operation({
  label: "accounts.retire.one",
  depends: { retire: bridge.api["accounts.retire"], changeWord },
  run: async (
    { retire, changeWord },
    { input }: { input: { change: RetireChange; lines: readonly LineState[]; ask: RetireAsk } },
  ): Promise<RetireChange> => {
    const { change, lines, ask } = input;
    if (change.state === "done") return change;
    if (lines.includes("failed") || lines.includes("stopped")) {
      return {
        ...change,
        state: "held",
        said: "Not all of its work is done, so it does not change.",
      };
    }
    if (!lines.every((line) => line === "moved" || line === "archived")) {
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
 * One change's lines (the moves and archives from its profile on its server) and its ask: pause or remove; its folder
 * deleted only on the tick, and only on this server.
 */
const changeAsk = operation({
  label: "accounts.retire.ask",
  run: (_, { input }: { input: { was: RetireDraft; change: RetireChange; home: string } }) => {
    const { was, change, home } = input;
    const mode = was.mode === "pause" ? ("pause" as const) : ("remove" as const);
    const from = new Set(
      (was.rows ?? [])
        .filter((row) => row.server === change.server && row.on === change.provider)
        .map((row) => row.id),
    );

    const lines = [...was.lines, ...was.archives]
      .filter((line) => line.server === change.server && from.has(line.id))
      .map((line) => line.state);
    const wipe = was.wipe && mode === "remove" && change.server === home;
    return { lines, ask: { server: change.server, id: change.provider, mode, wipe } };
  },
});

/**
 * Each change that is not done, by the lines from its profile (oneChange): its folder deleted only on the tick and
 * only on this server. Then a profile that left this server leaves the rolling.
 */
const runChanges = operation({
  label: "accounts.retire.change",
  depends: {
    draft: retireDraft.controller,
    book: actLogins.controller,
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
    const home = got.kind === "read" ? got.home : "";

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

/** What an archive's answer says of each line asked. */
const archivedWord = operation({
  label: "accounts.retire.archived",
  run: (
    _,
    { input: { lines, said } }: { input: { lines: ArchiveView[]; said: AccountArchived } },
  ): ArchiveView[] =>
    lines.map((line) => {
      if (said.kind !== "archived") {
        const why = said.kind === "refused" ? said.why : said.error;
        return { ...line, state: "failed", why };
      }
      const one = said.lines.find((found) => found.id === line.id);
      return one
        ? { ...line, state: one.state, why: one.why }
        : { ...line, state: "failed", why: "Paseo said nothing of it." };
    }),
});

/** The archives, one profile on one server at a time; once a move or an archive failed, the rest are not tried. */
const archiveRows = operation({
  label: "accounts.retire.archives",
  depends: { draft: retireDraft.controller, archive: bridge.api["accounts.archive"], archivedWord },
  run: async ({ draft, archive, archivedWord }) => {
    const { rows, lines, archives } = draft.get();
    let failed = lines.some((line) => line.state === "failed");
    for (const mine of Map.groupBy(archives, (one) => one.server + "\n" + one.from).values()) {
      const [first] = mine;
      if (!first) continue;

      const { server, from } = first;
      const ids = mine.map((one) => one.id);
      const keep = (rows ?? [])
        .filter((row) => row.server === server && !ids.includes(row.id))
        .map((row) => row.id);
      const lost = (): AccountArchived => ({
        kind: "failed",
        error: "Connection lost. Open it again to check.",
      });
      const said = failed
        ? mine.map((one): ArchiveView => ({ ...one, state: "stopped" }))
        : archivedWord.run({
            input: {
              lines: mine,
              said: await archive.run({ input: { server, from, agents: ids, keep } }).catch(lost),
            },
          });
      failed ||= said.some((one) => one.state === "failed");

      const now = draft.get();
      const next = now.archives.map((one) =>
        one.server === server && one.from === from
          ? (said.find((done) => done.id === one.id) ?? one)
          : one,
      );
      draft.set({ ...now, archives: next });
    }
  },
});

/**
 * The work read again right before a hand-over: the rows by what is on the account now, the human's picks kept, and the
 * names of those that differ from what the human saw (new, or it began to work, so it moves).
 */
const readAgain = operation({
  label: "accounts.retire.again",
  depends: { readRetire, routeRows },
  run: async (
    { readRetire, routeRows },
    { input: { was, places } }: { input: { was: RetireDraft; places: Login["places"] } },
  ) => {
    const old = new Map((was.rows ?? []).map((row) => [row.server + "/" + row.id, row]));
    const found = await readRetire.run({ input: { key: was.key, server: was.server, places } });
    const wanted = found.rows.map((row) => {
      const before = old.get(row.server + "/" + row.id);
      // only the human's own pick stays; one the app made is made again, and named when it differs
      return { ...row, want: before?.want };
    });

    const { takers, one } = was;
    const rows = routeRows.run({ input: { rows: wanted, takers, one } });
    const changed = rows
      .filter((row) => old.get(row.server + "/" + row.id)?.pick !== row.pick)
      .map((row) => row.name);
    return { rows, notes: found.notes, changed };
  },
});

/** What a hand-over starts with: a line for each move and each archive, and a change for each place. */
const startOf = operation({
  label: "accounts.retire.start",
  run: (
    _,
    { input: { rows, places } }: { input: { rows: RetireRow[]; places: Login["places"] } },
  ): Pick<RetireDraft, "lines" | "archives" | "changes"> => ({
    lines: rows
      .filter((row) => row.pick === "move")
      .map(({ server, id, name, to }) => ({ server, id, name, to, state: "queued", why: "" })),
    archives: rows
      .filter((row) => row.pick === "archive")
      .map(({ server, id, name, on }) => ({
        server,
        from: on,
        id,
        name,
        state: "queued",
        why: "",
      })),
    changes: places.map(({ server, serverName, provider }) => ({
      server,
      serverName,
      provider,
      state: "waits",
      said: "",
    })),
  }),
});

/** Whether the button may run: the work is read, nothing of a hand-over is on, and each move has an account. */
export const mayRun = operation({
  label: "accounts.retire.may",
  depends: { handOn },
  run: ({ handOn }, { input: was }: { input: RetireDraft }) =>
    !handOn.run({ input: was }) &&
    !was.own.length &&
    was.rows !== null &&
    was.rows.every((row) => row.pick === "archive" || row.to),
});

/**
 * The one button: the work is read again (changed: it differs from what the human saw, so nothing is done yet); then the
 * moves, each verified; then the archives, when no move failed; then each change (runChanges), and the logins are read
 * again. none: nothing to do yet, or a move has no account to go to.
 */
export const runRetire = operation({
  label: "accounts.retire.run",
  input: z.object({}),
  depends: {
    draft: retireDraft.controller,
    book: actLogins.controller,
    placesOf,
    mayRun,
    readAgain,
    startOf,
    moveRows,
    archiveRows,
    runChanges,
    readLogins,
  },
  run: async (d) => {
    const was = d.draft.get();
    const got = d.book.get();
    const login = got.kind === "read" ? got.logins.find((one) => one.key === was.key) : undefined;
    if (!login || !d.mayRun.run({ input: was })) return { kind: "none" } as const;

    const places = d.placesOf.run({
      input: {
        login,
        mode: was.mode,
        server: was.server,
        provider: was.provider,
        selected: was.selected,
      },
    });
    if (!places.length) return { kind: "none" } as const;
    d.draft.set({ ...was, busy: true, changed: [] });
    const { rows, notes, changed } = await d.readAgain.run({ input: { was, places } });
    const silent = notes.some((one) => !was.notes.some((old) => old.server === one.server));
    if (changed.length || silent) {
      d.draft.set({ ...was, rows, notes, changed });
      return { kind: "changed", changed } as const;
    }

    const start = d.startOf.run({ input: { rows, places } });
    d.draft.set({ ...was, ...start, rows, notes, changed, began: true, busy: true, rolled: "" });
    await d.moveRows.run({ input: start.lines });
    await d.archiveRows.run();
    const changes = await d.runChanges.run({ input: ["waits"] });

    const now = { ...d.draft.get(), busy: false };
    d.draft.set(now);
    await d.readLogins.run({ input: {} });
    return { kind: "handed", lines: now.lines, archives: now.archives, changes } as const;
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

/** The words and choices the dialog shows for a draft. */
export const retireWords = resource({
  label: "accounts.retire.words",
  depends: {
    actionPlaces,
    seenNow,
    wordOf,
    planWords,
    movesOf,
    targetsOf,
    mayRun,
    draft: retireDraft.controller,
  },
  factory: ({ actionPlaces, seenNow, wordOf, planWords, movesOf, targetsOf, mayRun, draft }) => {
    const ends = { pause: "pause", remove: "remove", takeoff: "take off" };
    const targets = (was: RetireDraft) =>
      targetsOf.run({
        input: { rows: movesOf.run({ input: was.rows ?? [] }), takers: was.takers },
      });
    return {
      word: (row: RetireRow) => wordOf.run({ input: { row, seen: seenNow.run() } }),
      button: (was: RetireDraft) =>
        planWords.run({ input: { rows: was.rows ?? [], end: ends[was.mode] } }),
      may: (was: RetireDraft) => mayRun.run({ input: was }),
      /** the rows are on more than one server */
      many: (rows: readonly RetireRow[]) => new Set(rows.map((row) => row.server)).size > 1,
      targets,
      picked: (was: RetireDraft) => {
        const fit = targets(was);
        return fit.find((one) => one.key === was.one)?.key ?? fit[0]?.key ?? "";
      },
      /** the server where no account can take a row; "" when each has one */
      nowhere: (was: RetireDraft) =>
        movesOf.run({ input: was.rows ?? [] }).find((row) => !row.to)?.serverName ?? "",
      /** the login folder may be deleted: a remove, on this server too */
      here: (was: RetireDraft, book: LoginsRead | { kind: "loading" }) => {
        if (was.mode === "pause" || book.kind !== "read") return false;
        return was.selected.some((one) => one.server === book.home);
      },
      /** the login of the dialog is on somewhere, so it can pause */
      on: (book: LoginsRead | { kind: "loading" }) =>
        book.kind === "read" &&
        book.logins.some(
          (one) =>
            one.key === draft.get().key &&
            actionPlaces.within(one.places, draft.get().selected).some((place) => place.enabled),
        ),
      vendor: (harness: string) => ({ claude: "Claude", codex: "Codex" })[harness] ?? harness,
    };
  },
});
