import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { farLeads } from "@/paseo/far";

import "@/style.css";

import { leg, mission, openMission } from "./mission-screen";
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

function checkStatus(host: HTMLElement) {
  const strip = host.querySelector("[data-working]");
  const word = strip?.querySelector(".sr-only");
  if (!strip || !word) throw new Error("missing working status");
  expect(strip.getAttribute("role")).toBe("status");
  expect(word.textContent).toBe("Working");
  expect(word.getBoundingClientRect().width).toBeLessThanOrEqual(1);
  expect(getComputedStyle(word).position).toBe("absolute");

  const pacman = strip.querySelector(".working-pacman");
  expect(pacman?.checkVisibility()).toBe(true);
  expect(pacman?.getAttribute("aria-hidden")).toBe("true");
  // two jaws and four dots
  expect(pacman?.children).toHaveLength(6);
  expect(strip.querySelector(".tabular-nums")?.getBoundingClientRect().width).toBeGreaterThan(1);
  return strip;
}

test("while the agent works the strip over the box counts its time and jobs; the ring by send opens its context", async () => {
  const since = new Date(Date.now() - 75_000).toISOString();
  const calls: string[] = [];
  const fake = fakeLink([entry("running", since)], false, {
    call: async (method, _args, server) => {
      calls.push(method + " " + (server ?? "local"));
      if (method === "getDaemonConfig") return { config: {} };
      return {
        providers: [
          {
            providerId: "claude",
            status: "available",
            windows: [{ id: "week", label: "Weekly", usedPct: 51 }],
          },
          {
            providerId: "work",
            status: "available",
            windows: [{ id: "day", label: "Daily", usedPct: 100 }],
          },
          { providerId: "token", status: "unavailable", windows: [] },
        ],
      };
    },
  });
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

  // Pacman and the elapsed time stay visible. Only screen readers need the status word.
  await expect
    .poll(() => host.querySelector("[data-working]")?.textContent ?? "")
    .toMatch(/^Working/);
  const strip = checkStatus(host);
  await expect.poll(() => strip.textContent, { timeout: 3_000 }).toMatch(/^Working1m 1\ds$/);
  expect(host.querySelector('[aria-label="Working"]')).toBeNull();

  // beside send: the ring; a tap shows the context in tokens and the provider's own figures
  const ring = host.querySelector('[aria-label="Context 33% full"]');
  if (!(ring instanceof HTMLButtonElement)) throw new Error("no context ring");
  expect(calls).not.toContain("listProviderUsage local");
  await act(async () => ring.click());
  await expect
    .poll(() => document.body.querySelector("[data-slot=popover-content]")?.textContent ?? "")
    .toContain("Context331k of 1M · 33%Cache read2.1MCost$4.20");
  const accounts = () => document.querySelector("[data-ring-accounts]")?.textContent;
  await expect.poll(accounts).toContain("1 at limit");
  expect(accounts()).toContain("1 unknown");
  expect(accounts()).toContain("claudeCurrentWeekly 51%");
  expect(accounts()).toContain("workDaily 100%");
  expect(calls).toContain("listProviderUsage local");

  const column = host.querySelector("[data-composer-column]");
  if (!column) throw new Error("no composer column");
  const top = column.getBoundingClientRect().top;
  // the turn ends: the strip goes; the ring stays
  await act(async () => fake.tell({ kind: "all", entries: [entry("idle", since)] }));
  await expect.poll(() => host.querySelector("[data-working]")).toBeNull();
  expect(host.querySelector("[data-work-line]")?.getBoundingClientRect().height).toBe(0);
  expect(column.getBoundingClientRect().top).toBe(top);
  expect(host.querySelector('[aria-label="Context 33% full"]')).not.toBeNull();

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("one line over the box: the turn's facets, then its sub-agents, whose rows open over the chat and move nothing", async () => {
  const since = new Date(Date.now() - 75_000).toISOString();
  const fake = fakeLink([entry("running", since)], false, {
    call: async (_method, args) =>
      JSON.parse(
        JSON.stringify({
          parentAgentId: args[0],
          subagents: [
            {
              id: "s1",
              parentAgentId: "a1",
              parentSubagentId: null,
              provider: "claude",
              title: "Config hunt",
              description: "Look for the config",
              status: "running",
              createdAt: since,
              updatedAt: since,
              toolCallId: "toolu_s1",
              cwd: "/wt/config-hunt",
              subtitle: null,
            },
          ],
          error: null,
        }),
      ),
    observe: (_method, _args, listener) => {
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => undefined;
    },
  });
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

  const line = host.querySelector("[data-work-line]");
  if (!(line instanceof HTMLElement)) throw new Error("no working line");
  const timer = () => line.querySelector("[data-working]")?.textContent;
  await expect.poll(timer).toMatch(/^Working1m 1\ds/);
  const helper = () => line.querySelector("[data-entry=s1]")?.textContent;
  await expect.poll(helper).toContain("Config hunt");
  expect(line.offsetHeight).toBeLessThanOrEqual(40);
  const box = host.querySelector("[data-composer-column]");
  const top = box?.getBoundingClientRect().top;
  await act(async () => fake.tell({ kind: "all", entries: [entry("idle", since)] }));
  await expect.poll(timer).toBeUndefined();
  expect(helper()).toContain("Config hunt");
  expect(box?.getBoundingClientRect().top).toBe(top);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a linked mission shows Pacman without a turn timestamp and stops on its own host", async () => {
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    timelines: { "far-design": [] },
  });
  try {
    const box = () => screen.element.querySelector("[data-composer]");
    await expect
      .poll(() => screen.element.querySelector("[data-working]")?.textContent)
      .toBe("Working");
    expect(screen.element.querySelector("[data-working] .working-pacman")).toBeTruthy();
    expect(box()?.querySelector('[name="queue"]')).toBeTruthy();

    box()?.querySelector<HTMLButtonElement>('[aria-label="Stop"]')?.click();
    await expect.poll(() => screen.stopped).toEqual(["far-design"]);
    expect(screen.routed).toContain("cancelAgent srv-far");
    expect(screen.routed).not.toContain("cancelAgent home");

    const lead = screen.server.resolve(farLeads.of({ id: "far-design" })).get();
    if (!lead) throw new Error("Missing linked lead");
    screen.server.controller(farLeads).set({ ...lead, stale: true });
    await expect.poll(() => screen.element.querySelector("[data-working]")).toBeNull();
    expect(box()?.querySelector('[aria-label="Stop"]')).toBeNull();
    expect(box()?.querySelector('[aria-label="Account usage"]')).toBeTruthy();
  } finally {
    await screen.close();
  }
});

test("a mission without context still reads the accounts of its own host", async () => {
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "idle" },
    calls: {
      getDaemonConfig: () => ({ config: {} }),
      listProviderUsage: () => ({
        providers: [
          {
            providerId: "work",
            status: "available",
            windows: [
              { id: "week", label: "Weekly", usedPct: 20 },
              { id: "short", label: "Short", usedPct: null },
            ],
          },
        ],
      }),
    },
  });
  try {
    const ring = () => document.querySelector<HTMLButtonElement>('[aria-label="Account usage"]');
    await expect.poll(ring).toBeTruthy();
    ring()?.click();

    const text = () => document.querySelector("[data-ring-accounts]")?.textContent;
    await expect.poll(text).toContain("2 unknown");
    expect(text()).toContain("claudeCurrentNot known");
    expect(screen.routed).toContain("listProviderUsage srv-far");
    expect(screen.routed).not.toContain("listProviderUsage home");
  } finally {
    await screen.close();
  }
});
