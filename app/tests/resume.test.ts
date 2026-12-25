import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import {
  againArchived,
  findSessions,
  importSession,
  loadArchived,
  resume,
  sessions,
  shelf,
} from "@/paseo/resume";

import { fakeLink, joined } from "./browser/paseo-side";

// Resume and import, as Paseo's app has them: the archived agents are read newest archive first; Resume is Paseo's
// Unarchive (a refresh from what the daemon stored) and opens the chat; the providers' recent sessions are read in a
// folder or every folder, and one imports as an agent whose chat opens. A daemon that fails says why.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const archivedPage = {
  entries: [
    {
      agent: { id: "x1", title: "m: mission/road-loop", archivedAt: "2026-12-11T10:24:10Z" },
      project: { projectName: "mission" },
    },
    { agent: { id: "x2", title: null, archivedAt: null }, project: null },
  ],
  pageInfo: { hasMore: true, nextCursor: "c2", prevCursor: null },
};

const recentPage = {
  entries: [
    {
      providerId: "claude",
      providerLabel: "Claude",
      providerHandleId: "s1",
      cwd: "/repo",
      title: null,
      firstPromptPreview: "Fix the build\nthen ship it",
      lastPromptPreview: "ship it",
      lastActivityAt: "2026-12-12T06:32:06Z",
    },
  ],
  filteredAlreadyImportedCount: 2,
  providerErrors: [{ provider: "easel", message: "timeout" }],
};

/** What the fake daemon answers each call; a refresh says the agent came back. */
const answers: Record<string, unknown> = {
  fetchAgentHistory: archivedPage,
  fetchRecentProviderSessions: recentPage,
  importAgent: { id: "a7" },
};

const refreshed = { agentId: "x1", requestId: "r1", timelineSize: 3 };

test("archived agents are read and one resumes; a provider's session is found and imports; each failure says why", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const down = new Set<string>();

  const fake = fakeLink([], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);

      if (down.has(method)) throw new Error("Paseo is down");

      return answers[method] ?? refreshed;
    },
  });
  const backend = paseo({
    store: { getItem: () => null, setItem: () => undefined },
    go: (href) => went.push(href),
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  expect(await live.run(loadArchived, { input: { search: "" } })).toEqual({
    kind: "listed",
    count: 2,
  });
  expect(calls.at(-1)).toBe(
    'fetchAgentHistory [{"filter":{"archivedOnly":true},"sort":[{"key":"archived_at","direction":"desc"}],"page":{"limit":50}}]',
  );
  expect(live.resolve(shelf)).toEqual({
    state: "done",
    entries: [
      {
        id: "x1",
        title: "m: mission/road-loop",
        project: "mission",
        archivedAt: "2026-12-11T10:24:10Z",
      },
      { id: "x2", title: "", project: "", archivedAt: "" },
    ],
    more: true,
    error: "",
    search: "",
  });

  await live.run(loadArchived, { input: { search: "road" } });
  expect(calls.at(-1)).toContain('"search":"road"');

  expect(await live.run(resume, { input: { agent: "x1" } })).toEqual({ kind: "resumed" });
  expect(calls.at(-1)).toBe('refreshAgent ["x1"]');
  expect(went).toEqual(["/agents/x1"]);
  expect(
    live.resolve(shelf).entries.map((one) => one.id),
  ).toEqual(["x2"]);

  expect(await live.run(findSessions, { input: { cwd: "/repo", query: "" } })).toEqual({
    kind: "found",
    count: 1,
  });
  expect(calls.at(-1)).toBe('fetchRecentProviderSessions [{"limit":30,"cwd":"/repo"}]');
  expect(live.resolve(sessions)).toEqual({
    state: "done",
    entries: [
      {
        provider: "claude",
        handle: "s1",
        cwd: "/repo",
        title: "Fix the build",
        at: "2026-12-12T06:32:06Z",
      },
    ],
    skipped: ["easel: timeout"],
    error: "",
  });

  await live.run(findSessions, { input: { cwd: "", query: "build" } });
  expect(calls.at(-1)).toBe('fetchRecentProviderSessions [{"limit":30,"query":"build"}]');

  expect(
    await live.run(importSession, { input: { provider: "claude", handle: "s1", cwd: "/repo" } }),
  ).toEqual({ kind: "imported", id: "a7" });
  expect(calls.at(-1)).toBe(
    'importAgent [{"providerId":"claude","providerHandleId":"s1","cwd":"/repo"}]',
  );
  expect(went).toEqual(["/agents/x1", "/agents/a7"]);

  // the daemon fails: each says why, and nothing opens
  for (const method of [
    "fetchAgentHistory",
    "refreshAgent",
    "fetchRecentProviderSessions",
    "importAgent",
  ]) {
    down.add(method);
  }

  const unread = await live.run(loadArchived, { input: { search: "" } });
  expect(unread).toEqual({ kind: "failed", error: "Paseo is down" });
  expect(live.resolve(shelf)).toEqual({
    state: "failed",
    entries: [],
    more: false,
    error: "Paseo is down",
    search: "",
  });

  // back, and down again before the list is read again: it keeps its search and says why
  await live.run(loadArchived, { input: { search: "road" } });
  expect(await live.run(againArchived, { input: {} })).toEqual({
    kind: "failed",
    error: "Paseo is down",
  });
  expect(live.resolve(shelf)).toMatchObject({ state: "failed", search: "road" });

  expect(await live.run(resume, { input: { agent: "x2" } })).toEqual({
    kind: "failed",
    error: "Paseo is down",
  });

  expect(await live.run(findSessions, { input: { cwd: "/repo", query: "" } })).toEqual({
    kind: "failed",
    error: "Paseo is down",
  });
  expect(live.resolve(sessions).state).toBe("failed");

  expect(
    await live.run(importSession, { input: { provider: "claude", handle: "s1", cwd: "/repo" } }),
  ).toEqual({ kind: "failed", error: "Paseo is down" });
  expect(went).toEqual(["/agents/x1", "/agents/a7"]);

  await live.close();
});
