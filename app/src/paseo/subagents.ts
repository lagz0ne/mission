import { data, operation, type Operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { TimelineItem } from "./daemon";
import type { Line } from "./feed";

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
  updatedAt: string;
};

/** Each lead's sub-agents, by the lead and the sub-agent's id. */
export const subagents = data({
  label: "paseo.subagents",
  mode: "keyed",
  key: (one: Subagent) => ({ agent: one.agent, id: one.id }),
});

/** A sub-agent's own timeline, read when its card opens; a member is an open card. */
export type SubagentView = {
  agent: string;
  id: string;
  state: "reading" | "read" | "failed";
  error: string;
  lines: readonly Line[];
};

export const subagentViews = data({
  label: "paseo.subagents.views",
  mode: "keyed",
  key: (view: SubagentView) => ({ agent: view.agent, id: view.id }),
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
  updatedAt: z.string(),
  toolCallId: z.nullable(z.string()),
  cwd: z.optional(z.nullable(z.string())),
  subtitle: z.optional(z.nullable(z.string())),
});

/** The daemon's list of a lead's sub-agents. */
const listed = z.object({ subagents: z.array(described) });

/**
 * A change the daemon tells: a sub-agent that came or changed, or one it forgot (a rewind past its Agent call). Its
 * timeline items (kind "timeline") are read when a card opens.
 */
const told = z.object({
  type: z.literal("agent.provider_subagents.update"),
  payload: z.union([
    z.object({ kind: z.literal("upsert"), subagent: described }),
    z.object({ kind: z.literal("remove"), parentAgentId: z.string(), subagentId: z.string() }),
  ]),
});

/** A page of a sub-agent's timeline. */
const page = z.object({
  rows: z.array(
    z.object({ seq: z.number(), timestamp: z.string(), item: z.custom<TimelineItem>() }),
  ),
});

/** A list the daemon has not answered in this long is given up, so the next one can go. */
const deadline = 15_000;

/** A card reads at most this many of the sub-agent's newest items. */
const newest = 80;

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
  depends: { call: bridge.api["daemon.call"], entry: subagentEntry, all: subagents.controller },
  run: async ({ call, entry, all }, { input: { agent, touched = new Set<string>() } }) => {
    const answer = await call.run({ input: { method: "listProviderSubagents", args: [agent] } });
    if (answer.kind === "failed") return answer;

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
    for (const one of gone) all.delete({ agent, id: one.id });
    for (const one of read.data.subagents.filter((each) => !touched.has(each.id))) {
      all.set(entry.run({ input: one }));
    }
    return { kind: "read", count: read.data.subagents.length } as const;
  },
});

/** A sub-agent the daemon forgot: it leaves the store, and its card's timeline goes. */
export const dropSubagent = operation({
  label: "paseo.subagents.drop",
  depends: { all: subagents.controller, views: subagentViews.controller },
  run: ({ all, views }, { input: { agent, id } }: Operation.Ctx<{ agent: string; id: string }>) => {
    all.delete({ agent, id });
    views.delete({ agent, id });
  },
});

/**
 * A change the daemon told: a sub-agent of this lead is kept, or leaves; a word older than the one kept stays out
 * (stale); anything else is not this lead's.
 */
export const takeSubagent = operation({
  label: "paseo.subagents.take",
  input: z.object({ agent: z.string(), message: z.unknown() }),
  depends: {
    entry: subagentEntry,
    newer: keptNewer,
    drop: dropSubagent,
    all: subagents.controller,
  },
  run: ({ entry, newer, drop, all }, { input: { agent, message } }) => {
    const read = told.safeParse(message);
    if (!read.success) return { kind: "other" } as const;

    const said = read.data.payload;
    switch (said.kind) {
      case "remove":
        if (said.parentAgentId !== agent) return { kind: "other" } as const;
        drop.run({ input: { agent, id: said.subagentId } });
        return { kind: "removed", id: said.subagentId } as const;
      case "upsert": {
        const one = said.subagent;
        if (one.parentAgentId !== agent) return { kind: "other" } as const;
        if (newer.run({ input: { kept: all.of({ agent, id: one.id }).get(), one } })) {
          return { kind: "stale", id: one.id } as const;
        }

        all.set(entry.run({ input: one }));
        return { kind: "taken", id: one.id } as const;
      }
    }
  },
});

/** Opens a sub-agent's card to its timeline, read from the daemon now; open, it closes. */
export const openSubagent = operation({
  label: "paseo.subagents.open",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { call: bridge.api["daemon.call"], views: subagentViews.controller },
  run: async ({ call, views }, { input: { agent, id } }) => {
    if (views.of({ agent, id }).get()) {
      views.delete({ agent, id });
      return { kind: "closed" } as const;
    }

    views.set({ agent, id, state: "reading", error: "", lines: [] });
    const answer = await call.run({
      input: {
        method: "fetchProviderSubagentTimeline",
        args: [agent, id, { direction: "tail", limit: newest }],
      },
    });
    // closed while it read: it stays closed
    if (!views.of({ agent, id }).get()) return { kind: "closed" } as const;

    const read = answer.kind === "done" ? page.safeParse(answer.value) : undefined;
    if (!read?.success) {
      const error =
        answer.kind === "failed"
          ? answer.error
          : "Paseo gave the timeline in a shape Mission does not read";
      views.set({ agent, id, state: "failed", error, lines: [] });
      return { kind: "failed", error } as const;
    }

    const lines = read.data.rows.map((row) => ({
      agent: id,
      id: String(row.seq),
      at: row.seq,
      item: row.item,
      phase: "complete" as const,
      time: row.timestamp,
    }));
    views.set({ agent, id, state: "read", error: "", lines });
    return { kind: "opened", count: lines.length } as const;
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
  depends: { observe: bridge.api["daemon.observe"], load: loadSubagents, take: takeSubagent },
  factory: ({ observe, load, take }, { config: { agent }, defer }) => {
    const left = new AbortController();
    defer(left.abort.bind(left));
    // a watch that ended or failed: how many tries since one last came in, and the next try; a list given up, its next
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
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

      // A list given up at its deadline is asked once more, as slowly as a lost watch opens again: the daemon may be
      // busy, and the list then stays as it was until a watch comes in again.
      later: () => {
        if (left.signal.aborted) return;

        clearTimeout(again);
        again = setTimeout(self.read, self.wait());
      },

      // An old word (stale) changed nothing: the list in flight may still set that sub-agent.
      took: (message: unknown) => {
        const answer = take.run({ input: { agent, message } });
        switch (answer.kind) {
          case "other":
          case "stale":
            return;
          case "taken":
          case "removed":
            touched.add(answer.id);
        }
      },

      // The daemon's changes until the watch ends or fails; once in, the list again for what came before it.
      listen: async () => {
        const mine = new AbortController();
        const seen = await observe.run({
          input: { method: "observeEvents", args: [["agent.provider_subagents.update"]] },
          signal: AbortSignal.any([left.signal, mine.signal]),
        });
        try {
          for await (const one of seen) {
            if (one.kind === "error") return;
            if (one.kind === "snapshot") {
              tries = 0;
              self.read();
            }
            if (one.kind === "update") self.took(one.message);
          }
        } finally {
          mine.abort();
        }
      },

      open: () =>
        void self
          .listen()
          .catch(() => undefined)
          .then(self.lost),

      // 1 s, then slower, at most 30 s: each try since a watch last came in waits twice as long.
      wait: () => {
        const wait = Math.min(30_000, 1000 * 2 ** Math.min(tries, 5));
        tries += 1;
        return wait;
      },

      // A lost watch (offline, a sleep, a server restart) opens again after 1 s, then slower, at most every 30 s.
      lost: () => {
        if (left.signal.aborted) return;

        retry = setTimeout(() => {
          if (!left.signal.aborted) self.open();
        }, self.wait());
      },
    };

    // the list at once, for a daemon with no such watch too; then the watch
    self.read();
    self.open();
    return self;
  },
});

/** The sub-agent an Agent call launched, if the daemon has told of it. */
export const subagentOf = resource({
  label: "paseo.subagents.of",
  config: { agent: leadId.required, call: callId.required },
  depends: (c) => ({ mine: subagents.where({ agent: c.agent }) }),
  factory: ({ mine }, { config }) =>
    config.call ? ([...mine.get()].find((one) => one.callId === config.call) ?? null) : null,
});
