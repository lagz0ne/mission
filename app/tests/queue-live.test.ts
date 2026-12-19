import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queueEvents, queueSource } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

test("a Queue read started before a change cannot replace a newer preview", async () => {
  const slow = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  const stop = new AbortController();
  let reads = 0;

  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(
        queueEvents,
        async () => async (signal: AbortSignal, notify: (event: "ready" | "changed") => void) => {
          notify("ready");
          await next.promise;
          notify("changed");
          if (!signal.aborted) {
            await new Promise<void>((done) =>
              signal.addEventListener("abort", () => done(), { once: true }),
            );
          }
        },
      ),
      preset(queueSource, async () => async () => {
        started.resolve();
        if (++reads === 1) return slow.promise;
        return JSON.stringify([
          {
            id: "hq-b",
            title: "new",
            status: "open",
            priority: 1,
            from: "tools",
            created_at: new Date().toISOString(),
          },
        ]);
      }),
    ],
  });
  try {
    const events = await live.run(bridge.api["queue.follow"], { input: {}, signal: stop.signal });
    const heard: string[] = [];
    const listening = (async () => {
      for await (const event of events) {
        if (typeof event === "string") heard.push(event);
        if (event === "changed") break;
      }
    })();

    await started.promise;
    const pending = live.run(bridge.api["queue.read"], { input: {} });
    next.resolve();
    await next.promise;
    slow.resolve("[]");
    await expect.poll(() => heard).toEqual(["ready"]);
    expect(await pending).toMatchObject({ kind: "read", rows: [{ title: "new" }] });
    const preview = await live.run(bridge.api["queue.read"], { input: { preview: true } });
    expect(preview).toMatchObject({ kind: "read", rows: [{ title: "new" }] });
    stop.abort();
    await listening;
  } finally {
    stop.abort();
    next.resolve();
    slow.resolve("[]");
    await live.close();
  }
});
