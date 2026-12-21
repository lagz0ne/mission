import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { useInRolling } from "./account-book";
import type { Login, LoginBook, LoginStatus } from "./account-contract";
import { loginBook, readLogins } from "./account-logins";
import type { AccountMoved, MoveLine, Work, WorkRead } from "./account-move-contract";
import { bridge } from "./bridge";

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
};

/**
 * The dialog: the login it moves work to (key), its step, the work found (null while read) and why a server shows
 * none, the rolling choice, each move's line. gen counts the dialogs (a read that ends after its dialog closed is
 * dropped); busy: the moves run.
 */
export type MoveDraft = {
  open: boolean;
  gen: number;
  key: string;
  step: number;
  rows: MoveRow[] | null;
  notes: { server: string; name: string; why: string }[];
  first: boolean;
  lines: MoveView[];
  busy: boolean;
};

const closed: MoveDraft = {
  open: false,
  gen: 0,
  key: "",
  step: 0,
  rows: null,
  notes: [],
  first: false,
  lines: [],
  busy: false,
};

export const moveDraft = data<MoveDraft>({ label: "accounts.move.draft", initial: closed });

/** The words that tick a row at first: its account is out, low or signed out. */
const WEAK: readonly LoginStatus[] = ["out", "low", "signedout"];

/** The rows and notes of what each server said: the work not on this account yet, each with its account's word. */
const workRows = operation({
  label: "accounts.move.rows",
  run: (
    _,
    {
      input: { reads, book },
    }: {
      input: {
        reads: readonly { place: Login["places"][number]; read: WorkRead }[];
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

    for (const { place, read } of reads) {
      const name = place.serverName;
      if (read.kind !== "read") {
        notes.push({
          server: place.server,
          name,
          why: read.kind === "refused" ? read.why : read.error,
        });
        continue;
      }
      for (const work of read.work.filter((one) => one.on !== place.provider)) {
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

/** Reads the work on each server of a login (one that fails says why), as rows to pick. */
const readWork = operation({
  label: "accounts.move.read",
  depends: { work: bridge.api["accounts.work"], workRows },
  run: async (
    { work, workRows },
    { input: { login, book } }: { input: { login: Login; book: LoginBook } },
  ) => {
    const reads = await Promise.all(
      login.places.map(async (place) => ({
        place,
        read: await work
          .run({ input: { server: place.server, to: place.provider } })
          .catch((): WorkRead => ({
            kind: "failed",
            error: "Connection lost. Refresh to try again.",
          })),
      })),
    );
    return workRows.run({ input: { reads, book } });
  },
});

/**
 * Opens the dialog on a login (its work read at once), or closes it (key null; not while the moves run). missing: the
 * login is not in the list; stale: another dialog opened while the work was read.
 */
export const openMove = operation({
  label: "accounts.move.open",
  input: z.object({ key: z.nullable(z.string()) }),
  depends: { draft: moveDraft.controller, book: loginBook.controller, readWork },
  run: async ({ draft, book, readWork }, { input }) => {
    const was = draft.get();
    if (input.key === null) {
      if (was.busy) return { kind: "busy" } as const;
      draft.set({ ...was, open: false });
      return { kind: "closed" } as const;
    }

    const got = book.get();
    const login = got.kind === "read" ? got.logins.find((one) => one.key === input.key) : undefined;
    if (got.kind !== "read" || !login) return { kind: "missing" } as const;
    const gen = was.gen + 1;
    draft.set({ ...closed, open: true, gen, key: login.key });

    const found = await readWork.run({ input: { login, book: got } });
    if (draft.get().gen !== gen) return { kind: "stale" } as const;
    draft.set({ ...draft.get(), ...found });
    return { kind: "open", rows: found.rows.length } as const;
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
const serverMove = operation({
  label: "accounts.move.server",
  depends: { move: bridge.api["accounts.move"], linesOf },
  run: async ({ move, linesOf }, { input: lines }: { input: MoveView[] }) => {
    const [first] = lines;
    if (!first) return [];

    const ask = { server: first.server, to: first.to, agents: lines.map((line) => line.id) };
    const answer = await move.run({ input: ask }).catch((): AccountMoved => ({
      kind: "failed",
      error: "Connection lost. Refresh and check each lead.",
    }));
    return linesOf.run({ input: { lines, answer } });
  },
});

/** Puts the login first in rolling, by its profile on this server (the first server read); refused: not on it. */
const firstInRolling = operation({
  label: "accounts.move.first",
  depends: { book: loginBook.controller, useInRolling },
  run: async ({ book, useInRolling }, { input: key }: { input: string }) => {
    const got = book.get();
    const home = got.kind === "read" ? got.servers.at(0)?.server : undefined;
    const login = got.kind === "read" ? got.logins.find((one) => one.key === key) : undefined;
    const place = login?.places.find((one) => one.server === home);
    if (!place) {
      return { kind: "refused", why: "It is not on this server, so not in rolling." } as const;
    }

    return useInRolling.run({ input: { providers: [place.provider], on: true, first: true } });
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
    readLogins,
  },
  run: async ({ draft, serverMove, firstInRolling, readLogins }) => {
    const was = draft.get();
    const picked = (was.rows ?? []).filter((row) => row.ticked);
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

    const rolled = was.first ? await firstInRolling.run({ input: was.key }) : null;
    draft.set({ ...draft.get(), busy: false });
    await readLogins.run({ input: {} });
    return { kind: "moved", lines, rolled: rolled?.kind ?? "" } as const;
  },
});

/**
 * Reads again each line that waits for its turn: moved (verified) once the agent is on this account. none: nothing
 * waits.
 */
export const followMove = operation({
  label: "accounts.move.follow",
  input: z.object({}),
  depends: { draft: moveDraft.controller, work: bridge.api["accounts.work"] },
  run: async ({ draft, work }) => {
    const was = draft.get();
    const waits = was.lines.filter((line) => line.state === "waits");
    if (!waits.length) return { kind: "none" } as const;

    const moved = new Set<string>();
    for (const server of [...new Set(waits.map((line) => line.server))]) {
      const to = waits.find((line) => line.server === server)?.to ?? "";
      const read = await work.run({ input: { server, to } }).catch(() => null);
      const on = read?.kind === "read" ? read.work.filter((one) => one.on === to) : [];
      on.forEach((one) => moved.add(server + "/" + one.id));
    }

    if (draft.get().gen !== was.gen) return { kind: "stale" } as const;
    const lines = draft
      .get()
      .lines.map((line) =>
        line.state === "waits" && moved.has(line.server + "/" + line.id)
          ? { ...line, state: "moved" as const, why: "" }
          : line,
      );
    draft.set({ ...draft.get(), lines });
    return {
      kind: "followed",
      waiting: lines.filter((line) => line.state === "waits").length,
    } as const;
  },
});
