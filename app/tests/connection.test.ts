import { serverHealth } from "@repo/app/cmds/server-health";
import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, operation, transport } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { missions, type Mission } from "@/board/contract";
import { bridge } from "@/paseo/bridge";
import { daemonReach } from "@/paseo/contract";
import { builds } from "@/shell/build";
import {
  connection,
  linkLogKey,
  linkNoteEvent,
  linkRounds,
  socketEvent,
  type Probe,
} from "@/shell/connection";

import { wsClient, wsServer } from "./support/ws";

// The connection bar's state (src/shell/connection.ts; the human: "We'll need page for offline and reconnecting for
// pwa"). It follows the browser's online and offline events, the live data's link faults and Paseo's reach, waits out
// a blip, says "Back" after, and while the link stays down asks the worker how the page itself answers.

/** What the worker's probe answers in a test (or it throws), and how often it was asked. */
const answer = data<Probe>({ label: "test.connection.answer", initial: "ok" });
const fails = data({ label: "test.connection.fails", initial: false });
const holds = data({ label: "test.connection.holds", initial: false });

/** Lets a held probe answer. */
const held = { release: () => {} };
const asked = data({ label: "test.connection.asked", initial: 0 });

/**
 * What the server's health check answers in a test: it answers (ok), it fails (fail), or no answer comes (hang). It
 * fails unless a test says so: a tab with onLine false and no server is really offline.
 */
const healthy = data<"ok" | "fail" | "hang">({ label: "test.connection.healthy", initial: "fail" });
const checked = data({ label: "test.connection.checked", initial: 0 });

/** Lets a health check that hangs answer at last (as a real fetch's own timeout does), so the tab can close. */
const hung = { release: () => {} };

const probes = capsule({
  label: "test.connection",
  exports: {
    ask: operation({
      label: "test.connection.ask",
      depends: { answer, fails, holds, asked: asked.controller },
      run: async ({ answer, fails, holds, asked }) => {
        asked.update((n) => n + 1);
        if (holds) {
          await new Promise<void>((go) => {
            held.release = go;
          });
        }
        if (fails) throw new Error("the worker broke");
        return answer;
      },
    }),
    health: operation({
      label: "test.connection.health",
      depends: { healthy, checked: checked.controller },
      run: async ({ healthy, checked }) => {
        checked.update((n) => n + 1);
        if (healthy === "hang") {
          await new Promise<void>((go) => {
            hung.release = go;
          });
        }
        return healthy === "ok";
      },
    }),
  },
});

const start = 1_765_700_000_000;

/** A server with the live boards, and a tab joined to it with the connection capsule on a test clock. */
/** A server's guard that refuses every read: its keys' streams end on "refused", and never ask again. */
const refuseAll = operation({
  label: "test.connection.refuse",
  input: transport.hook.start,
  run: (_, { input }) => input.refuse({ no: true }),
});

/**
 * A server with the live boards, and a tab joined to it with the connection capsule on a test clock. `refused`:
 * Paseo's live board refuses the tab, so its reach never says the link again.
 */
async function joined(refused = false) {
  const clock = makeTestClock({ now: start });
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      bridge.live(refused ? { serve: true, onStart: [refuseAll] } : { serve: true }),
      builds.live({ serve: true }),
      memory.server({ services: [board.live, bridge.live, builds.live] }),
    ],
  }).ready;

  const tab = await createScope({
    clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      bridge.live({ read: memory.client }),
      builds.live({ read: memory.client }),
      probes(),
      connection({ probe: probes.ask, health: probes.health }),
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

test("offline for 2 s with the socket still up: the bar says offline, and nothing of stale data; back on line: Back, then nothing", async () => {
  const { tab, server, status, pass } = await joined();

  goOffline();
  await pass(2_000);
  expect(status()).toEqual({ kind: "offline", since: null });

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

test("a settled trouble names no wait: the tab looks again only at the next change", async () => {
  const { tab, server, status, pass } = await joined();

  // Paseo out, settled
  server.controller(daemonReach).set("out");
  await pass(0);
  await pass(2_000);
  expect(status()).toEqual({ kind: "paseo" });
  expect(tab.run(connection.look, { input: { link: false, paseo: true } })).toEqual({
    wait: null,
    probe: false,
  });

  // offline, settled
  goOffline();
  await pass(2_000);
  expect(status()).toEqual({ kind: "offline", since: null });
  expect(tab.run(connection.look, { input: { link: false, paseo: true } })).toEqual({
    wait: null,
    probe: false,
  });
  goOnline();

  // signed out, settled
  tab.controller(answer).set("out");
  await server.close();
  await pass(0);
  await pass(2_000);
  expect(status()).toEqual({ kind: "signed-out" });
  expect(tab.run(connection.look, { input: { link: true, paseo: true } })).toEqual({
    wait: null,
    probe: false,
  });

  tab.controller(answer).set("ok");
  await tab.close();
});

test("a check in flight: the bar names no past check time, and a tap during it is kept", async () => {
  const { tab, server, status, pass } = await joined();
  tab.controller(holds).set(true);
  await server.close();
  await pass(0);
  await pass(2_000);

  // the check runs now and has no answer yet: no time of a check that is past
  const first = start + 2_000;
  expect(tab.controller(asked).get()).toBe(1);
  expect(status()).toMatchObject({ kind: "reconnecting", next: -Infinity });

  // a tap while it runs: the next check is 15 s after this one began, not 30 s
  expect(tab.run(connection.retry)).toEqual({ at: first + 15_000 });
  tab.controller(holds).set(false);
  held.release();
  await pass(0);
  expect(status()).toEqual({
    kind: "reconnecting",
    since: start,
    server: "trouble",
    next: first + 15_000,
  });
  await pass(15_000);
  expect(tab.controller(asked).get()).toBe(2);

  await tab.close();
});

test("each trouble waits out its own blip: a link blip while Paseo is out does not flash Reconnecting", async () => {
  const { tab, server, status, pass } = await joined();

  server.controller(daemonReach).set("out");
  await pass(0);
  await pass(2_000);
  expect(status()).toEqual({ kind: "paseo" });

  await server.close();
  await pass(1_000);
  expect(status()).toEqual({ kind: "paseo" });
  await pass(1_000);
  expect(status()).toMatchObject({ kind: "reconnecting", since: start + 2_000 });

  await tab.close();
});

test("the link lost: reconnecting since then; the worker's probe says how the server answers, every 30 s, a tap at most every 15 s", async () => {
  const { tab, server, status, pass } = await joined();
  await server.close();
  await pass(0);
  expect(status()).toEqual({ kind: "well" });

  // a lasting fault: the probe runs at once; the page loads, so the server itself has trouble; the next check in 30 s
  await pass(2_000);
  const first = start + 2_000;
  expect(status()).toEqual({
    kind: "reconnecting",
    since: start,
    server: "trouble",
    next: first + 30_000,
  });
  expect(tab.controller(asked).get()).toBe(1);

  // Retry now 15 s on: the check runs at once (the socket is left alone); it finds nothing that answers
  tab.controller(answer).set("down");
  await pass(15_000);
  expect(tab.controller(asked).get()).toBe(1);
  expect(tab.run(connection.retry)).toEqual({ at: first + 15_000 });
  await pass(0);
  expect(tab.controller(asked).get()).toBe(2);
  expect(status()).toEqual({
    kind: "reconnecting",
    since: start,
    server: "down",
    next: first + 45_000,
  });

  // a second tap at once: the check waits for its 15 s, and the bar says when
  expect(tab.run(connection.retry)).toEqual({ at: first + 30_000 });
  await pass(0);
  expect(tab.controller(asked).get()).toBe(2);
  expect(status()).toEqual({
    kind: "reconnecting",
    since: start,
    server: "down",
    next: first + 30_000,
  });
  await pass(15_000);
  expect(tab.controller(asked).get()).toBe(3);

  // a probe that throws does not spin: the next one waits its 30 s
  tab.controller(fails).set(true);
  await pass(30_000);
  expect(tab.controller(asked).get()).toBe(4);
  await pass(0);
  await pass(10_000);
  expect(tab.controller(asked).get()).toBe(4);
  tab.controller(fails).set(false);

  // a probe the worker cannot make (no worker yet): nothing more is known
  tab.controller(answer).set("none");
  await pass(20_000);
  expect(status()).toMatchObject({ kind: "reconnecting", server: "unknown" });

  // the page goes to a sign-in now: the session is gone (the frame shows Signed out)
  tab.controller(answer).set("out");
  expect(tab.run(connection.retry)).toEqual({ at: first + 105_000 });
  await pass(15_000);
  expect(status()).toEqual({ kind: "signed-out" });

  // off line too: offline comes first, with the data as of the link's loss
  goOffline();
  await pass(2_000);
  expect(status()).toEqual({ kind: "offline", since: start });
  goOnline();

  await tab.close();
});

test("the link back: a link fault left on a part no one reads now does not keep the bar up, and the tab counts the link's return", async () => {
  const mission: Mission = {
    project: "mission",
    slug: "app",
    legs: [{ leg: "build", state: "now", text: "build", since: "2026-12-11T10:00:00Z" }],
    state: "now",
    last: "2026-12-11T12:00:00Z",
    focus: { leg: "build", text: "build", more: 0 },
  };
  const door = wsServer.server({ path: "/rpc", services: [board.live, bridge.live, builds.live] });
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      bridge.live({ serve: true }),
      builds.live({ serve: true }),
      door,
    ],
  }).ready;
  server.controller(missions).set(mission);
  const socket = server.resolve(door);
  // the socket's door: it closes (every socket with it) and opens again on the same port, as a network that comes back
  const open = (port: number) =>
    Bun.serve({
      port,
      idleTimeout: 0,
      websocket: socket.websocket,
      fetch: (request, bun) =>
        socket.upgrade(request, server, bun) ?? new Response(null, { status: 404 }),
    });
  const first = open(0);
  const port = first.port;
  if (port === undefined) throw new Error("no port");
  const tab = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      wsClient.client({ url: `ws://localhost:${port}/rpc` }),
      board.live({ read: wsClient.client }),
      bridge.live({ read: wsClient.client }),
      builds.live({ read: wsClient.client }),
      probes(),
      connection({ probe: probes.ask }),
    ],
  }).ready;
  const status = () => tab.resolve(connection.status).get();

  // a screen reads one mission (a keyed part)
  const read = tab.resolve(board.live.missions.of({ project: "mission", slug: "app" }));
  const leave = read.watch(() => undefined);
  await expect.poll(() => read.get()?.slug).toBe("app");
  expect(tab.resolve(linkRounds)).toBe(0);

  // the link goes; the bar says so once past its blip; the screen that read the mission goes while it is down
  await first.stop(true);
  await expect.poll(() => status().kind, { timeout: 10_000 }).toBe("reconnecting");
  leave();

  // the link comes back: no one reads that part, so its link fault stays; the bar clears all the same
  const again = open(port);
  await expect.poll(() => status().kind, { timeout: 15_000 }).not.toBe("reconnecting");
  expect(["back", "well"]).toContain(status().kind);
  expect(tab.resolve(linkRounds)).toBe(1);

  await tab.close();
  await again.stop(true);
  await server.close();
}, 30_000);

test("Paseo's reach no longer streams (its read refused): the link is read from the build too, so a lost link still shows", async () => {
  const { tab, server, status, pass } = await joined(true);
  await pass(0);
  await expect.poll(() => tab.resolve(bridge.live.faults).get().reach?.fault).toBe("refused");

  await server.close();
  await pass(0);
  await pass(2_000);
  expect(status()).toMatchObject({ kind: "reconnecting", since: start });

  await tab.close();
});

test("the tab keeps a record of its link: the drop, the bar's change, and off line (the human, 12-19: the banner shows a lot)", async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  Reflect.set(globalThis, "localStorage", store);
  try {
    const { tab, server, status, pass } = await joined();
    await server.close();
    await pass(2_000);
    expect(status().kind).toBe("reconnecting");
    goOffline();
    globalThis.dispatchEvent(new CustomEvent(linkNoteEvent, { detail: "dial shown" }));
    await pass(0);

    const rows: unknown = JSON.parse(kept.get(linkLogKey) ?? "[]");
    expect(Array.isArray(rows)).toBe(true);
    const said = (rows as [string, string][]).map(([at, what]) => {
      expect(Number.isNaN(Date.parse(at))).toBe(false);
      return what;
    });
    expect(said).toEqual([
      "link down",
      "bar reconnecting, server unknown",
      "offline",
      "dial shown",
    ]);

    await tab.close();
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
    goOnline();
  }
});

/** A page the test hides and shows: its visibilitychange, as a phone's browser sends it. */
function fakePage() {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Reflect.set(globalThis, "document", page);
  const set = (state: "visible" | "hidden") => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  return { hide: () => set("hidden"), show: () => set("visible") };
}

test("a hidden page says nothing of a lost link; shown again, the link gets its own 2 s before Reconnecting (the human, 12-19: the banner shows a lot)", async () => {
  const page = fakePage();
  try {
    const { tab, server, status, pass } = await joined();
    page.hide();
    await pass(0);
    await server.close();
    await pass(10_000);
    expect(status()).toEqual({ kind: "well" });

    page.show();
    await pass(1_500);
    expect(status()).toEqual({ kind: "well" });
    await pass(500);
    expect(status().kind).toBe("reconnecting");

    await tab.close();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});

test("Reconnecting, then the page hides: the bar goes quiet, with no Back; shown with the link still down: Reconnecting after 2 s", async () => {
  const page = fakePage();
  try {
    const { tab, server, status, pass } = await joined();
    await server.close();
    await pass(2_000);
    expect(status().kind).toBe("reconnecting");

    page.hide();
    await pass(0);
    expect(status()).toEqual({ kind: "well" });
    await pass(30_000);
    expect(status()).toEqual({ kind: "well" });

    page.show();
    await pass(0);
    expect(status()).toEqual({ kind: "well" });
    await pass(2_000);
    expect(status().kind).toBe("reconnecting");

    await tab.close();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});

test("the socket opened: a stream still waiting out its retry gets 4 s more, so Reconnecting shows no sooner than 6 s; a stream that never comes back still shows (the tab's record, 12-20 01:00)", async () => {
  const { tab, server, status, pass } = await joined();
  const socket = (open: boolean) =>
    globalThis.dispatchEvent(new CustomEvent(socketEvent, { detail: open }));
  await server.close();
  await pass(0);
  socket(true);
  await pass(5_500);
  expect(status()).toEqual({ kind: "well" });
  await pass(500);
  expect(status().kind).toBe("reconnecting");

  // a second open while it shows: the bar stays up until the streams are back
  socket(true);
  await pass(1_000);
  expect(status().kind).toBe("reconnecting");

  await tab.close();
});

test("a socket that opens and is shut again every few seconds gets one grace for the outage, not one for each open", async () => {
  const { tab, server, status, pass } = await joined();
  const socket = (open: boolean) =>
    globalThis.dispatchEvent(new CustomEvent(socketEvent, { detail: open }));
  await server.close();
  await pass(0);
  socket(true);
  await pass(3_000);
  socket(true);
  await pass(3_000);
  socket(true);
  await pass(1_000);
  expect(status().kind).toBe("reconnecting");

  await tab.close();
});

test("a socket that opens while the page is hidden keeps the grace for the return", async () => {
  const page = fakePage();
  const socket = (open: boolean) =>
    globalThis.dispatchEvent(new CustomEvent(socketEvent, { detail: open }));
  try {
    const { tab, server, status, pass } = await joined();
    page.hide();
    await pass(0);
    await server.close();
    await pass(1_000);
    socket(true);
    await pass(10_000);

    page.show();
    await pass(300);
    socket(true);
    await pass(5_500);
    expect(status()).toEqual({ kind: "well" });
    await pass(600);
    expect(status().kind).toBe("reconnecting");

    await tab.close();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});

test("an outage's grace ends with it: the next outage does not count from the old one's grace", async () => {
  const { tab, server, pass } = await joined();
  const socket = (open: boolean) =>
    globalThis.dispatchEvent(new CustomEvent(socketEvent, { detail: open }));
  await server.close();
  await pass(0);
  socket(true);
  await pass(1_000);
  // the link back, then down again: tell the look directly
  const back = { link: false, paseo: false };
  const down = { link: true, paseo: false };
  tab.run(connection.look, { input: back });
  tab.run(connection.look, { input: down });
  const after = tab.run(connection.look, { input: down });
  expect(after.wait).toBe(2_000);

  await tab.close();
});

// The browser's onLine is only a hint (mission/bugee b-offline-bar, with mission/app 12-22): Chromium says false on a
// box with only a loopback link, while the server on the same box answers. So off line starts a check of the server's
// health, and the bar says Offline only when it fails: no answer in 3 s, an error, or a bad answer.

test("loopback only: onLine false, but the server's health answers: the bar says nothing; a check 10 s on that fails says Offline", async () => {
  const { tab, server, status, pass } = await joined();
  tab.controller(healthy).set("ok");

  goOffline();
  await pass(0);
  expect(tab.controller(checked).get()).toBe(1);
  await pass(2_000);
  expect(status()).toEqual({ kind: "well" });
  await pass(5_000);
  expect(status()).toEqual({ kind: "well" });

  // the next check, 10 s after the first, finds no server: now it is offline
  tab.controller(healthy).set("fail");
  await pass(3_000);
  expect(tab.controller(checked).get()).toBe(2);
  await pass(0);
  expect(status()).toEqual({ kind: "offline", since: null });

  // the link drops and comes back (a server restart): the health is checked again at once, and the bar clears
  tab.controller(healthy).set("ok");
  tab.run(connection.look, { input: { link: true, paseo: false } });
  tab.run(connection.look, { input: { link: false, paseo: false } });
  goOffline();
  await pass(0);
  expect(tab.controller(checked).get()).toBe(3);
  await pass(0);
  expect(status()).toEqual({ kind: "back" });

  goOnline();
  await tab.close();
  await server.close();
});

test("really offline: the health check gets no answer, so the bar says Offline 3 s after the browser went off line", async () => {
  const { tab, server, status, pass } = await joined();
  tab.controller(healthy).set("hang");

  goOffline();
  await pass(2_000);
  expect(status()).toEqual({ kind: "well" });
  await pass(1_000);
  await pass(0);
  expect(status()).toEqual({ kind: "offline", since: null });
  expect(tab.controller(checked).get()).toBe(1);

  // back on line: no more checks
  goOnline();
  await pass(0);
  expect(status()).toEqual({ kind: "back" });
  await pass(30_000);
  expect(tab.controller(checked).get()).toBe(1);

  hung.release();
  await tab.close();
  await server.close();
});

test("a hidden page checks nothing while off line; shown, it checks at once", async () => {
  const page = fakePage();
  try {
    const { tab, server, status, pass } = await joined();
    page.hide();
    await pass(0);
    goOffline();
    await pass(30_000);
    expect(tab.controller(checked).get()).toBe(0);
    expect(status()).toEqual({ kind: "well" });

    page.show();
    await pass(0);
    expect(tab.controller(checked).get()).toBe(1);
    await pass(2_000);
    expect(status()).toEqual({ kind: "offline", since: null });

    goOnline();
    await tab.close();
    await server.close();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});

test("the page's health check asks the server itself (no cache), and only a good answer from it is health", async () => {
  const was = globalThis.fetch;
  const seen: unknown[] = [];
  const answers = [
    Response.json({ ok: true }),
    Response.json({ ok: false }),
    new Response("no", { status: 502 }),
  ];
  Reflect.set(globalThis, "fetch", async (url: unknown, init: unknown) => {
    seen.push([url, Reflect.get(Object(init), "cache"), Reflect.get(Object(init), "redirect")]);
    const next = answers.shift();
    if (!next) throw new TypeError("Failed to fetch");
    return next;
  });

  try {
    const scope = await createScope({
      capsules: [exits({ file: process.env.TINKER_EXITS }), serverHealth()],
    }).ready;

    const results = [];
    for (let i = 0; i < 4; i++) results.push(await scope.run(serverHealth.check));

    expect(results).toEqual([true, false, false, false]);
    expect(seen).toEqual(Array.from({ length: 4 }, () => ["/api/health", "no-store", "error"]));
    await scope.close();
  } finally {
    Reflect.set(globalThis, "fetch", was);
  }
});
