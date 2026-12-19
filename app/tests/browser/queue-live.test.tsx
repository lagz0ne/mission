import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { queue, queueKit, queueLive, warmQueue } from "@/paseo/queue";
import { queueEvents, queueSource } from "@/paseo/queue.server";

import { fakeLink, joined } from "./paseo-side";

const page = (title: string) =>
  JSON.stringify([
    {
      id: "hq-b",
      title,
      status: "open",
      priority: 1,
      from: "tools",
      created_at: new Date().toISOString(),
    },
  ]);

async function setup() {
  const slow = Promise.withResolvers<string>();
  let reads = 0;
  const signals: AbortSignal[] = [];
  let send: (event: "ready" | "changed") => void = () => {};

  const lost = Promise.withResolvers<void>();
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(
        queueSource,
        async () => async () => (++reads === 3 ? slow.promise : page("request " + reads)),
      ),
      preset(
        queueEvents,
        async () => async (signal: AbortSignal, notify: (event: "ready" | "changed") => void) => {
          signals.push(signal);
          send = notify;
          notify("ready");
          const end = new Promise<void>((done) =>
            signal.addEventListener("abort", () => done(), { once: true }),
          );
          await (signals.length === 1 ? Promise.race([end, lost.promise]) : end);
        },
      ),
    ],
  });

  await live.run(warmQueue);
  const stop = live.resolve(queueKit).watch(document.createElement("div"));

  return {
    signals,
    disconnect: () => lost.resolve(),
    connected: () => live.resolve(queueLive),
    title: () => live.resolve(queue).rows[0]?.title,
    reads: () => reads,
    burst: () => {
      for (let i = 0; i < 12; i++) send("changed");
    },
    finish: () => slow.resolve(page("old")),
    stop,
    close: async () => {
      stop?.();
      slow.resolve("[]");
      await live.close();
    },
  };
}

test("Queue catches up after subscribing, batches changes, and rereads after a change during a slow read", async () => {
  const view = await setup();
  try {
    await expect.poll(view.title).toBe("request 2");
    view.burst();
    await expect.poll(view.reads).toBe(3);

    view.burst();
    await new Promise((done) => setTimeout(done, 300));
    view.finish();

    await expect.poll(view.title).toBe("request 4");
    expect(view.reads()).toBe(4);
  } finally {
    await view.close();
  }
});

test("Queue releases a hidden watch, catches up on return and stops on unmount", async () => {
  const view = await setup();
  const hide = (value: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  try {
    await expect.poll(view.title).toBe("request 2");
    hide(true);
    await expect.poll(() => view.signals[0]?.aborted).toBe(true);

    hide(false);
    await expect.poll(view.reads).toBe(3);
    view.finish();

    view.stop?.();
    await expect.poll(() => view.signals[1]?.aborted).toBe(true);
    expect(view.signals).toHaveLength(2);
  } finally {
    Reflect.deleteProperty(document, "hidden");
    await view.close();
  }
});

test("Queue catches up after a lost watch without replaying a write", async () => {
  const view = await setup();
  try {
    await expect.poll(view.title).toBe("request 2");
    view.disconnect();
    await expect.poll(view.connected).toBe(false);

    await expect.poll(view.reads, { timeout: 5000 }).toBe(3);
    expect(view.connected()).toBe(false);
    await expect.poll(() => view.signals.length).toBe(2);
    expect(view.connected()).toBe(false);
    view.finish();
    await expect.poll(view.connected).toBe(true);
    await expect.poll(view.title).toBe("request 4");
  } finally {
    await view.close();
  }
});
