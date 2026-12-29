import { type Dial, offlineSocket, pageBuild } from "@repo/app/cmds/offline-socket";
import { ws } from "@tinkered/bun/client";
import { exits } from "@tinkered/cli/test";
import { capsule, createScope, isEventFor } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { ScopeProvider, useData } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import { builds } from "@/shell/build";

// Observe the calls that reach the real transport's operations, before they can dial the network.
async function tab(sent: string[], events = new EventTarget(), clock = makeTestClock({ now: 0 })) {
  const record = capsule({
    label: "test.socket.record",
    govern: { call: ws.client.call, watch: ws.client.watch },
    hooks: {
      run(event) {
        sent.push(event.input.address);
        if (isEventFor(event, ws.client.call)) return Promise.resolve({ ok: true, value: null });
        return Promise.resolve();
      },
    },
  });
  return createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link: { events } }),
      record,
      ws.client({ url: "ws://localhost/rpc" }),
    ],
  }).ready;
}

const input = { address: "send", value: null, meta: {} };
const watch = (address: string) => ({ ...input, address, push: () => {} });

async function socketDialer(events: EventTarget) {
  const link: { events: EventTarget; dial?: Dial } = { events };
  const app = await createScope({
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link }),
      ws.client({ url: "ws://localhost/rpc" }),
    ],
  }).ready;
  const dial = link.dial;
  if (!dial) throw new Error("no socket dial");
  return { app, dial };
}

function firstDialProbe() {
  return capsule({
    label: "test.socket.probe",
    hooks: {
      async start({ run, next }) {
        await run(ws.client.call, { input }, { role: "worker", explain: "first dial" }).catch(
          () => undefined,
        );
        return next();
      },
    },
  });
}

test("offline reload suspends watches, fails calls unsent and resumes only live watches", async () => {
  const sent: string[] = [];
  const app = await tab(sent);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    const read = app.run(ws.client.watch, { input: watch("read") });
    const stop = new AbortController();
    const stale = app.run(ws.client.watch, { input: watch("stale"), signal: stop.signal });

    const reply = await app.run(ws.client.call, { input });
    expect(sent).toEqual([]);
    expect(reply).toEqual({ ok: false, kind: "link", payload: { sent: false } });

    stop.abort();
    await stale.catch(() => undefined);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await read;
    expect(sent).toEqual(["read"]);

    await app.run(ws.client.call, { input });
    expect(sent).toEqual(["read", "send"]);
  } finally {
    online.mockRestore();
    await app.close();
  }
});

test("a failed handshake shares a bounded health check across watches even when the browser says online", async () => {
  const sent: string[] = [];
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  // the browser's word before the tab starts: a runner with no route says offline, and the tab would look at once
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const app = await tab(sent, events, clock);
  const probe = vi
    .spyOn(window, "fetch")
    .mockRejectedValueOnce(new TypeError("no network"))
    .mockResolvedValue(Response.json({ ok: true }));

  try {
    events.dispatchEvent(new Event("failed"));
    const a = app.run(ws.client.watch, { input: watch("a") });
    const b = app.run(ws.client.watch, { input: watch("b") });
    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });

    clock.advance(500);
    await expect.poll(() => probe.mock.calls.length).toBe(1);
    expect(sent).toEqual([]);

    clock.advance(1000);
    await Promise.all([a, b]);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(sent).toEqual(["a", "b"]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("online resumes waiting watches immediately and cancels the handshake retry", async () => {
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const app = await tab(sent, events, clock);
  const probe = vi.spyOn(window, "fetch").mockResolvedValue(Response.json({ ok: true }));

  try {
    events.dispatchEvent(new Event("failed"));
    const a = app.run(ws.client.watch, { input: watch("a") });
    window.dispatchEvent(new Event("online"));
    await a;

    clock.advance(5000);
    await app.run(ws.client.call, { input });
    expect(probe).not.toHaveBeenCalled();
    expect(sent).toEqual(["a", "send"]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("the browser says offline but the same-origin loopback server answers: watches and calls go (b-loopback)", async () => {
  // Chromium with only a loopback interface (no default route) says navigator.onLine false, while the local Mission
  // server on 127.0.0.1 answers (reproduced 12-22: onLine=false, /api/health {"ok":true})
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const probe = vi.spyOn(window, "fetch").mockResolvedValue(Response.json({ ok: true }));
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const app = await tab(sent, events, clock);

  try {
    // the first look goes at once: no wait of 500 ms at each load of a loopback-only machine
    const read = app.run(ws.client.watch, { input: watch("read") });
    await expect.poll(() => probe.mock.calls.length).toBe(1);
    await read;
    expect(sent).toEqual(["read"]);
    await app.run(ws.client.call, { input });
    expect(sent).toEqual(["read", "send"]);

    // the socket fails later: the proof goes, and the calls wait for a new one
    events.dispatchEvent(new Event("failed"));
    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });
    expect(sent).toEqual(["read", "send"]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("the browser says offline and the server does not answer: nothing dials, calls fail unsent, the check backs off", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const probe = vi.spyOn(window, "fetch").mockRejectedValue(new TypeError("no network"));
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const app = await tab(sent, new EventTarget(), clock);

  try {
    const stop = new AbortController();
    const read = app.run(ws.client.watch, { input: watch("read"), signal: stop.signal });
    await expect.poll(() => probe.mock.calls.length).toBe(1);

    clock.advance(1000);
    await expect.poll(() => probe.mock.calls.length).toBe(2);

    clock.advance(2000);
    await expect.poll(() => probe.mock.calls.length).toBe(3);

    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });
    expect(sent).toEqual([]);
    stop.abort();
    await read.catch(() => undefined);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("proven, the browser says offline again: a server that still answers keeps the calls going; one that does not pauses them", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const probe = vi.spyOn(window, "fetch").mockResolvedValue(Response.json({ ok: true }));
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const app = await tab(sent, new EventTarget(), clock);

  try {
    await app.run(ws.client.watch, { input: watch("read") });
    window.dispatchEvent(new Event("offline"));
    await expect.poll(() => probe.mock.calls.length).toBe(2);
    await app.run(ws.client.call, { input });
    expect(sent).toEqual(["read", "send"]);

    probe.mockRejectedValue(new TypeError("no network"));
    window.dispatchEvent(new Event("offline"));
    await expect.poll(() => probe.mock.calls.length).toBe(4);
    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });
    expect(sent).toEqual(["read", "send"]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("offline with no proof: online or a shown page does not lift the pause; only a health answer does", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const probe = vi.spyOn(window, "fetch").mockRejectedValue(new TypeError("no network"));
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const app = await tab(sent, new EventTarget(), clock);

  try {
    const read = app.run(ws.client.watch, { input: watch("read") });
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });
    expect(sent).toEqual([]);

    probe.mockResolvedValue(Response.json({ ok: true }));
    clock.advance(5000);
    await read;
    expect(sent).toEqual(["read"]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

function ServedBuild() {
  return <output>{useData(builds.live.build) || "unknown"}</output>;
}

test("seeded startup does not wait for the live build and still tracks its updates", async () => {
  const release = Promise.withResolvers<void>();
  const delayed = capsule({
    label: "test.socket.build",
    govern: { watch: ws.client.watch },
    hooks: {
      async run(event) {
        await release.promise;
        event.input.push({ ok: true, value: "2026.12.19-1200" });
      },
    },
  });

  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const scope = createScope({
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link: { events: new EventTarget() } }),
      delayed,
      ws.client({ url: "ws://localhost/rpc" }),
      pageBuild,
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);

  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={scope}>
          <ServedBuild />
        </ScopeProvider>,
      ),
    );
    await expect.poll(() => host.textContent).toBe("unknown");

    await act(async () => release.resolve());
    await expect.poll(() => host.textContent).toBe("2026.12.19-1200");
  } finally {
    online.mockRestore();
    release.resolve();
    await act(async () => root.unmount());
    await (await scope.ready).close();
  }
});

test("offline startup delivers a link fault so unseeded subscriptions can finish starting", async () => {
  const got: unknown[] = [];
  const start = capsule({
    label: "test.socket.start",
    hooks: {
      async start({ run, next }) {
        await run(
          ws.client.watch,
          {
            input: { ...watch("unseeded"), push: (reply) => void got.push(reply) },
          },
          { role: "worker", explain: "Initial subscription" },
        );
        return next();
      },
    },
  });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    const app = await createScope({
      capsules: [
        exits({ store: localStorage }),
        offlineSocket({ link: { events: new EventTarget() } }),
        ws.client({ url: "ws://localhost/rpc" }),
        start,
      ],
    }).ready;
    expect(got).toEqual([{ ok: false, kind: "link", payload: { sent: false } }]);
    await app.close();
  } finally {
    online.mockRestore();
  }
});

test("a visible restored page resumes watches when a sleeping tab missed online", async () => {
  const sent: string[] = [];
  const app = await tab(sent);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

  try {
    const read = app.run(ws.client.watch, { input: watch("read") });
    await app.run(ws.client.call, { input });
    online.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));

    visibility.mockReturnValue("visible");
    window.dispatchEvent(new PageTransitionEvent("pageshow"));
    await app.run(ws.client.call, { input });
    expect(sent).toEqual([]);

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    await read;
    expect(sent).toEqual(["read"]);
  } finally {
    visibility.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("a new socket opening ends a failed handshake's pause at once and aborts the running health look", async () => {
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const app = await tab(sent, events, clock);
  const probe = vi.spyOn(window, "fetch").mockImplementation(
    (_url, init) =>
      new Promise<Response>((_done, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      }),
  );

  try {
    events.dispatchEvent(new Event("failed"));

    const _read = app.run(ws.client.watch, { input: watch("read") });
    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });

    // the health look is now in flight, held back
    clock.advance(500);
    await expect.poll(() => probe.mock.calls.length).toBe(1);

    events.dispatchEvent(new Event("open"));
    await expect.poll(() => sent).toEqual(["read"]);

    await app.run(ws.client.call, { input });
    expect(sent).toEqual(["read", "send"]);

    // the open aborted the probe; no further health look is made
    clock.advance(5000);
    await new Promise((done) => setTimeout(done, 20));
    expect(probe).toHaveBeenCalledTimes(1);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("a hidden dial closed while the page stays hidden is a failed handshake", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const wire: { current?: EventTarget; generation: number; dialedHidden?: boolean } = {
    generation: 0,
  };
  const handshakes = new EventTarget();
  const failed: string[] = [];
  handshakes.addEventListener("failed", () => void failed.push("failed"));
  const { app, dial } = await socketDialer(handshakes);

  try {
    const socket = dial(
      "ws://127.0.0.1:59999",
      wire,
      handshakes,
      true,
      (one) => new WebSocket(one),
    );
    await new Promise<void>((done) =>
      socket.addEventListener("close", () => done(), { once: true }),
    );

    expect(failed).toEqual(["failed"]);
  } finally {
    visibility.mockRestore();
    await app.close();
  }
});

test("a hidden dial closed on the show is not a failed handshake; the next shown dial reports its own failure", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const wire: { current?: EventTarget; generation: number; dialedHidden?: boolean } = {
    generation: 0,
  };
  const handshakes = new EventTarget();
  const failed: string[] = [];
  handshakes.addEventListener("failed", () => void failed.push("failed"));
  const { app, dial } = await socketDialer(handshakes);

  try {
    const hidden = dial(
      "ws://127.0.0.1:59999",
      wire,
      handshakes,
      true,
      (one) => new WebSocket(one),
    );
    // shown before the dial's close arrives: our own drop on the show
    visibility.mockReturnValue("visible");
    await new Promise<void>((done) =>
      hidden.addEventListener("close", () => done(), { once: true }),
    );

    expect(failed).toEqual([]);

    // a shown dial that closes before opening reports a failed handshake
    const shown = dial(
      "ws://127.0.0.1:59999",
      wire,
      handshakes,
      false,
      (one) => new WebSocket(one),
    );
    await new Promise<void>((done) =>
      shown.addEventListener("close", () => done(), { once: true }),
    );

    expect(failed).toEqual(["failed"]);
  } finally {
    visibility.mockRestore();
    await app.close();
  }
});

test("a hidden dial that never opens does not grow the health delay: an open ends the pause but does not reset the wait", async () => {
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  const sent: string[] = [];
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const app = await tab(sent, events, clock);
  const probe = vi
    .spyOn(window, "fetch")
    .mockRejectedValueOnce(new TypeError("no network"))
    .mockResolvedValue(Response.json({ ok: true }));

  try {
    events.dispatchEvent(new Event("failed"));

    const read = app.run(ws.client.watch, { input: watch("read") });
    clock.advance(500);
    await expect.poll(() => probe.mock.calls.length).toBe(1);

    expect(await app.run(ws.client.call, { input })).toMatchObject({
      kind: "link",
      payload: { sent: false },
    });

    events.dispatchEvent(new Event("open"));
    await new Promise((done) => setTimeout(done, 30));

    expect(sent).toEqual(["read"]);

    // an open alone does not reset the delay: the next failure waits twice the last wait
    events.dispatchEvent(new Event("failed"));
    clock.advance(1_999);
    await expect.poll(() => probe.mock.calls.length).toBe(1);

    clock.advance(1);
    await expect.poll(() => probe.mock.calls.length).toBe(2);

    await read;
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("the first dial goes out when ws.client starts after offlineSocket, as browser.tsx does", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const link: { events: EventTarget; dial?: Dial } = { events: new EventTarget() };
  let dials = 0;
  const app = await createScope({
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link }),
      ws.client({
        url: "ws://127.0.0.1:59999/rpc",
        socket: (url) => {
          const dial = link.dial;
          if (!dial) throw new Error("socket dial not ready");
          dials += 1;
          return dial(url, { generation: 0 }, link.events, false, (one) => new WebSocket(one));
        },
      }),
      firstDialProbe(),
    ],
  }).ready;

  try {
    expect(dials).toBe(1);
  } finally {
    online.mockRestore();
    await app.close();
  }
});

test("accept and close five times backs off 0.5, 1, 2, 4, 5 s; one message proves the socket and resets to 0.5 s", async () => {
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  const link: { events: EventTarget; dial?: Dial } = { events };
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);

  const app = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link }),
      ws.client({ url: "ws://localhost/rpc" }),
    ],
  }).ready;
  const times: number[] = [];
  const probe = vi.spyOn(window, "fetch").mockImplementation(async () => {
    times.push(clock.currentTimeMillis());
    return Response.json({ ok: true });
  });
  const dial = link.dial;
  if (!dial) throw new Error("no socket dial");
  const wire: { current?: EventTarget; generation: number; dialedHidden?: boolean } = {
    generation: 0,
  };
  const make = () => new EventTarget();
  const wait = async (ms: number, before: number, count: number) => {
    clock.advance(ms - 1);
    await new Promise((done) => setTimeout(done, 30));
    expect(times.length).toBe(before);

    clock.advance(1);
    await new Promise((done) => setTimeout(done, 30));
    await expect.poll(() => times.length).toBe(count);
  };
  try {
    for (const [at, ms] of [500, 1_000, 2_000, 4_000, 5_000].entries()) {
      const socket = dial("ws://x", wire, events, false, make);
      socket.dispatchEvent(new Event("open"));
      socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
      await wait(ms, at, at + 1);
    }

    const proved = dial("ws://x", wire, events, false, make);
    proved.dispatchEvent(new Event("open"));
    proved.dispatchEvent(new Event("message"));
    proved.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    const failed = dial("ws://x", wire, events, false, make);
    failed.dispatchEvent(new Event("open"));
    failed.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    await wait(500, 5, 6);
    expect(times).toEqual([500, 1_500, 3_500, 7_500, 12_500, 13_000]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});

test("a dead server is looked at after 0.5, 1, 2, 4 and 5 s", async () => {
  const events = new EventTarget();
  const clock = makeTestClock({ now: 0 });
  const link: { events: EventTarget } = { events };
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);

  const app = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link }),
      ws.client({ url: "ws://localhost/rpc" }),
    ],
  }).ready;
  const times: number[] = [];
  const probe = vi.spyOn(window, "fetch").mockImplementation(async () => {
    times.push(clock.currentTimeMillis());
    throw new TypeError("no network");
  });

  try {
    events.dispatchEvent(new Event("failed"));

    for (const [at, ms] of [500, 1_000, 2_000, 4_000, 5_000].entries()) {
      clock.advance(ms - 1);
      await new Promise((done) => setTimeout(done, 30));
      expect(times.length).toBe(at);

      clock.advance(1);
      await new Promise((done) => setTimeout(done, 30));
      await expect.poll(() => times.length).toBe(at + 1);
    }
    expect(times).toEqual([500, 1_500, 3_500, 7_500, 12_500]);
  } finally {
    probe.mockRestore();
    online.mockRestore();
    await app.close();
  }
});
