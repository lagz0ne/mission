import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { readFault } from "./read-fault";
import { go } from "./state";

// Resume and import, as Paseo's app has them. An archived agent comes back with Paseo's Unarchive: the daemon reloads
// it from what it stored and it is listed again. A provider's own session (one Paseo never ran) becomes an agent with
// Paseo's Import session; the daemon reads its history in.

/** An archived agent, as the archived list shows it. */
export type Archived = {
  id: string;
  title: string;
  project: string;
  archivedAt: string;
};

/** The archived agents, newest archive first, as last read. */
export type Shelf = {
  state: "idle" | "loading" | "done" | "failed";
  entries: readonly Archived[];
  /** More archived agents than one page holds. */
  more: boolean;
  error: string;
  /** what the last read searched for */
  search: string;
};

export const shelf = data<Shelf>({
  label: "paseo.archived",
  initial: { state: "idle", entries: [], more: false, error: "", search: "" },
});

/** What the daemon says of its agents' history: a page of them, each with its project. */
const history = z.custom<{
  entries: readonly {
    agent: { id: string; title: string | null; archivedAt?: string | null };
    project: { projectName: string } | null;
  }[];
  pageInfo: { hasMore: boolean };
}>();

/** The archived agents a page shows. */
const page = 50;

/** Reads the archived agents into `shelf`, newest archive first; `search` picks by title. */
export const loadArchived = operation({
  label: "paseo.archived.load",
  input: z.object({ search: z.string() }),
  depends: { readFault, call: bridge.api["daemon.call"], shelf: shelf.controller },
  run: async ({ readFault, call, shelf }, { input: { search } }) => {
    const mine: Shelf = { ...shelf.get(), state: "loading", error: "", search };
    shelf.set(mine);
    const answer = await call
      .run({
        input: {
          method: "fetchAgentHistory",
          args: [
            {
              filter: { archivedOnly: true },
              sort: [{ key: "archived_at", direction: "desc" }],
              page: { limit: page },
              ...(search ? { search } : {}),
            },
          ],
        },
      })
      .catch(readFault);
    // a newer search began while the daemon read: this answer is old
    if (shelf.get() !== mine) return { kind: "stale" } as const;

    if (answer.kind === "failed") {
      shelf.set({ state: "failed", entries: [], more: false, error: answer.error, search });
      return answer;
    }

    const read = history.parse(answer.value);
    const entries = read.entries.map(({ agent, project }) => ({
      id: agent.id,
      title: agent.title ?? "",
      project: project?.projectName ?? "",
      archivedAt: agent.archivedAt ?? "",
    }));
    shelf.set({ state: "done", entries, more: read.pageInfo.hasMore, error: "", search });
    return { kind: "listed", count: entries.length } as const;
  },
});

/** Paseo is back: the list is read again, with its search. The read asked while it was away may never answer. */
export const againArchived = operation({
  label: "paseo.archived.again",
  input: z.object({}),
  depends: { loadArchived, shelf: shelf.controller },
  run: ({ loadArchived, shelf }) => loadArchived.run({ input: { search: shelf.get().search } }),
});

/** Brings an archived agent back, as Paseo's Unarchive does, and opens its chat. */
export const resume = operation({
  label: "paseo.agent.resume",
  input: z.object({ agent: z.string() }),
  depends: { call: bridge.api["daemon.call"], shelf: shelf.controller, go },
  run: async ({ call, shelf, go }, { input: { agent } }) => {
    const answer = await call.run({ input: { method: "refreshAgent", args: [agent] } });
    if (answer.kind === "failed") return answer;

    const now = shelf.get();
    shelf.set({ ...now, entries: now.entries.filter((one) => one.id !== agent) });
    go(`/agents/${agent}`);
    return { kind: "resumed" } as const;
  },
});

/** A provider's session Paseo can import. */
export type Session = {
  provider: string;
  /** The provider's id of the session. */
  handle: string;
  cwd: string;
  /** Its title, or its first prompt. */
  title: string;
  at: string;
};

/** The sessions to import, as last read. */
export type Sessions = {
  state: "idle" | "loading" | "done" | "failed";
  entries: readonly Session[];
  /** Each provider that could not be read, and why. */
  skipped: readonly string[];
  error: string;
};

export const sessions = data<Sessions>({
  label: "paseo.import.sessions",
  initial: { state: "idle", entries: [], skipped: [], error: "" },
});

type Recent = Awaited<ReturnType<DaemonClient["fetchRecentProviderSessions"]>>;

const recent = z.custom<Recent>();

/** The sessions one read lists. */
const listed = 30;

/**
 * Reads the providers' recent sessions that Paseo has not run into `sessions`, newest first: in `cwd`, or in every
 * folder when it is empty (slower: the daemon reads every session on the host). `query` picks by their text.
 */
export const findSessions = operation({
  label: "paseo.import.find",
  input: z.object({ cwd: z.string(), query: z.string() }),
  depends: { readFault, call: bridge.api["daemon.call"], sessions: sessions.controller },
  run: async ({ readFault, call, sessions }, { input: { cwd, query } }) => {
    sessions.set({ state: "loading", entries: [], skipped: [], error: "" });
    const answer = await call
      .run({
        input: {
          method: "fetchRecentProviderSessions",
          args: [{ limit: listed, ...(cwd ? { cwd } : {}), ...(query ? { query } : {}) }],
        },
      })
      .catch(readFault);
    if (answer.kind === "failed") {
      sessions.set({ state: "failed", entries: [], skipped: [], error: answer.error });
      return answer;
    }

    const read = recent.parse(answer.value);
    const entries = read.entries.map((one) => ({
      provider: one.providerId,
      handle: one.providerHandleId,
      cwd: one.cwd,
      title: (one.title ?? one.firstPromptPreview ?? "").split("\n")[0] ?? "",
      at: one.lastActivityAt,
    }));
    const skipped = (read.providerErrors ?? []).map((one) => `${one.provider}: ${one.message}`);
    sessions.set({ state: "done", entries, skipped, error: "" });
    return { kind: "found", count: entries.length } as const;
  },
});

/** The agent Paseo made of a session. */
const made = z.custom<{ id: string }>();

/** Imports a provider's session as an agent, as Paseo's Import session does, and opens its chat. */
export const importSession = operation({
  label: "paseo.import",
  input: z.object({ provider: z.string(), handle: z.string(), cwd: z.string() }),
  depends: { call: bridge.api["daemon.call"], go },
  run: async ({ call, go }, { input: { provider, handle, cwd } }) => {
    const answer = await call.run({
      input: {
        method: "importAgent",
        args: [{ providerId: provider, providerHandleId: handle, cwd }],
      },
    });
    if (answer.kind === "failed") return answer;

    const id = made.parse(answer.value).id;
    go(`/agents/${id}`);
    return { kind: "imported", id } as const;
  },
});
