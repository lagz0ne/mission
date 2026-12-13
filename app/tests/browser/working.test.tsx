import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

// What the agent's turn is doing, as Paseo shows it (the human, 12-13): over the box, a live dot, the turn's time, its
// jobs in the background; beside send, how full its context is, a ring that opens the provider's figures.

/** The agent as the daemon lists it: `status`, with its usage when `busy`. */
const entry = (status: string, since: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "m: mission/app",
        status,
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
        lastUsage: { contextWindowUsedTokens: 331_000, contextWindowMaxTokens: 1_000_000 },
        sessionMetrics: [
          { label: "Cache read", value: "2.1M" },
          { label: "Cost", value: "$4.20", tone: "danger" },
        ],
        activeTurn: status === "running" ? { turnId: "t1", startedAt: since } : null,
        backgroundWork: { count: 3, runningCount: 2 },
      },
      project: { projectName: "mission" },
    }),
  );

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

test("while the agent works the strip over the box counts its time and jobs; the ring by send opens its context", async () => {
  const since = new Date(Date.now() - 75_000).toISOString();
  const fake = fakeLink([entry("running", since)], false);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Composer agent="a1" />
      </ScopeProvider>,
    ),
  );

  // over the box: the dot, Working, the turn's time (by the second), the jobs that still run
  await expect
    .poll(() => host.querySelector("[data-working]")?.textContent ?? "")
    .toMatch(/^Working/);
  const strip = host.querySelector("[data-working]");
  expect(strip?.querySelector("svg.working-ring")).not.toBeNull();
  await expect
    .poll(() => strip?.textContent ?? "", { timeout: 3_000 })
    .toMatch(/^Working1m 1\ds· 2 in the background$/);
  expect(host.querySelector('[aria-label="Working"]')).toBeNull();

  // beside send: the ring; a tap shows the context in tokens and the provider's own figures
  const ring = host.querySelector('[aria-label="Context 33% full"]');
  if (!(ring instanceof HTMLButtonElement)) throw new Error("no context ring");
  await act(async () => ring.click());
  await expect
    .poll(() => document.body.querySelector("[data-slot=popover-content]")?.textContent ?? "")
    .toBe("Context331k of 1M · 33%Cache read2.1MCost$4.20");

  // the turn ends: the strip goes; the ring stays
  await act(async () => fake.tell({ kind: "all", entries: [entry("idle", since)] }));
  await expect.poll(() => host.querySelector("[data-working]")).toBeNull();
  expect(host.querySelector('[aria-label="Context 33% full"]')).not.toBeNull();

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
