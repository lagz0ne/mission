import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Spinner } from "@/components/ui/spinner";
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

test("while the agent works the strip over the box counts its time and jobs; the ring by send opens its context", async () => {
  const since = new Date(Date.now() - 75_000).toISOString();
  const calls: string[] = [];
  const fake = fakeLink([entry("running", since)], false, {
    call: async (method, _args, server) => {
      calls.push(method + " " + (server ?? "local"));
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

  // over the box: the dot, Working, the turn's time (by the second); the jobs are counted by the list beside it (p-jobs)
  await expect
    .poll(() => host.querySelector("[data-working]")?.textContent ?? "")
    .toMatch(/^Working/);
  const strip = host.querySelector("[data-working]");
  const spinner = strip?.querySelector("svg[data-slot=spinner]");
  expect(spinner?.getAttribute("aria-hidden")).toBe("true");
  expect(spinner?.querySelectorAll("rect")).toHaveLength(2);
  expect(spinner?.querySelectorAll("circle")).toHaveLength(3);
  expect(spinner?.getBoundingClientRect().width).toBe(14);
  expect(strip?.querySelector("[role=status]")).toBeNull();
  await expect.poll(() => strip?.textContent ?? "", { timeout: 3_000 }).toMatch(/^Working1m 1\ds$/);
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

  // the turn ends: the strip goes; the ring stays
  await act(async () => fake.tell({ kind: "all", entries: [entry("idle", since)] }));
  await expect.poll(() => host.querySelector("[data-working]")).toBeNull();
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

  // one line: Working, its time, then the sub-agents and jobs; on a phone it never wraps
  const line = host.querySelector("[data-work-line]");
  if (!(line instanceof HTMLElement)) throw new Error("no working line");
  const said = () =>
    [...line.querySelectorAll("[data-working], summary")].map((one) => one.textContent).join("");
  await expect.poll(said, { timeout: 3_000 }).toMatch(/^Working1m 1\ds1 sub-agent running/);
  const list = line.querySelector("[data-subagents]");
  const summary = list?.querySelector("summary");
  if (!(list instanceof HTMLDetailsElement) || !summary) throw new Error("no sub-agents facet");
  expect(line.querySelector("[data-working] + [data-subagents]")).toBe(list);
  expect(line.offsetHeight).toBeLessThanOrEqual(26);

  // its rows open over the chat: the line keeps its height and the box does not move
  const box = host.querySelector("[data-composer-column]");
  if (!box) throw new Error("no column");
  const [tall, top] = [line.offsetHeight, box.getBoundingClientRect().top];
  await act(async () => summary.click());
  expect(list.open).toBe(true);
  expect(line.offsetHeight).toBe(tall);
  expect(box.getBoundingClientRect().top).toBe(top);
  const rows = list.querySelector("ul")?.parentElement;
  if (!rows) throw new Error("no rows");
  expect(getComputedStyle(rows).position).toBe("absolute");

  // Escape shuts them; so does a press outside
  await act(async () =>
    summary.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(list.open).toBe(false);
  await act(async () => summary.click());
  expect(list.open).toBe(true);
  await act(async () =>
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  expect(list.open).toBe(false);

  // the turn ends: its facets go, the sub-agents stay in the line
  await act(async () => fake.tell({ kind: "all", entries: [entry("idle", since)] }));
  await expect.poll(() => host.querySelector("[data-working]")).toBeNull();
  expect(said()).toBe("1 sub-agent running");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a linked mission shows Working without a turn timestamp and stops on its own host", async () => {
  const screen = await openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    farLeads: { design: "running" },
    timelines: { "far-design": [] },
  });
  try {
    const box = () => screen.element.querySelector("[data-composer]");
    await expect.poll(() => box()?.querySelector("[data-working]")?.textContent).toBe("Working");
    expect(box()?.querySelector("[data-working] [data-slot=spinner]")).toBeTruthy();
    expect(box()?.querySelector('[name="queue"]')).toBeTruthy();

    box()?.querySelector<HTMLButtonElement>('[aria-label="Stop"]')?.click();
    await expect.poll(() => screen.stopped).toEqual(["far-design"]);
    expect(screen.routed).toContain("cancelAgent srv-far");
    expect(screen.routed).not.toContain("cancelAgent home");

    const lead = screen.server.resolve(farLeads.of({ id: "far-design" })).get();
    if (!lead) throw new Error("Missing linked lead");
    screen.server.controller(farLeads).set({ ...lead, stale: true });
    await expect.poll(() => box()?.querySelector("[data-working]")).toBeNull();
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
    expect(text()).toContain("claudeCurrentNo limits reported");
    expect(screen.routed).toContain("listProviderUsage srv-far");
    expect(screen.routed).not.toContain("listProviderUsage home");
  } finally {
    await screen.close();
  }
});

test("the dot press keeps its size and label, and stays open with reduced motion", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <>
          <Spinner />
          <Spinner className="size-3" aria-label="Sending" />
          <Spinner aria-hidden />
        </>,
      ),
    );

    const icons = host.querySelectorAll("svg");
    const press = icons.item(0);
    const small = icons.item(1);
    const quiet = icons.item(2);

    expect(press.getBoundingClientRect().width).toBe(16);
    expect(small.getBoundingClientRect().width).toBe(12);

    expect(press.getAttribute("role")).toBe("status");
    expect(press.getAttribute("aria-label")).toBe("Loading");
    expect(small.getAttribute("aria-label")).toBe("Sending");
    expect(quiet.hasAttribute("role")).toBe(false);
    expect(quiet.hasAttribute("aria-label")).toBe(false);

    const animations = press.getAnimations({ subtree: true });
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    expect(animations).toHaveLength(still ? 0 : 4);

    const bars = press.querySelectorAll("rect");
    const top = bars.item(0);
    const bottom = bars.item(1);
    const gap = () => bottom.getBoundingClientRect().top - top.getBoundingClientRect().bottom;

    for (const motion of animations) {
      motion.pause();
      motion.currentTime = 0;
    }
    expect(gap()).toBeGreaterThan(4);

    for (const motion of animations) {
      motion.currentTime = 504;
    }
    expect(gap()).toBeCloseTo(still ? 16 / 3 : 0, 1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
