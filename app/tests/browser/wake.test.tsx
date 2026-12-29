import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, operation, tag } from "@tinkered/core";
import { makeTestClock, memory } from "@tinkered/core/testing";
import { act } from "react";
import { expect, test, vi } from "vite-plus/test";

import { link, pong, pongRounds, wake } from "@/shell/wake";

// The wake check (the human, 12-15: "The reconnection of app is pretty slow, and we need it to be very fast"): a socket
// that died unseen is dropped within 2 s of the tab showing again, of the network coming back, or of a beat while the
// tab shows; one that answers stays.

const lag = data({ label: "test.wake.lag", initial: 0 });
const pings = tag<{ total: number }>({ label: "test.wake.pings" });
const calls = capsule({ label: "test.wake.calls", config: { pings: pings.required } });
const drops = data({ label: "test.wake.drops", initial: 0 });

/** The server's ping: the real answer, late while muted (a socket that carries nothing). */
const answer = operation({
  label: "test.wake.answer",
  input: link.api["link.ping"].input,
  depends: { lag, pong, pings },
  run: async ({ lag, pong, pings }, { clock, signal }) => {
    pings.total += 1;
    if (lag) await clock.sleep(lag, signal);
    return pong.run({ input: {} });
  },
});

/** The socket's drop, counted. */
const socket = capsule({
  label: "test.wake",
  exports: {
    drop: operation({
      label: "test.wake.drop",
      depends: { drops: drops.controller },
      run: ({ drops }) => {
        drops.update((n) => n + 1);
      },
    }),
  },
});

const open = async () => {
  const clock = makeTestClock({ now: 0 });
  const seen = { total: 0 };
  const server = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      calls({ pings: seen }),
      link.api({ implement: { "link.ping": answer } }),
      memory.server({ services: [link.api] }),
    ],
  }).ready;
  const wire: { current?: EventTarget; generation: number } = {
    current: new EventTarget(),
    generation: 1,
  };
  const network = new EventTarget();
  Object.defineProperty(navigator, "connection", { configurable: true, value: network });
  const tab = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      link.api({ remote: memory.client }),
      socket(),
      wake({ drop: socket.drop, socket: wire }),
    ],
  }).ready;
  const dropped = () => tab.controller(drops).get();
  const pass = async (ms: number) => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 30));
      clock.advance(ms);
      await new Promise((done) => setTimeout(done, 30));
    });
  };

  const close = async () => {
    // Let the simulated server finish even a reply the tab no longer waits for.
    server.controller(lag).set(0);
    clock.advance(60_000);
    Reflect.deleteProperty(navigator, "connection");
    await tab.close();
    await server.close();
  };
  return {
    server,
    close,
    dropped,
    pass,
    wire,
    network,
    seen,
    rounds: () => tab.controller(pongRounds).get(),
  };
};

test("a dead socket is dropped within 2 s of a show, of the network, of a beat; a live one stays", async () => {
  const { server, close, dropped, pass } = await open();

  try {
    // the network comes back, the socket answers: it stays
    window.dispatchEvent(new Event("online"));
    await pass(2_000);
    expect(dropped()).toBe(0);

    // the tab shows again on a socket that carries nothing: dropped once the 2 s are up, not before
    await act(async () => server.controller(lag).set(2_001));
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(1_900);
    expect(dropped()).toBe(0);
    await pass(100);
    await expect.poll(dropped).toBe(1);

    // while the tab shows, the beat finds it too
    await pass(1); // finish the late in-memory RPC after its deadline
    await pass(17_999);
    await pass(2_000);
    await expect.poll(dropped).toBe(2);
  } finally {
    await close();
  }
});

test("reconnect announces the first pong per socket, never a timeout or a noisy estimate", async () => {
  const { server, close, pass, wire, network, rounds } = await open();
  try {
    window.dispatchEvent(new Event("online"));
    await pass(1);
    expect(rounds()).toBe(1);

    network.dispatchEvent(new Event("change"));
    await pass(1);
    expect(rounds()).toBe(1);

    wire.current = new EventTarget();
    wire.generation += 1;
    window.dispatchEvent(new Event("online"));
    await pass(1);
    expect(rounds()).toBe(2);

    wire.current = new EventTarget();
    wire.generation += 1;
    server.controller(lag).set(5_000);
    window.dispatchEvent(new Event("online"));
    await pass(2_000);
    expect(rounds()).toBe(2);
  } finally {
    await close();
  }
});

test("reconnect never credits a stale pong to a second replacement dial", async () => {
  const { server, close, pass, wire, rounds } = await open();
  try {
    delete wire.current;
    server.controller(lag).set(500);
    window.dispatchEvent(new Event("online"));
    await pass(100);

    wire.current = new EventTarget();
    wire.generation += 1;
    wire.current = new EventTarget();
    wire.generation += 1;
    await pass(400);
    expect(rounds()).toBe(0);
  } finally {
    await close();
  }
});

test("reconnect: noisy network estimates and an overlapping beat keep a slow, answering socket", async () => {
  const { server, close, dropped, pass, network, seen } = await open();
  try {
    server.controller(lag).set(2_600);
    // Chrome changes its estimates every few seconds. The fourth interval spans the 20 s heartbeat.
    for (let i = 0; i < 5; i++) {
      network.dispatchEvent(new Event("change"));
      await pass(2_000);
      expect(dropped()).toBe(0);
      await pass(600);
      await pass(3_050);
    }
    expect(seen.total).toBeGreaterThanOrEqual(5);
    expect(dropped()).toBe(0);

    // Repeated hints cannot postpone the deadline for a dead socket.
    server.controller(lag).set(60_000);
    for (let i = 0; i < 4; i++) {
      network.dispatchEvent(new Event("change"));
      await pass(1_000);
    }
    expect(dropped()).toBe(1);
  } finally {
    await close();
  }
});

test("reconnect: frames in flight buy time for the reply without masking a failed uplink", async () => {
  const { server, close, dropped, pass, wire } = await open();
  try {
    server.controller(lag).set(2_600);
    window.dispatchEvent(new Event("online"));
    await pass(1_000);
    wire.current?.dispatchEvent(new Event("message"));
    await pass(1_000);
    await pass(600);
    expect(dropped()).toBe(0);

    server.controller(lag).set(60_000);
    window.dispatchEvent(new Event("online"));
    for (let i = 0; i < 12; i++) {
      await pass(1_000);
      wire.current?.dispatchEvent(new Event("message"));
    }
    expect(dropped()).toBe(1);
  } finally {
    await close();
  }
});

test("reconnect: a stale probe cannot drop a replacement or carry over from a hidden tab", async () => {
  const { server, close, dropped, pass, wire, seen } = await open();
  try {
    server.controller(lag).set(2_001);
    window.dispatchEvent(new Event("online"));
    await pass(1_000);
    wire.current = new EventTarget();
    wire.generation += 1;
    await pass(1_000);
    expect(dropped()).toBe(0);

    await pass(1);
    server.controller(lag).set(60_000);
    window.dispatchEvent(new Event("online"));
    await pass(1_000);
    expect(seen.total).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(4_000);
    expect(dropped()).toBe(0);

    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(2_000);
    expect(dropped()).toBe(1);
  } finally {
    Reflect.deleteProperty(document, "visibilityState");
    await close();
  }
});

test("reconnect: a network change during a quiet wake gives the outstanding ping time to answer", async () => {
  const { server, close, dropped, pass, network, seen } = await open();
  try {
    server.controller(lag).set(2_600);
    window.dispatchEvent(new Event("online"));
    await pass(300);
    network.dispatchEvent(new Event("change"));
    await pass(1_700);
    expect(dropped()).toBe(0);

    await pass(600);
    await pass(1_400);
    expect(seen.total).toBe(1);
    expect(dropped()).toBe(0);
  } finally {
    await close();
  }
});

test("a socket dialed while hidden is dropped at once when the tab shows, not after 2 s; one dialed while shown is left alone (the tab's record, 12-19)", async () => {
  const { close, dropped, pass, wire } = await open();
  // a dial that never answers: a socket that stays CONNECTING (a real dial fails fast where there is no network)
  const frozen: WebSocket = Object.create(WebSocket.prototype, {
    readyState: { value: WebSocket.CONNECTING },
    addEventListener: { value: () => undefined },
    removeEventListener: { value: () => undefined },
  });
  try {
    expect(frozen.readyState).toBe(WebSocket.CONNECTING);
    wire.current = frozen;

    // a dial made while the page shows (a load, a beat): left to finish, its calls kept
    window.dispatchEvent(new Event("pageshow"));
    await pass(0);
    expect(dropped()).toBe(0);
    await pass(2_000);

    // a dial made while the page was hidden: dropped as soon as the tab shows
    Object.assign(wire, { dialedHidden: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(0);
    await expect.poll(dropped).toBe(1);

    // a live socket that answers is left alone
    wire.current = new EventTarget();
    wire.generation += 1;
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(2_000);
    expect(dropped()).toBe(1);
  } finally {
    await close();
  }
});


test("reconnect: messages keep a slow line alive while they come and the reply lands at 9 s", async () => {
  const { server, close, dropped, pass, wire, rounds } = await open();
  try {
    server.controller(lag).set(9_000);
    window.dispatchEvent(new Event("online"));
    for (let i = 0; i < 6; i += 1) {
      await pass(1_500);
      wire.current?.dispatchEvent(new Event("message"));
    }
    await expect.poll(rounds).toBe(1);
    expect(dropped()).toBe(0);
  } finally {
    await close();
  }
});

test("reconnect: messages with no reply are dropped at 12 s, once", async () => {
  const { server, close, dropped, pass, wire } = await open();
  try {
    server.controller(lag).set(60_000);
    window.dispatchEvent(new Event("online"));

    for (let i = 0; i < 7; i += 1) {
      await pass(1_500);
      wire.current?.dispatchEvent(new Event("message"));
    }
    expect(dropped()).toBe(0);

    await pass(1_500);
    wire.current?.dispatchEvent(new Event("message"));
    await expect.poll(dropped).toBe(1);

    await pass(1_000);
    expect(dropped()).toBe(1);
  } finally {
    await close();
  }
});

test("reconnect: no message and no pong drops at 2 s", async () => {
  const { server, close, dropped, pass } = await open();
  try {
    server.controller(lag).set(60_000);
    window.dispatchEvent(new Event("online"));

    await pass(1_999);
    expect(dropped()).toBe(0);

    await pass(1);
    await expect.poll(dropped).toBe(1);
  } finally {
    await close();
  }
});

test("reconnect: one message at 0.5 s then silence drops at 4.5 s", async () => {
  const { server, close, dropped, pass, wire } = await open();
  try {
    server.controller(lag).set(60_000);
    window.dispatchEvent(new Event("online"));

    await pass(500);
    wire.current?.dispatchEvent(new Event("message"));

    await pass(3_999);
    expect(dropped()).toBe(0);

    await pass(1);
    await expect.poll(dropped).toBe(1);
  } finally {
    await close();
  }
});

test("reconnect: a page hidden in the wait is not dropped", async () => {
  const { server, close, dropped, pass } = await open();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  try {
    server.controller(lag).set(60_000);
    window.dispatchEvent(new Event("online"));

    await pass(500);
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));

    await pass(4_000);
    expect(dropped()).toBe(0);
  } finally {
    visibility.mockRestore();
    await close();
  }
});
