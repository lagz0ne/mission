import { data, operation, type Operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { linkRounds } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { bridge } from "./bridge";
import type { TimelineItem } from "./daemon";
import type { Line } from "./feed";
import { agentCall, chatHost } from "./homes";

// A lead's sub-agents, as Paseo's own track has them (agent.provider_subagents): the daemon lists them, then tells
// each change. Each names the Agent call that launched it, so the chat draws a card under that call, counts the ones
// that still run (also those sent to the background), and a list over the composer can link to the cards.

/** A sub-agent of a lead, as the chat keeps it; `callId` is the Agent call that launched it ("" if none). */
export type Subagent = {
  agent: string;
  id: string;
  callId: string;
  /** The sub-agent that launched this one, "" for the lead's own. */
  parent: string;
  provider: string;
  title: string;
  description: string;
  /** What the provider says of it in a few words, for the track. */
  subtitle: string;
  status: "running" | "completed" | "failed" | "canceled";
  /** Where it works: its worktree, "" if the daemon does not say. */
  cwd: string;
  /** When it began, "" if the daemon does not say. */
  createdAt: string;
  updatedAt: string;
};

/** Each lead's sub-agents, by the lead and the sub-agent's id. */
export const subagents = data({
  label: "paseo.subagents",
  mode: "keyed",
  key: (one: Subagent) => ({ agent: one.agent, id: one.id }),
});

/**
 * A sub-agent's own timeline, read when its panel opens, then read again on each word the watch tells while it shows
 * (`busy`: a read is out; `stale`: a word came meanwhile, so one more read follows it).
 */
export type SubagentView = {
  agent: string;
  id: string;
  state: "reading" | "read" | "failed";
  error: string;
  lines: readonly Line[];
  busy: boolean;
  stale: boolean;
};

export const subagentViews = data({
  label: "paseo.subagents.views",
  mode: "keyed",
  key: (view: SubagentView) => ({ agent: view.agent, id: view.id }),
});

/** The sub-agent the side panel shows, or showed last while it closes; null before one opens. */
export const subagentPanel = data<{ agent: string; id: string; open: boolean } | null>({
  label: "paseo.subagents.panel",
  initial: null,
});

/** A sub-agent as the daemon describes it (ProviderSubagentDescriptorPayload). */
const described = z.object({
  id: z.string(),
  parentAgentId: z.string(),
  parentSubagentId: z.optional(z.nullable(z.string())),
  provider: z.string(),
  title: z.nullable(z.string()),
  description: z.nullable(z.string()),
  status: z.enum(["running", "completed", "failed", "canceled"]),
  createdAt: z.optional(z.string()),
  updatedAt: z.string(),
  toolCallId: z.nullable(z.string()),
  cwd: z.optional(z.nullable(z.string())),
  subtitle: z.optional(z.nullable(z.string())),
});

/** The daemon's list of a lead's sub-agents. */
const listed = z.object({ subagents: z.array(described) });

/**
 * A change the daemon tells: a sub-agent that came or changed, a raw item of its timeline (its own seq; the panel reads
 * the projected tail again instead), or one it forgot (a rewind past its Agent call).
 */
const told = z.object({
  type: z.literal("agent.provider_subagents.update"),
  payload: z.union([
    z.object({ kind: z.literal("upsert"), subagent: described }),
    z.object({
      kind: z.literal("timeline"),
      parentAgentId: z.string(),
      subagentId: z.string(),
      item: z.custom<TimelineItem>(),
      timestamp: z.string(),
      seq: z.number(),
    }),
    z.object({ kind: z.literal("remove"), parentAgentId: z.string(), subagentId: z.string() }),
  ]),
});

/**
 * A page of a sub-agent's timeline, projected as Paseo shows it: chunks of words joined, a call's states in one row, each
 * row spanning seqStart..seqEnd (seq is seqEnd).
 */
const page = z.object({
  rows: z.array(
    z.object({
      seq: z.number(),
      seqStart: z.optional(z.number()),
      timestamp: z.string(),
      item: z.custom<TimelineItem>(),
    }),
  ),
});

/** A list the daemon has not answered in this long is given up, so the next one can go. */
const deadline = 15_000;

/** A panel reads at most this many of the sub-agent's newest items. */
const newest = 80;

/** A row of a sub-agent's projected timeline, as the chat draws a line. */
type Row = { seq: number; seqStart?: number | undefined; timestamp: string; item: TimelineItem };

/** What the chat keeps of a sub-agent the daemon describes. */
export const subagentEntry = operation({
  label: "paseo.subagents.entry",
  run: (_, { input: one }: Operation.Ctx<z.infer<typeof described>>): Subagent => ({
    agent: one.parentAgentId,
    id: one.id,
    callId: one.toolCallId ?? "",
    parent: one.parentSubagentId ?? "",
    provider: one.provider,
    title: one.title ?? "",
    description: one.description ?? "",
    subtitle: one.subtitle ?? "",
    status: one.status,
    cwd: one.cwd ?? "",
    createdAt: one.createdAt ?? "",
    updatedAt: one.updatedAt,
  }),
});

/** Whether the chat keeps a newer word on this sub-agent than the daemon's `one`: then `one` is older, and stays out. */
export const keptNewer = operation({
  label: "paseo.subagents.newer",
  run: (
    _,
    {
      input: { kept, one },
    }: Operation.Ctx<{ kept: Subagent | undefined; one: { updatedAt: string } }>,
  ) => kept !== undefined && Date.parse(kept.updatedAt) > Date.parse(one.updatedAt),
});

/** A sub-agent the daemon forgot: it leaves the store, its timeline goes, and its panel closes. */
export const dropSubagent = operation({
  label: "paseo.subagents.drop",
  depends: {
    all: subagents.controller,
    views: subagentViews.controller,
    panel: subagentPanel.controller,
  },
  run: (
    { all, views, panel },
    { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>,
  ) => {
    all.delete({ agent, id });
    views.delete({ agent, id });
    const shown = panel.get();
    if (shown?.open && shown.agent === agent && shown.id === id) {
      panel.set({ ...shown, open: false });
    }
  },
});

/**
 * Reads a lead's sub-agents whole: one the daemon no longer lists leaves, and the rest are as the list says. The ids in
 * `touched` (the watch told of them while the list was read) are newer than the list: it leaves them as they are.
 */
export const loadSubagents = operation({
  label: "paseo.subagents.load",
  input: z.object({
    agent: z.string(),
    touched: z.optional(z.custom<ReadonlySet<string>>((one) => one instanceof Set)),
  }),
  depends: {
    call: agentCall,
    entry: subagentEntry,
    drop: dropSubagent,
    all: subagents.controller,
  },
  run: async (
    { call, entry, drop, all },
    { input: { agent, touched = new Set<string>() }, signal },
  ) => {
    const answer = await call.run({
      input: { agent, method: "listProviderSubagents", args: [agent] },
    });
    if (answer.kind === "failed") return answer;

    if (signal.aborted) return { kind: "failed", error: "Chat closed" } as const;
    const read = listed.safeParse(answer.value);
    if (!read.success) {
      return {
        kind: "failed",
        error: "Paseo listed sub-agents in a shape Mission does not read",
      } as const;
    }

    const kept = new Set(read.data.subagents.map((one) => one.id));
    const gone = [...all.where({ agent }).get()].filter(
      (one) => !kept.has(one.id) && !touched.has(one.id),
    );
    // as a removed one: its timeline goes and its panel closes
    for (const one of gone) drop.run({ input: { agent, id: one.id } });
    for (const one of read.data.subagents.filter((each) => !touched.has(each.id))) {
      all.set(entry.run({ input: one }));
    }
    return { kind: "read", count: read.data.subagents.length } as const;
  },
});

/** A row of a sub-agent's projected timeline, as a line of its own (`agent` is the sub-agent), keyed by its first seq. */
const lineOf = operation({
  label: "paseo.subagents.lineOf",
  run: (_, { input: { id, row } }: Operation.Ctx<{ id: string; row: Row }>): Line => ({
    agent: id,
    id: String(row.seqStart ?? row.seq),
    at: row.seqStart ?? row.seq,
    item: row.item,
    phase: "complete",
    time: row.timestamp,
  }),
});

/** Whether the side panel shows this sub-agent now. */
const panelOn = operation({
  label: "paseo.subagents.on",
  depends: { panel: subagentPanel.controller },
  run: ({ panel }, { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>) => {
    const shown = panel.get();
    return shown?.open === true && shown.agent === agent && shown.id === id;
  },
});

/**
 * A change the daemon told: a sub-agent of this lead is kept, or leaves; a word older than the one kept stays out
 * (stale); an item of its timeline says whether its panel shows (then it reads the tail again); anything else is not
 * this lead's.
 */
export const takeSubagent = operation({
  label: "paseo.subagents.take",
  input: z.object({ agent: z.string(), message: z.unknown() }),
  depends: {
    entry: subagentEntry,
    newer: keptNewer,
    drop: dropSubagent,
    on: panelOn,
    all: subagents.controller,
  },
  run: ({ entry, newer, drop, on, all }, { input: { agent, message } }) => {
    const read = told.safeParse(message);
    if (!read.success) return { kind: "other" } as const;

    const said = read.data.payload;
    const lead = said.kind === "upsert" ? said.subagent.parentAgentId : said.parentAgentId;
    if (lead !== agent) return { kind: "other" } as const;

    switch (said.kind) {
      case "remove":
        drop.run({ input: { agent, id: said.subagentId } });
        return { kind: "removed", id: said.subagentId } as const;
      case "timeline": {
        const shown = on.run({ input: { agent, id: said.subagentId } });
        return { kind: "timeline", id: said.subagentId, shown } as const;
      }
      case "upsert": {
        const one = said.subagent;
        if (newer.run({ input: { kept: all.of({ agent, id: one.id }).get(), one } })) {
          return { kind: "stale", id: one.id } as const;
        }

        all.set(entry.run({ input: one }));
        return { kind: "taken", id: one.id } as const;
      }
    }
  },
});

/** A sub-agent's newest timeline items, read from the daemon now, as its lines. */
const readSubagent = operation({
  label: "paseo.subagents.read",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { call: agentCall, toLine: lineOf },
  run: async ({ call, toLine }, { input: { agent, id } }) => {
    const answer = await call.run({
      input: {
        agent,
        method: "fetchProviderSubagentTimeline",
        args: [agent, id, { direction: "tail", limit: newest, timeout: deadline }],
      },
    });
    if (answer.kind === "failed") return { kind: "failed", error: answer.error } as const;

    const read = page.safeParse(answer.value);
    if (!read.success) {
      return {
        kind: "failed",
        error: "Paseo gave the timeline in a shape Mission does not read",
      } as const;
    }

    // Keep the same bound on the one cached panel even when a daemon ignores the requested limit.
    const lines = read.data.rows.slice(-newest).map((row) => toLine.run({ input: { id, row } }));
    return { kind: "read", lines } as const;
  },
});

/**
 * The side panel on this sub-agent, open: what it showed before (none, another one, this one open or closed). Another
 * one's timeline goes.
 */
const showPanel = operation({
  label: "paseo.subagents.show",
  depends: { panel: subagentPanel.controller, views: subagentViews.controller },
  run: (
    { panel, views },
    { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>,
  ) => {
    const before = panel.get();
    panel.set({ agent, id, open: true });
    if (!before) return "none" as const;
    if (before.agent === agent && before.id === id) return before.open ? "open" : "closed";

    views.delete({ agent: before.agent, id: before.id });
    return "other" as const;
  },
});

/** The view of this sub-agent while the side panel shows it; else none. */
const shownView = operation({
  label: "paseo.subagents.shown",
  depends: { views: subagentViews.controller, on: panelOn },
  run: ({ views, on }, { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>) =>
    on.run({ input: { agent, id } }) ? views.of({ agent, id }).get() : undefined,
});

/** A read of a sub-agent's tail: its lines, or why not. */
type Answer = { kind: "failed"; error: string } | { kind: "read"; lines: readonly Line[] };

/** A stream's words come fast: after a read, the next one waits this long, so the panel does not read on and on. */
const settle = 250;

/** The lines a read gave, with each line that did not change kept as it was: its row draws nothing again. */
const keepLines = operation({
  label: "paseo.subagents.keep",
  run: (
    _,
    { input: { kept, came } }: Operation.Ctx<{ kept: readonly Line[]; came: readonly Line[] }>,
  ) => {
    const old = new Map(kept.map((one) => [one.id, one]));
    return came.map((one) => {
      const was = old.get(one.id);
      return was?.time === one.time && JSON.stringify(was.item) === JSON.stringify(one.item)
        ? was
        : one;
    });
  },
});

/** A sub-agent's view after a read: the lines it gave (each unchanged one kept), or the error (lines it had stay). */
const viewAfter = operation({
  label: "paseo.subagents.after",
  depends: { keep: keepLines },
  run: (
    { keep },
    { input: { view, answer } }: Operation.Ctx<{ view: SubagentView; answer: Answer }>,
  ): SubagentView =>
    answer.kind === "read"
      ? {
          ...view,
          state: "read",
          error: "",
          lines: keep.run({ input: { kept: view.lines, came: answer.lines } }),
          busy: false,
        }
      : {
          ...view,
          state: view.state === "read" ? "read" : "failed",
          error: answer.error,
          busy: false,
        },
});

/** Where the side panel is for this sub-agent: open on it, shut on it, or away (on another one, or none). */
const panelAt = operation({
  label: "paseo.subagents.at",
  depends: { panel: subagentPanel.controller },
  run: ({ panel }, { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>) => {
    const shown = panel.get();
    if (shown?.agent !== agent || shown.id !== id) return "away" as const;
    return shown.open ? ("open" as const) : ("shut" as const);
  },
});

/**
 * A read's answer, into the sub-agent's view, and what comes next: a word came while it read, one more read (after a
 * failed read, only if none failed before), and the view stays busy until then. The panel shut meanwhile keeps the
 * lines, for its exit and its next open; moved to another sub-agent, they go.
 */
const landRead = operation({
  label: "paseo.subagents.land",
  depends: { views: subagentViews.controller, where: panelAt, after: viewAfter },
  run: (
    { views, where, after },
    {
      input: { agent, id, answer, failed },
    }: Operation.Ctx<{ agent: string; id: string; answer: Answer; failed: number }>,
  ) => {
    const at = where.run({ input: { agent, id } });
    const view = views.of({ agent, id }).get();
    if (!view || at === "away") {
      views.delete({ agent, id });
      return "closed" as const;
    }

    const tries = answer.kind === "read" ? 0 : failed + 1;
    const again = at === "open" && view.stale && tries < 2;
    views.set({ ...after.run({ input: { view, answer } }), busy: again });
    if (at === "shut") return "closed" as const;
    return again ? ("again" as const) : ("done" as const);
  },
});

/** What a last read comes to: its lines counted, or why it failed. */
const outcomeOf = operation({
  label: "paseo.subagents.outcome",
  run: (_, { input: answer }: Operation.Ctx<Answer>) =>
    answer.kind === "failed"
      ? ({ kind: "failed", error: answer.error } as const)
      : ({ kind: "read", count: answer.lines.length } as const),
});

/**
 * A chain of reads ended (its answer landed, the panel shut, a wait cut short, a read that threw): the view it held busy
 * is free, so the next open or word reads again. The panel shut on it keeps the lines; moved away, they go.
 */
const idleView = operation({
  label: "paseo.subagents.idle",
  depends: { views: subagentViews.controller, where: panelAt },
  run: (
    { views, where },
    { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>,
  ) => {
    const view = views.of({ agent, id }).get();
    if (where.run({ input: { agent, id } }) === "away") views.delete({ agent, id });
    else if (view?.busy) views.set({ ...view, busy: false });
  },
});

/**
 * Reads the shown sub-agent's tail into its panel, whole: the daemon's projection replaces the lines, in its order. A
 * word that came while it read reads it once more, a moment later.
 */
const fillSubagent = operation({
  label: "paseo.subagents.fill",
  depends: {
    views: subagentViews.controller,
    shown: shownView,
    read: readSubagent,
    land: landRead,
    outcome: outcomeOf,
    idle: idleView,
  },
  run: async (
    { views, shown, read, land, outcome, idle },
    { input: { agent, id }, clock, signal }: Operation.Ctx<{ agent: string; id: string }>,
  ) => {
    let failed = 0;
    try {
      for (;;) {
        const view = shown.run({ input: { agent, id } });
        if (!view) return { kind: "closed" } as const;

        views.set({ ...view, busy: true, stale: false });
        // one read at a time for a panel: the next waits for this one
        const answer = await read.run({ input: { agent, id } });
        const next = land.run({ input: { agent, id, answer, failed } });
        if (next === "closed") return { kind: "closed" } as const;
        if (next === "done") return outcome.run({ input: answer });
        if (answer.kind === "failed") failed += 1;

        // the scope's clock: a scope that closes cuts the wait short
        await clock.sleep(settle, signal);
      }
    } finally {
      idle.run({ input: { agent, id } });
    }
  },
});

/**
 * The watch told a word of a sub-agent's timeline, or came in again (then the one the panel shows): its tail is read
 * again while its panel shows. A read out already reads once more after it: the words coalesce.
 */
export const refreshSubagent = operation({
  label: "paseo.subagents.refresh",
  input: z.object({ agent: z.string(), id: z.optional(z.string()) }),
  depends: {
    views: subagentViews.controller,
    panel: subagentPanel.controller,
    shown: shownView,
    fill: fillSubagent,
  },
  run: async ({ views, panel, shown, fill }, { input: { agent, id } }) => {
    const open = panel.get();
    const target = id ?? (open?.agent === agent ? open.id : "");
    const view = shown.run({ input: { agent, id: target } });
    if (!view) return { kind: "unseen" } as const;
    if (view.busy) {
      views.set({ ...view, stale: true });
      return { kind: "queued" } as const;
    }

    const done = await fill.run({ input: { agent, id: target } });
    return { kind: "refreshed", outcome: done.kind } as const;
  },
});

/**
 * Whether the panel keeps the view it has: a read is out (it reads once more after it, so no second read goes
 * alongside), or the panel showed it already and it read.
 */
const keepView = operation({
  label: "paseo.subagents.reuse",
  depends: { views: subagentViews.controller },
  run: (
    { views },
    {
      input: { agent, id, was },
    }: Operation.Ctx<{ agent: string; id: string; was: "none" | "other" | "open" | "closed" }>,
  ) => {
    const view = views.of({ agent, id }).get();
    if (view?.busy) {
      views.set({ ...view, stale: true });
      return true;
    }

    return was === "open" && view !== undefined && view.state !== "failed";
  },
});

/**
 * Opens the side panel on a sub-agent, its timeline read from the daemon now; the one it showed before goes. Shown
 * already, or a read out, it stays as it is; closed while it read, it stays closed.
 */
export const openSubagent = operation({
  label: "paseo.subagents.open",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: {
    views: subagentViews.controller,
    show: showPanel,
    keep: keepView,
    fill: fillSubagent,
  },
  run: async ({ views, show, keep, fill }, { input: { agent, id } }) => {
    const was = show.run({ input: { agent, id } });
    if (keep.run({ input: { agent, id, was } })) return { kind: "shown" } as const;

    views.set({ agent, id, state: "reading", error: "", lines: [], busy: false, stale: false });
    const done = await fill.run({ input: { agent, id } });
    switch (done.kind) {
      case "closed":
        return { kind: "closed" } as const;
      case "failed":
        return { kind: "failed", error: done.error } as const;
      case "read":
        return { kind: "opened", count: done.count } as const;
    }
  },
});

/** Closes the side panel; the timeline it showed stays while the panel goes, and leaves when another opens. */
export const closeSubagent = operation({
  label: "paseo.subagents.close",
  depends: { panel: subagentPanel.controller },
  run: ({ panel }) => {
    const shown = panel.get();
    if (!shown?.open) return { kind: "none" } as const;

    panel.set({ ...shown, open: false });
    return { kind: "closed" } as const;
  },
});

/** The chat's watch let go (it left the chat): its sub-agent panel closes, and its timeline goes, never shown stale. */
export const releasePanel = operation({
  label: "paseo.subagents.release",
  depends: { panel: subagentPanel.controller, views: subagentViews.controller },
  run: ({ panel, views }, { input: { agent } }: Operation.Ctx<{ agent: string }>) => {
    const shown = panel.get();
    if (shown?.agent !== agent) return { kind: "none" } as const;

    views.delete({ agent, id: shown.id });
    panel.set({ ...shown, open: false });
    return { kind: "released" } as const;
  },
});

const leadId = tag<string>({ label: "paseo.subagents.agent" });

const callId = tag<string>({ label: "paseo.subagents.call" });

/**
 * Follows a lead's sub-agents while something reads them: the daemon's changes, and its list once the watch is in (what
 * came before it). A chat's count of its sub-agents holds it; so can a list of them.
 */
export const watchSubagents = resource({
  label: "paseo.subagents.watch",
  config: { agent: leadId.required },
  depends: (c) => ({
    observe: bridge.api["daemon.observe"],
    route: chatHost({ agent: c.agent }),
    rounds: linkRounds.controller,
    pongs: pongRounds.controller,
    load: loadSubagents,
    take: takeSubagent,
    refresh: refreshSubagent,
    release: releasePanel,
  }),
  factory: (
    { observe, route, rounds, pongs, load, take, refresh, release },
    { config: { agent }, defer },
  ) => {
    const left = new AbortController();
    defer(left.abort.bind(left));
    // let go, the chat is gone: its panel goes with it
    defer(() => void release.run({ input: { agent } }));
    // a watch that ended or failed: how many tries since one last came in, and the next try; a list given up, its next
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    // a list given up is asked once more, once each time a watch comes in
    let retried = false;
    defer(() => {
      clearTimeout(retry);
      clearTimeout(again);
    });
    // the lists, one after another: an older answer never lands after a newer one; and the ids the watch told of since
    // the list in flight was asked, which it leaves as they are
    let reads = Promise.resolve();
    let touched = new Set<string>();

    const self = {
      read: () => {
        reads = reads.then(self.list).then(
          (outcome) => {
            if (outcome === "given") self.later();
          },
          () => undefined,
        );
      },

      // A watch let go reads no more; a list that hangs is given up at its deadline, and the queue goes on.
      list: () => {
        if (left.signal.aborted) return undefined;

        touched = new Set();
        const late = new AbortController();
        const timer = setTimeout(() => late.abort(), deadline);
        const signal = AbortSignal.any([left.signal, late.signal]);
        const given = new Promise<"given">((done) =>
          signal.addEventListener("abort", () => done("given"), { once: true }),
        );
        return Promise.race([
          load.run({ input: { agent, touched }, signal }).then(() => "read" as const),
          given,
        ]).finally(() => clearTimeout(timer));
      },

      // A list given up at its deadline is asked once more a second later, once for each watch that comes in: a daemon
      // that hangs is not asked on and on, and the reconnect keeps its own wait.
      later: () => {
        if (left.signal.aborted || retried) return;

        retried = true;
        clearTimeout(again);
        again = setTimeout(self.read, 1000);
      },

      // The panel's sub-agent (or the one it shows), read again; a read out already reads once more after it.
      fresh: (id?: string) => void refresh.run({ input: { agent, id } }).catch(() => undefined),

      // An old word (stale) changed nothing: the list in flight may still set that sub-agent.
      took: (message: unknown) => {
        const answer = take.run({ input: { agent, message } });
        switch (answer.kind) {
          case "other":
          case "stale":
            return;
          case "timeline":
            if (answer.shown) self.fresh(answer.id);
            return;
          case "taken":
          case "removed":
            touched.add(answer.id);
        }
      },

      // The daemon's changes until the watch ends or fails; once in, the list again for what came before it. A lead on a
      // linked host is watched on that host (its home, as agentCall reads it; bugee xr2 item 9).
      listen: async () => {
        const mine = new AbortController();
        const server = route.get();
        const seen = await observe.run({
          input: {
            method: "observeEvents",
            args: [["agent.provider_subagents.update"]],
            ...(server ? { server } : {}),
          },
          signal: AbortSignal.any([left.signal, mine.signal]),
        });
        try {
          for await (const one of seen) {
            if (left.signal.aborted || one.kind === "error") return;
            if (one.kind === "snapshot") {
              clearTimeout(startup);
              tries = 0;
              retried = false;
              self.read();
              self.fresh();
            }
            if (one.kind === "update") self.took(one.message);
          }
        } finally {
          mine.abort();
        }
      },

      open: () => {
        clearTimeout(retry);
        retry = undefined;
        void self
          .listen()
          .catch(() => undefined)
          .then(self.lost);
      },

      // The first sign of recovery can beat the timer. Leave a watch already opening or live alone.
      resume: () => {
        if (retry !== undefined && !left.signal.aborted) self.open();
      },

      // 250 ms, then slower, at most 30 s: each try since a watch last came in waits twice as long.
      wait: () => {
        const wait = Math.min(30_000, 250 * 2 ** Math.min(tries, 7));
        tries += 1;
        return wait;
      },

      // A lost watch (offline, a sleep, a server restart) opens again after 250 ms, then slower, at most every 30 s.
      lost: () => {
        if (left.signal.aborted) return;

        retry = setTimeout(self.resume, self.wait());
      },
    };

    defer(rounds.watch(self.resume));
    defer(pongs.watch(self.resume));

    // A prompt subscription needs only its snapshot read. A slow or unsupported one still gets a list.
    // If that read has started, the snapshot queues a second read to catch changes before the watch began.
    const startup = setTimeout(self.read, 200);
    defer(() => clearTimeout(startup));
    self.open();
    return self;
  },
});

/**
 * A lead's Agent calls and the sub-agent each launched, as one text: "call id" pairs, the first sub-agent of a call as
 * the list has it. A sub-agent's state, title or words leave it the same, so what reads it does not run again.
 */
const launches = resource({
  label: "paseo.subagents.calls",
  config: { agent: leadId.required },
  depends: (c) => ({ mine: subagents.where({ agent: c.agent }) }),
  factory: ({ mine }) => {
    const first = new Map<string, string>();
    for (const one of mine.get()) {
      if (one.callId && !first.has(one.callId)) first.set(one.callId, one.id);
    }

    return [...first].map((pair) => pair.join("\x1f")).join("\x1e");
  },
});

/**
 * The id of the sub-agent an Agent call launched, "" if the daemon has not told of one; the card reads that sub-agent
 * with `subagents.of`. It reads only which call launched which, so another sub-agent's change builds no card again.
 */
export const subagentOf = resource({
  label: "paseo.subagents.launched",
  config: { agent: leadId.required, call: callId.required },
  depends: (c) => ({ calls: launches({ agent: c.agent }) }),
  factory: ({ calls }, { config }) => {
    const head = `${config.call}\x1f`;
    const pair = config.call
      ? calls
          .get()
          .split("\x1e")
          .find((one) => one.startsWith(head))
      : "";
    return pair ? pair.slice(head.length) : "";
  },
});

/** Only active helpers appear in the working list. Keep every descriptor for cards and resumed work. */
export const subagentList = resource({
  label: "paseo.subagents.list",
  config: { agent: leadId.required },
  depends: (c) => ({
    mine: subagents.where({ agent: c.agent }),
    watch: watchSubagents({ agent: c.agent }),
  }),
  factory: ({ mine }) => {
    const all = mine.get();
    const shown = all
      .filter((one) => one.status === "running")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const failed = all.filter((one) => one.status === "failed").length;
    return { shown, done: all.length - shown.length, failed };
  },
});

/** Sort history only while expanded. Newer updates, including failures, come first. */
export const subagentHistory = resource({
  label: "paseo.subagents.history",
  config: { agent: leadId.required },
  depends: (c) => ({ mine: subagents.where({ agent: c.agent }) }),
  factory: ({ mine }) =>
    mine
      .get()
      .filter((one) => one.status !== "running")
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)),
});
