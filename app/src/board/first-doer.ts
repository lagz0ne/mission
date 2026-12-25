import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  firstMoves,
  firstStatus,
  firstView,
  type FirstMove,
  type FirstStatus,
  type FirstView,
} from "./contract";
import { board } from "./index";

// The first doer that Mission starts itself (contract v1): the app shows how far it is, by the reason's own words, and
// sends the human's move. It never starts a doer for such a request, and never tells the lead of it.

const mission = z.object({ project: z.string(), slug: z.string() });

/** What each mission's first doer came to, by its key, and when this tab read it. */
export const firstViews = data<
  Readonly<Record<string, { view: FirstView; at: number } | undefined>>
>({ label: "board.firstViews", initial: {} });

/** The reads of each mission: only the newest one's answer is kept. */
const turns = resource({
  label: "board.firstTurns",
  factory: () => {
    const last = new Map<string, number>();
    return (key: string) => {
      const mine = (last.get(key) ?? 0) + 1;
      last.set(key, mine);
      return () => last.get(key) === mine;
    };
  },
});

/** Reads it; undefined when the server does not answer: the last that was read stays. */
export const readFirstDoer = operation({
  label: "board.readFirstDoer",
  input: mission,
  depends: { read: board.api["first.read"], views: firstViews.controller, turns },
  run: async ({ read, views, turns }, { input, clock }) => {
    const key = `${input.project}/${input.slug}`;
    const newest = turns(key);
    const view = await read.run({ input }).catch(() => undefined);
    if (view && newest()) {
      const at = clock.currentTimeMillis();
      views.update((all) => ({ ...all, [key]: { view, at } }));
    }
    return view;
  },
});

/** The request and revision whose Release waits for the human's second tap; "" for none. */
export const releasing = data({ label: "board.firstReleasing", initial: "" });

export const askRelease = operation({
  label: "board.askRelease",
  input: z.string(),
  depends: { open: releasing.controller },
  run: ({ open }, { input }) => {
    open.set(input);
    return input;
  },
});

/** The human's move, then a fresh read whatever came of it. It says why the move was refused, or "". */
export const moveFirstDoer = operation({
  label: "board.moveFirstDoer",
  input: z.extend(mission, {
    move: z.enum(firstMoves),
    request: z.string(),
    revision: z.number(),
  }),
  depends: { move: board.api["first.move"], readFirstDoer },
  run: async ({ move, readFirstDoer }, { input }) => {
    const told = await move
      .run({ input })
      .catch(() => ({ why: "The server did not answer. Look here again before another try." }));
    await readFirstDoer.run({ input: { project: input.project, slug: input.slug } });
    return told.why;
  },
});

/** How long Mission may take before the page says it is still starting, as the contract has it. */
const lateMs = 90_000;

/** What each state says; late: one that waits longer than lateMs. */
const titles = new Map([
  ["pending", "Mission starts the doer"],
  ["late", "The doer is still starting"],
  ["blocked", "The doer did not start"],
  ["confirmed", "The doer started"],
  ["cancelled", "The start of the doer is over"],
]);

/** A doer that is there, or a request that is over: with no reason, nothing more to say. */
const ended = new Set(["confirmed", "cancelled", "none"]);

/** The moves the status allows now, in their order. */
const offered = operation({
  label: "board.firstMoves",
  input: firstStatus,
  run: (_, { input }) => {
    const may = {
      retry: input.canRetry,
      // released: the first launch may still make a doer, so the request cannot be taken back
      cancel: input.canCancel && input.reason?.code !== "released_unknown",
      release: input.canRelease,
    };
    return firstMoves.filter((move) => may[move]);
  },
});

/** What the page says of a first doer, and the moves it offers. */
export type FirstLines = {
  state: string;
  title: string;
  text: string;
  moves: readonly FirstMove[];
  request: string;
  revision: number;
  /** Mission is at work on it */
  waits: boolean;
  /** the last that is known: nobody answers now */
  stale: boolean;
};

/** The state in words; one that waits longer than lateMs says so. */
const titleOf = operation({
  label: "board.firstTitle",
  input: z.object({ status: firstStatus, at: z.number() }),
  run: (_, { input: { status, at } }) => {
    const { state, since } = status;
    const late = state === "pending" && at - Date.parse(since ?? "") >= lateMs;
    return titles.get(late ? "late" : state) ?? `The first doer: ${state}`;
  },
});

/** The reason's own words. A code this app does not know has its message too, and there is never an empty line. */
const textOf = operation({
  label: "board.firstText",
  input: firstStatus,
  run: (_, { input: { reason, state, canRelease } }) => {
    if (reason) return reason.message.trim() || `Mission gave no words for ${reason.code}.`;
    return ended.has(state) && canRelease
      ? "An earlier launch may still make a doer. Until then no other doer starts."
      : "";
  },
});

/** What the page says of a status; undefined: nothing to say. */
const statusSays = operation({
  label: "board.firstStatusSays",
  input: z.object({ status: firstStatus, at: z.number() }),
  depends: { offered, titleOf, textOf },
  run: ({ offered, titleOf, textOf }, { input: { status, at } }): FirstLines | undefined => {
    const { state, reason, requestId, revision, stale } = status;
    const moves = offered.run({ input: status });
    // over, but an older launch of it may still make a doer: the human can release its place
    if (!reason && !moves.length && ended.has(state)) return undefined;

    return {
      state,
      title: titleOf.run({ input: { status, at } }),
      text: textOf.run({ input: status }),
      moves,
      request: requestId ?? "",
      revision: revision ?? 0,
      waits: state === "pending",
      stale,
    };
  },
});

/** What the page says of a first doer: its status, or that the command here cannot show an open request. */
export const firstSays = operation({
  label: "board.firstSays",
  input: z.object({ view: firstView, at: z.number() }),
  depends: { statusSays },
  run: ({ statusSays }, { input: { view, at } }): FirstLines | undefined => {
    if (view.kind === "read") return statusSays.run({ input: { status: view.status, at } });
    if (view.kind === "none" || !view.open) return undefined;
    const none = { moves: [], request: "", revision: 0, waits: true, stale: false };
    return { ...none, state: "unread", title: "Mission starts the doer", text: view.why };
  },
});

type Seen = { view: FirstView; at: number };

/** The words for the page, and how often it reads again (ms, 0: not again). */
export const firstLines = resource({
  label: "board.firstLines",
  depends: { firstSays },
  factory: ({ firstSays }) => {
    const says = (seen: Seen) => firstSays.run({ input: seen });
    const every = (seen: Seen | undefined) => {
      // the server did not answer yet (it starts again, or the phone lost its network)
      if (!seen) return 10_000;
      // no request of Mission's own: one read as the page shows is enough
      if (seen.view.kind === "none") return 0;
      const lines = says(seen);
      // a doer that is there can still get a second one beside it (late_doer)
      if (!lines) return 60_000;
      return lines.waits ? 3000 : 10_000;
    };
    return Object.assign(says, { every });
  },
});

/** Why the Actions menu starts no doer: the command line refuses another one while Mission's own is open. "": it may. */
export const firstHolds = resource({
  label: "board.firstHolds",
  factory: () => {
    const said = new Map([
      ["pending", "Mission starts the doer."],
      ["blocked", "The first doer did not start. See over the message box."],
    ]);
    const held = ({ state, canRelease }: FirstStatus) => {
      if (ended.has(state) && canRelease) {
        return "An earlier launch may still make a doer. See over the message box.";
      }
      return said.get(state) ?? "";
    };
    return (view: FirstView | undefined) => {
      if (view?.kind === "unread") return view.open ? "Mission starts the doer." : "";
      return view?.kind === "read" ? held(view.status) : "";
    };
  },
});
