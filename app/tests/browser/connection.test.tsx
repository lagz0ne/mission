import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, operation } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";
import { daemonReach } from "@/paseo/contract";
import { builds } from "@/shell/build";
import { connection, workerProbe } from "@/shell/connection";
import { ConnectionBar } from "@/shell/connection-bar";

import "@/style.css";

import { leg, mission, openMission } from "./mission-screen";

// The connection bar (the human: "We'll need page for offline and reconnecting for pwa"; and for a wait, "expose the
// underneath logic ... so user knows what to expect"): it says what is wrong, what Mission does about it, and how old
// the data on screen is. Hidden while all is well. Since 12-16 a small toast ("the reconnecting panel block is quite
// funny ... shoudn't be a select ... should be a very refined toast"): one line, no select, over the page (it moves
// nothing); the long words are its tip; "Back online" fades by itself.

const asked = data({ label: "test.bar.asked", initial: 0 });

const probes = capsule({
  label: "test.bar",
  exports: {
    ask: operation({
      label: "test.bar.ask",
      depends: { asked: asked.controller },
      run: async ({ asked }) => {
        asked.update((n) => n + 1);
        return "ok" as const;
      },
    }),
  },
});

/** A time as the bar writes it, with its seconds or not. */
const clockOf = (at: number, seconds = false) =>
  new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  });

const start = new Date(2026, 11, 14, 10, 42).getTime();

test("the bar: offline, Back, Paseo out of reach, reconnecting with Retry now; nothing while all is well", async () => {
  const clock = makeTestClock({ now: start });
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      bridge.live({ serve: true }),
      builds.live({ serve: true }),
      memory.server({ services: [board.live, bridge.live, builds.live] }),
    ],
  }).ready;
  const tab = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      bridge.live({ read: memory.client }),
      builds.live({ read: memory.client }),
      probes(),
      connection({ probe: probes.ask }),
    ],
  }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <ConnectionBar />
      </ScopeProvider>,
    ),
  );
  const bar = () => host.querySelector("[data-connection]");
  /** What the toast says: its one line, then its long words (they open under it). */
  const says = () =>
    bar()
      ? `${bar()?.querySelector("[data-connection-title]")?.textContent} | ${bar()?.querySelector("[data-connection-text]")?.textContent}`
      : undefined;
  /** Its line, a button that opens the long words; and whether they show. */
  const line = () => bar()?.querySelector<HTMLButtonElement>("button[aria-expanded]");
  const opened = () => [
    line()?.getAttribute("aria-expanded"),
    bar()?.querySelector("[data-connection-text]")?.checkVisibility() ?? false,
  ];
  /** What a screen reader hears now, and the toast's animation (Back fades). */
  const heard = () => host.querySelector("[role='status']")?.textContent;
  const motion = () => getComputedStyle(bar() ?? document.body).animationName;
  /** A toast, not a block: one line over the page, no select (details) to open, nothing that moves the page. */
  const toast = () => {
    const wrap = host.querySelector("[data-connection-wrap]");
    return [
      wrap ? getComputedStyle(wrap).position : "none",
      bar()?.querySelector("details, summary, select") ?? null,
      bar()?.getBoundingClientRect().height,
    ];
  };
  const pass = async (ms: number) => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 30));
      clock.advance(ms);
      await new Promise((done) => setTimeout(done, 30));
    });
  };

  expect(bar()).toBeNull();
  expect(host.querySelector("[role='status']")?.textContent).toBe("");

  // offline, the socket still up: what is wrong and what Mission does; the data is not stale yet
  window.dispatchEvent(new Event("offline"));
  await pass(2_000);
  await expect.poll(says).toBe("Offline | Offline. Mission reconnects when the network is back.");
  expect(toast()).toEqual(["absolute", null, 32]);
  // the long words are shut; a tap on the line opens them (a phone or a key reaches them), another shuts them
  expect(opened()).toEqual(["false", false]);
  await act(async () => line()?.click());
  expect(opened()).toEqual(["true", true]);
  await act(async () => line()?.click());
  expect(opened()).toEqual(["false", false]);
  // Escape shuts them too
  await act(async () => line()?.click());
  await act(
    async () =>
      void line()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(opened()).toEqual(["false", false]);
  // left open, they are shut again once all is well (seen at the next toast)
  await act(async () => line()?.click());
  // a screen reader hears the title, from a status region that is there all the time
  expect(host.querySelector("[role='status']")?.textContent).toBe("Offline");
  expect(bar()?.getAttribute("role")).toBeNull();
  expect(bar()?.getAttribute("data-connection")).toBe("offline");

  // back on line: Back, briefly
  window.dispatchEvent(new Event("online"));
  await pass(0);
  await expect.poll(says).toBe("Back online | Back. The data is live again.");
  expect(toast()).toEqual(["absolute", null, 32]);
  // it fades out by itself before it goes
  expect(motion()).toBe("exit");
  expect(heard()).toBe("Back online");
  await pass(2_000);
  await expect.poll(bar).toBeNull();

  // Paseo out of reach: Mission itself is up
  await act(async () => server.controller(daemonReach).set("out"));
  await pass(0);
  await pass(2_000);
  await expect
    .poll(says)
    .toBe("Paseo out of reach | Mission is up, but Paseo is out of reach; it keeps trying.");
  expect(opened()).toEqual(["false", false]);
  await act(async () => server.controller(daemonReach).set("on"));
  await pass(2_000);
  await pass(2_000);
  await expect.poll(bar).toBeNull();

  // the server gone: reconnecting since when, what the probe found, how often it tries, the next check, and Retry now
  await server.close();
  const closed = clock.currentTimeMillis();
  const lost = clockOf(closed);
  await pass(0);
  await pass(2_000);
  const said = (next: number) =>
    `Reconnecting… | Reconnecting to Mission since ${lost}. The app loads, but the live link fails: Mission's server has trouble. It tries again at least every 5 s. Next server check at ${clockOf(next, true)}. The data on screen is as of ${lost}.`;
  await expect.poll(says).toBe(said(closed + 2_000 + 30_000));
  expect(toast()).toEqual(["absolute", null, 32]);
  expect(heard()).toBe("Reconnecting");
  expect(tab.controller(asked).get()).toBe(1);

  // Retry now just after a check: the next one comes 15 s after it, and the bar says when
  const retry = [...(bar()?.querySelectorAll("button") ?? [])].find(
    (one) => one.textContent === "Retry now",
  );
  // aria-disabled while it asks, never disabled: the focus stays on it
  // (connection.retry answers at once, so it is never seen pending: aria-disabled reads "false" before and after)
  const marked = () => [retry?.hasAttribute("disabled"), retry?.getAttribute("aria-disabled")];
  expect(marked()).toEqual([false, "false"]);
  await act(async () => retry?.click());
  expect(marked()).toEqual([false, "false"]);
  await expect.poll(says).toBe(said(closed + 2_000 + 15_000));
  expect(tab.controller(asked).get()).toBe(1);

  await act(async () => root.unmount());
  host.remove();
  await tab.close();
});

test("with no service worker in charge, the worker's probe can tell nothing", async () => {
  const kit = workerProbe();
  const tab = await createScope({ capsules: [exits({ store: localStorage }), kit] }).ready;
  expect(navigator.serviceWorker?.controller ?? null).toBeNull();
  expect(await tab.run(kit.ask)).toBe("none");
  await tab.close();
});

/** A tab with the connection's capsule, on a server it can lose. */
const scopes = async (clock: ReturnType<typeof makeTestClock>) => {
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      bridge.live({ serve: true }),
      builds.live({ serve: true }),
      memory.server({ services: [board.live, bridge.live, builds.live] }),
    ],
  }).ready;
  const tab = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      bridge.live({ read: memory.client }),
      builds.live({ read: memory.client }),
      probes(),
      connection({ probe: probes.ask }),
    ],
  }).ready;
  return { server, tab };
};

/** Whether two boxes share any area. */
const overlap = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test("the toast lies top centre, under the update line and the screen's bar: at 1280 px it covers no part of the composer", async () => {
  await page.viewport(1280, 800);
  const screen = await openMission("/m/mission/m1", {
    missions: [mission("m1", [leg("build", "now")])],
    leads: { m1: "running" },
    fill: true,
  });
  await expect
    .poll(() => screen.element.querySelector("[data-composer]"), { timeout: 10_000 })
    .not.toBeNull();

  // the frame's order (frame.tsx): the update line, then the toast's row, over the screen
  const clock = makeTestClock({ now: start });
  const { server, tab } = await scopes(clock);
  const host = document.createElement("div");
  screen.element.prepend(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <div data-update className="h-10 border-b" />
        <ConnectionBar />
      </ScopeProvider>,
    ),
  );
  window.dispatchEvent(new Event("offline"));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30));
    clock.advance(2_000);
    await new Promise((done) => setTimeout(done, 30));
  });
  await expect.poll(() => host.querySelector("[data-connection]")).not.toBeNull();

  const box = (selector: string) =>
    (screen.element.querySelector(selector) ?? document.body).getBoundingClientRect();
  const toast = box("[data-connection]");
  expect(overlap(toast, box("[data-composer]"))).toBe(false);
  expect(toast.top).toBeGreaterThanOrEqual(box("[data-update]").bottom);
  expect(Math.abs((toast.left + toast.right) / 2 - 640)).toBeLessThan(2);

  window.dispatchEvent(new Event("online"));
  await act(async () => root.unmount());
  await tab.close();
  await server.close();
  await screen.close();
});
