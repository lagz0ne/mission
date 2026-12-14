import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, operation } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";
import { daemonReach } from "@/paseo/contract";
import { connection, workerProbe } from "@/shell/connection";
import { ConnectionBar } from "@/shell/connection-bar";

import "@/style.css";

// The connection bar (the human: "We'll need page for offline and reconnecting for pwa"; and for a wait, "expose the
// underneath logic ... so user knows what to expect"): it says what is wrong, what Mission does about it, and how old
// the data on screen is. Hidden while all is well.

const resets = data({ label: "test.bar.resets", initial: 0 });

const probes = capsule({
  label: "test.bar",
  exports: {
    ask: operation({ label: "test.bar.ask", run: async () => "ok" as const }),
    reset: operation({
      label: "test.bar.reset",
      depends: { resets: resets.controller },
      run: ({ resets }) => {
        resets.update((n) => n + 1);
      },
    }),
  },
});

const start = new Date(2026, 11, 14, 10, 42).getTime();
const at = new Date(start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

test("the bar: offline, Back, Paseo out of reach, reconnecting with Retry now; nothing while all is well", async () => {
  const clock = makeTestClock({ now: start });
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      bridge.live({ serve: true }),
      memory.server({ services: [board.live, bridge.live] }),
    ],
  }).ready;
  const tab = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      bridge.live({ read: memory.client }),
      probes(),
      connection({ probe: probes.ask, reset: probes.reset }),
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
  const pass = async (ms: number) => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 30));
      clock.advance(ms);
      await new Promise((done) => setTimeout(done, 30));
    });
  };

  expect(bar()).toBeNull();

  // offline: what is wrong, what Mission does, how old the data is
  window.dispatchEvent(new Event("offline"));
  await pass(2_000);
  await expect
    .poll(() => bar()?.textContent)
    .toBe(`Offline. Mission reconnects when the network is back. The data on screen is as of ${at}.`);
  expect(bar()?.getAttribute("role")).toBe("status");
  expect(bar()?.getAttribute("data-connection")).toBe("offline");

  // back on line: Back, briefly
  window.dispatchEvent(new Event("online"));
  await pass(0);
  await expect.poll(() => bar()?.textContent).toBe("Back. The data is live again.");
  await pass(2_000);
  await expect.poll(bar).toBeNull();

  // Paseo out of reach: Mission itself is up
  await act(async () => server.controller(daemonReach).set("out"));
  await pass(0);
  await pass(2_000);
  await expect
    .poll(() => bar()?.textContent)
    .toBe("Mission is up, but Paseo is out of reach; it keeps trying.");
  await act(async () => server.controller(daemonReach).set("on"));
  await pass(2_000);
  await pass(2_000);
  await expect.poll(bar).toBeNull();

  // the server gone: reconnecting since when, what the probe found, how often it tries, and Retry now
  await server.close();
  const lost = new Date(clock.currentTimeMillis()).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  await pass(0);
  await pass(2_000);
  await expect
    .poll(() => bar()?.textContent)
    .toBe(
      `Reconnecting to Mission since ${lost}. The app loads, but the live link fails: Mission's server has trouble. It tries again at least every 5 s. The data on screen is as of ${lost}.Retry now`,
    );
  const retry = [...(bar()?.querySelectorAll("button") ?? [])].find(
    (one) => one.textContent === "Retry now",
  );
  await act(async () => retry?.click());
  await expect.poll(() => tab.controller(resets).get()).toBe(1);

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
