import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, operation } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { daemonReach } from "@/paseo/contract";
import { bridge } from "@/paseo/bridge";
import { connection, type Probe } from "@/shell/connection";

// The connection bar's state (src/shell/connection.ts; the human: "We'll need page for offline and reconnecting for
// pwa"). It follows the browser's online and offline events, the live data's link faults and Paseo's reach, waits out
// a blip, says "Back" after, and while the link stays down asks the worker how the page itself answers.

/** What the worker's probe answers in a test, and how often it was asked; the resets Retry now made. */
const answer = data<Probe>({ label: "test.connection.answer", initial: "ok" });
const asked = data({ label: "test.connection.asked", initial: 0 });
const resets = data({ label: "test.connection.resets", initial: 0 });

const probes = capsule({
  label: "test.connection",
  exports: {
    ask: operation({
      label: "test.connection.ask",
      depends: { answer, asked: asked.controller },
      run: async ({ answer, asked }) => {
        asked.update((n) => n + 1);
        return answer;
      },
    }),
    reset: operation({
      label: "test.connection.reset",
      depends: { resets: resets.controller },
      run: ({ resets }) => {
        resets.update((n) => n + 1);
      },
    }),
  },
});

const start = 1_765_700_000_000;

/** A server with the live boards, and a tab joined to it with the connection capsule on a test clock. */
async function joined() {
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
      exits({ file: process.env.TINKER_EXITS }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      bridge.live({ read: memory.client }),
      probes(),
      connection({ probe: probes.ask, reset: probes.reset }),
    ],
  }).ready;

  const status = () => tab.resolve(connection.status).get();
  /** Moves the tab's clock on, and lets the timers it fired run. */
  const pass = async (ms: number) => {
    await new Promise((done) => setTimeout(done, 20));
    clock.advance(ms);
    await new Promise((done) => setTimeout(done, 20));
  };
  return { clock, server, tab, status, pass };
}

const goOffline = () => globalThis.dispatchEvent(new Event("offline"));
const goOnline = () => globalThis.dispatchEvent(new Event("online"));

test("all well: nothing to say; a blip under 2 s says nothing, not even Back", async () => {
  const { tab, server, status, pass } = await joined();
  expect(status()).toEqual({ kind: "well" });

  goOffline();
  await pass(1_000);
  expect(status()).toEqual({ kind: "well" });
  goOnline();
  await pass(5_000);
  expect(status()).toEqual({ kind: "well" });

  await tab.close();
  await server.close();
});

test("offline for 2 s: the bar says offline, since when; back on line: Back, then nothing", async () => {
  const { tab, server, status, pass } = await joined();

  goOffline();
  await pass(2_000);
  expect(status()).toEqual({ kind: "offline", since: start });

  goOnline();
  await pass(0);
  expect(status()).toEqual({ kind: "back" });
  await pass(2_000);
  expect(status()).toEqual({ kind: "well" });

  await tab.close();
  await server.close();
});

test("Paseo out of reach for 2 s: Mission is up, Paseo is not; in reach again: Back", async () => {
  const { tab, server, status, pass } = await joined();

  server.controller(daemonReach).set("out");
  await pass(0);
  expect(status()).toEqual({ kind: "well" });
  await pass(2_000);
  expect(status()).toEqual({ kind: "paseo" });

  server.controller(daemonReach).set("on");
  await pass(0);
  expect(status()).toEqual({ kind: "back" });

  await tab.close();
  await server.close();
});

test("the link lost: reconnecting since then; the worker's probe says how the server answers, every 15 s at most", async () => {
  const { tab, server, status, pass } = await joined();
  await server.close();
  await pass(0);
  expect(status()).toEqual({ kind: "well" });

  // a lasting fault: the probe runs at once; the page loads, so the server itself has trouble
  await pass(2_000);
  expect(status()).toEqual({ kind: "reconnecting", since: start, server: "trouble" });
  expect(tab.controller(asked).get()).toBe(1);

  // no second probe before 15 s; then one, which finds nothing that answers
  tab.controller(answer).set("down");
  await pass(10_000);
  expect(tab.controller(asked).get()).toBe(1);
  await pass(5_000);
  expect(tab.controller(asked).get()).toBe(2);
  expect(status()).toEqual({ kind: "reconnecting", since: start, server: "down" });

  // Retry now: the socket starts over, and the worker asks again at once
  expect(await tab.run(connection.retry)).toBeUndefined();
  await pass(0);
  expect(tab.controller(resets).get()).toBe(1);
  expect(tab.controller(asked).get()).toBe(3);

  // a probe the worker cannot make (no worker yet): nothing more is known
  tab.controller(answer).set("none");
  await pass(15_000);
  expect(status()).toEqual({ kind: "reconnecting", since: start, server: "unknown" });

  // the page goes to a sign-in now: the session is gone (the frame shows Signed out)
  tab.controller(answer).set("out");
  await tab.run(connection.retry);
  await pass(0);
  expect(status()).toEqual({ kind: "signed-out" });

  // off line too: offline comes first
  goOffline();
  await pass(0);
  expect(status()).toEqual({ kind: "offline", since: start });
  goOnline();

  await tab.close();
});
