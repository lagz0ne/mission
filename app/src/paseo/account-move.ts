import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { useInRolling } from "./account-book";
import type { Login, LoginBook, LoginStatus } from "./account-contract";
import {
  actionPlaces,
  actLogins,
  readLogins,
  selection,
  type Selection,
  silentPlaces,
} from "./account-logins";
import type { AccountMoved, MoveLine, Work, WorkRead } from "./account-move-contract";
import { bridge } from "./bridge";
import { readTurns } from "./read-turns";

// Accounts > Move work here (docs/research/horrible-account/ux.md 5.2): pick leads and chats on other accounts of the
// same harness, on the servers of this account; confirm; each moves after its turn ends and shows verified when it is
// read back on this account. Work never changes server (account-move.server.ts).

/** The steps of the dialog, in order. */
export const MOVE_STEPS = ["Pick the work", "Confirm", "Move"] as const;

/** One lead or chat that may move here: its server, this account's profile there (to), and the word of its account now. */
export type MoveRow = Work & {
  server: string;
  serverName: string;
  to: string;
  word: LoginStatus | null;
  ticked: boolean;
};

/** One move as the dialog shows it: queued (not sent yet), moving, waits (a turn runs), moved (verified), or failed. */
export type MoveView = {
  server: string;
  id: string;
  name: string;
  to: string;
  state: "queued" | "moving" | "waits" | "moved" | "failed";
  why: string;
  /** waits: the reads again that saw it idle and not moved yet (two in a row: it did not move) */
  idle?: number;
};

/**
 * The dialog: the login it moves work to (key), its step, the work found (null while read) and why a server shows
 * none, the rolling choice, each move's line. gen counts the dialogs (a read that ends after its dialog closed is
 * dropped); busy: the moves run.
 */
export type MoveDraft = {
  selected: Selection;
  servers: string;
  open: boolean;
  gen: number;
  key: string;
  step: number;
  rows: MoveRow[] | null;
  notes: { server: string; name: string; why: string }[];
  first: boolean;
  /** why putting it first in rolling did not take ("" when it did, or was not asked) */
  rolled: string;
  lines: MoveView[];
  busy: boolean;
};

const closed: MoveDraft = {
  selected: [],
  servers: "",
  open: false,
  gen: 0,
  key: "",
  step: 0,
  rows: null,
  notes: [],
  first: false,
  rolled: "",
  lines: [],
  busy: false,
};

export const moveDraft = data<MoveDraft>({ label: "accounts.move.draft", initial: closed });

/** The words that tick a row at first: its account is out, low, signed out or not paid. */
const WEAK: readonly LoginStatus[] = ["out", "low", "signedout", "unpaid"];

/** The rows and notes of what each server said: the work not on this account yet, each with its account's word. */
const workRows = operation({
  label: "accounts.move.rows",
  run: (
    _,
    {
      input: { reads, book },
    }: {
      input: {
        /** each server's read, with the destination profile there and every profile of this login there (own) */
        reads: readonly {
          place: Login["places"][number];
          own: readonly string[];
          read: WorkRead;
        }[];
        book: LoginBook;
      };
    },
  ) => {
    const wordOf = (server: string, provider: string) =>
      book.logins.find((login) =>
        login.places.some((at) => at.server === server && at.provider === provider),
      )?.status ?? null;
    const rows: MoveRow[] = [];
    const notes: MoveDraft["notes"] = [];

    for (const { place, own, read } of reads) {
      const name = place.serverName;
      if (read.kind !== "read") {
        notes.push({
          server: place.server,
          name,
          why: read.kind === "refused" ? read.why : read.error,
        });
        continue;
      }
      for (const work of read.work.filter((one) => !own.includes(one.on))) {
        const word = wordOf(place.server, work.on);
        const ticked = word !== null && WEAK.includes(word);
        rows.push({
          ...work,
          server: place.server,
          serverName: name,
          to: place.provider,
          word,
          ticked,
        });
      }
    }
    return { rows, notes };
  },
});

/** Reads the work on each server of a login (one that fails, or did not answer the logins' read, says why), as rows to pick. */
const readWork = operation({
  label: "accounts.move.read",
  depends: { work: bridge.api["accounts.work"], workRows, silentPlaces },
  run: async (
    { work, workRows, silentPlaces },
    { input: { login, book } }: { input: { login: Login; book: LoginBook } },
  ) => {
    // one destination for each server: its first profile there that is on (a login can have two on one server)
    const servers = [...new Set(login.places.map((one) => one.server))];
    const dests = servers.flatMap((server) => {
      const there = login.places.filter((one) => one.server === server);
      const place = there.find((one) => one.enabled) ?? there[0];
      return place ? [{ place, own: there.map((one) => one.provider) }] : [];
    });
    const reads = await Promise.all(
      dests.map(async ({ place, own }) => ({
        place,
        own,
        read: await work
          .run({ input: { server: place.server, to: place.provider } })
          .catch((): WorkRead => ({
            kind: "failed",
            error: "Connection lost. Refresh to try again.",
          })),
      })),
    );
    const { rows, notes } = workRows.run({ input: { reads, book } });
    return { rows, notes: [...notes, ...silentPlaces.run({ input: login.key })] };
  },
});

type MoveTarget = { key: string; selected?: Selection | undefined };

/** Only destinations that were shown and still belong to this login. */
const moveTarget = operation({
  label: "accounts.move.target",
  depends: { book: actLogins.controller, actionPlaces },
  run: ({ book, actionPlaces }, { input }: { input: MoveTarget }) => {
    const got = book.get();
    if (got.kind !== "read") return null;
    const login = got.logins.find((one) => one.key === input.key);
    if (!login) return null;

    const places = actionPlaces.within(login.places, input.selected);
    if (!places.length) return null;
    const selected = actionPlaces.pick(places, input.selected);
    const names = [...new Set(places.map((one) => one.serverName))];
    const servers = places.length < login.places.length ? names.join(", ") : "";
    return { login: { ...login, places }, book: got, selected, servers };
  },
});

/** The dialog open on a login, checked again once both books have answered. */
const beginMove = operation({
  label: "accounts.move.begin",
  depends: { draft: moveDraft.controller, turns: readTurns, moveTarget },
  run: async ({ draft, turns, moveTarget }, { input }: { input: MoveTarget & { gen: number } }) => {
    const { gen, key } = input;
    const show = (ask: MoveTarget) => {
      const target = moveTarget.run({ input: ask });
      if (target) {
        draft.set({
          ...closed,
          open: true,
          gen,
          key,
          selected: target.selected,
          servers: target.servers,
        });
      }
      return target;
    };
    const first = show(input);
    if (!first) return { kind: "missing" } as const;
    if (!turns.running("logins") && !turns.running("overview")) return first;

    await Promise.all([turns.over("logins"), turns.over("overview")]);
    const now = draft.get();
    if (now.gen !== gen || !now.open) return { kind: "stale" } as const;

    const whole = show({ key, selected: first.selected });
    if (!whole) draft.set({ ...now, open: false });
    return whole ?? ({ kind: "missing" } as const);
  },
});

/**
 * Opens the dialog on a login (its work read at once), or closes it (key null; not while the moves run). missing: the
 * login is not in the list; stale: another dialog opened while the work was read.
 */
export const openMove = operation({
  label: "accounts.move.open",
  input: z.object({ key: z.nullable(z.string()), selected: z.optional(selection) }),
  depends: { draft: moveDraft.controller, beginMove, readWork },
  run: async ({ draft, beginMove, readWork }, { input }) => {
    const was = draft.get();
    if (input.key === null) {
      if (was.busy) return { kind: "busy" } as const;
      draft.set({ ...was, open: false });
      return { kind: "closed" } as const;
    }

    const gen = was.gen + 1;
    const found = await beginMove.run({ input: { key: input.key, selected: input.selected, gen } });
    if ("kind" in found) return found;

    const work = await readWork.run({ input: found });
    if (draft.get().gen !== gen) return { kind: "stale" } as const;
    draft.set({ ...draft.get(), ...work });
    return { kind: "open", rows: work.rows.length } as const;
  },
});

/** Ticks one row ("<server>/<id>"), all, or none. */
export const tickMove = operation({
  label: "accounts.move.tick",
  input: z.object({
    pick: z.enum(["one", "all", "none"]),
    row: z.optional(z.string()),
    on: z.optional(z.boolean()),
  }),
  depends: { draft: moveDraft.controller },
  run: ({ draft }, { input }) => {
    const was = draft.get();
    const ticked = (row: MoveRow) =>
      input.pick === "one"
        ? row.server + "/" + row.id === input.row
          ? input.on === true
          : row.ticked
        : input.pick === "all";
    const rows = (was.rows ?? []).map((row) => ({ ...row, ticked: ticked(row) }));

    draft.set({ ...was, rows });
    return { kind: "ticked", count: rows.filter((row) => row.ticked).length } as const;
  },
});

/** Goes to a step (0 or 1; the moves' step comes from runMove); not while the moves run. Also: put it first in rolling. */
export const setMove = operation({
  label: "accounts.move.set",
  input: z.object({ step: z.optional(z.number()), first: z.optional(z.boolean()) }),
  depends: { draft: moveDraft.controller },
  run: ({ draft }, { input }) => {
    const was = draft.get();
    if (was.busy) return { kind: "busy" } as const;

    const step = Math.max(0, Math.min(1, Math.round(input.step ?? was.step)));
    draft.set({ ...was, step, first: input.first ?? was.first });
    return { kind: "set", step } as const;
  },
});

/** Each line of one server's move, as its answer says. */
const linesOf = operation({
  label: "accounts.move.lines",
  run: (
    _,
    { input: { lines, answer } }: { input: { lines: MoveView[]; answer: AccountMoved } },
  ) => {
    const states: Record<MoveLine["state"], MoveView["state"]> = {
      moved: "moved",
      queued: "waits",
      failed: "failed",
    };
    switch (answer.kind) {
      case "moved":
        return lines.map((line) => {
          const said = answer.lines.find((one) => one.id === line.id);
          return said
            ? { ...line, state: states[said.state], why: said.why }
            : { ...line, state: "failed" as const, why: "Paseo said nothing of it." };
        });
      case "refused":
        return lines.map((line) => ({ ...line, state: "failed" as const, why: answer.why }));
      case "failed":
        return lines.map((line) => ({ ...line, state: "failed" as const, why: answer.error }));
    }
  },
});

/** One server's move: its lines sent to accounts.move, and each line's word back. */
export const serverMove = operation({
  label: "accounts.move.server",
  depends: { move: bridge.api["accounts.move"], linesOf },
  run: async ({ move, linesOf }, { input: lines }: { input: MoveView[] }) => {
    const said: MoveView[] = [];
    // accounts.move takes 200 agents at most: a bigger pick goes in parts, each with its own word
    for (let at = 0; at < lines.length; at += 200) {
      const part = lines.slice(at, at + 200);
      const [first] = part;
      if (!first) break;

      const ask = { server: first.server, to: first.to, agents: part.map((line) => line.id) };
      const lost = "Connection lost. Refresh and check each lead.";
      const answer = await move
        .run({ input: ask })
        .catch((): AccountMoved => ({ kind: "failed", error: lost }));
      said.push(...linesOf.run({ input: { lines: part, answer } }));
    }
    return said;
  },
});

/**
 * Puts the login first in rolling, by its profile on this server (the book's home). "" when saved, else why not:
 * it is not on this server, or the defaults were not saved.
 */
const firstInRolling = operation({
  label: "accounts.move.first",
  depends: { moveTarget, useInRolling },
  run: async ({ moveTarget, useInRolling }, { input }: { input: MoveTarget }) => {
    const target = moveTarget.run({ input });
    const there = target?.login.places.filter((one) => one.server === target.book.home) ?? [];
    const place = there.find((one) => one.enabled) ?? there[0];
    if (!place) return "It is not on this server, so not in rolling.";

    const said = await useInRolling.run({
      input: { providers: [place.provider], on: true, first: true },
    });
    return said.kind === "refused" ? said.why : "";
  },
});

/**
 * "Move them": the rows ticked, one server at a time, each line Queued, then Moving, then its word (moved and read
 * back, waits for its turn, or failed). Then, if asked, the login goes first in rolling, and the logins are read again.
 * none: nothing ticked.
 */
export const runMove = operation({
  label: "accounts.move.run",
  input: z.object({}),
  depends: {
    draft: moveDraft.controller,
    serverMove,
    firstInRolling,
    moveTarget,
    readLogins,
  },
  run: async ({ draft, serverMove, firstInRolling, moveTarget, readLogins }) => {
    const was = draft.get();
    const target = moveTarget.run({ input: was });
    const picked = (was.rows ?? []).filter(
      (row) =>
        row.ticked &&
        target?.selected.some((at) => at.server === row.server && at.provider === row.to),
    );
    if (!picked.length || was.busy) return { kind: "none" } as const;

    let lines: MoveView[] = picked.map((row) => ({ ...row, state: "queued", why: "" }));
    const show = (next: MoveView[]) => draft.set({ ...draft.get(), lines: (lines = next) });
    draft.set({ ...was, step: 2, busy: true, lines });

    for (const server of [...new Set(picked.map((row) => row.server))]) {
      const mine = (line: { server: string }) => line.server === server;
      show(lines.map((line) => (mine(line) ? { ...line, state: "moving" } : line)));
      const said = await serverMove.run({ input: lines.filter(mine) });
      show(lines.map((line) => said.find((one) => mine(line) && one.id === line.id) ?? line));
    }

    const rolled = was.first ? await firstInRolling.run({ input: was }) : "";
    draft.set({ ...draft.get(), busy: false, rolled });
    await readLogins.run({ input: {} });
    return { kind: "moved", lines, rolled } as const;
  },
});

/** A waiting line whose agent the read found: moved (verified), still in its turn, or (two idle reads in a row) failed. */
const rowWord = operation({
  label: "accounts.move.follow.row",
  run: (_, { input: { line, row } }: { input: { line: MoveView; row: Work } }): MoveView => {
    if (row.on === line.to) return { ...line, state: "moved", why: "" };
    if (row.running) return { ...line, idle: 0 };

    const idle = (line.idle ?? 0) + 1;
    return idle < 2
      ? { ...line, idle }
      : { ...line, state: "failed", why: "Its turn ended, but it did not move. Move it again." };
  },
});

/**
 * What a read again says of a line that waits: the server refused, the agent is gone, or what its row says (rowWord). A
 * read that did not come back keeps it waiting.
 */
export const followWord = operation({
  label: "accounts.move.follow.one",
  depends: { rowWord },
  run: (
    { rowWord },
    { input: { line, read } }: { input: { line: MoveView; read: WorkRead | null } },
  ): MoveView => {
    if (!read || read.kind === "failed") return line;
    if (read.kind === "refused") return { ...line, state: "failed", why: read.why };

    const row = read.work.find((one) => one.id === line.id);
    return row
      ? rowWord.run({ input: { line, row } })
      : { ...line, state: "failed", why: "It is no longer on this server's work list." };
  },
});

/**
 * Reads again each line that waits for its turn, one read for each server: followWord says its word. none: nothing
 * waits, or one still reads (read-turns.ts); stale: another dialog opened meanwhile.
 */
export const followMove = operation({
  label: "accounts.move.follow",
  input: z.object({}),
  depends: {
    draft: moveDraft.controller,
    work: bridge.api["accounts.work"],
    followWord,
    turns: readTurns,
  },
  run: async ({ draft, work, followWord, turns }) => {
    const was = draft.get();
    const waits = was.lines.filter((line) => line.state === "waits");
    if (!waits.length || turns.running("moves")) return { kind: "none" } as const;

    const mine = turns.start("moves");
    const reads = new Map<string, WorkRead | null>();
    for (const server of [...new Set(waits.map((line) => line.server))]) {
      const to = waits.find((line) => line.server === server)?.to ?? "";
      reads.set(server, await work.run({ input: { server, to } }).catch(() => null));
    }
    mine.end();

    if (draft.get().gen !== was.gen) return { kind: "stale" } as const;
    const lines = draft
      .get()
      .lines.map((line) =>
        line.state === "waits"
          ? followWord.run({ input: { line, read: reads.get(line.server) ?? null } })
          : line,
      );
    draft.set({ ...draft.get(), lines });
    return {
      kind: "followed",
      waiting: lines.filter((line) => line.state === "waits").length,
    } as const;
  },
});
