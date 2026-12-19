import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queueEvents, queueSource, queueTerminal } from "@/paseo/queue.server";

import { fakeLink, joined } from "./browser/paseo-side";

const row = (v: string) => ({
  id: "hq-one",
  version: v,
  title: v,
  status: "open",
  priority: 2,
  created_at: "now",
  from: "team",
});

const page = (v: string) =>
  JSON.stringify([{ ...row(v), description: "private", comments: ["private"] }]);

async function setup() {
  let reads = 0,
    watches = 0;
  let change = () => {};
  const pending = Promise.withResolvers<string>();
  const wires: AbortController[] = [];

  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    server: [
      preset(
        queueEvents,
        async () => async (signal: AbortSignal, notify: (event: "ready" | "changed") => void) => {
          watches++;
          change = () => notify("changed");
          notify("ready");
          await new Promise<void>((done) =>
            signal.addEventListener("abort", () => done(), { once: true }),
          );
        },
      ),
      preset(
        queueSource,
        async () => async () => (++reads === 2 ? pending.promise : page(String(reads))),
      ),
      preset(queueTerminal, async () => async () => ({ code: 0, out: "" })),
    ],
  });

  return {
    change: () => change(),
    counts: () => [watches, reads],
    finish: pending.resolve,
    follow: async () => {
      const wire = new AbortController();
      wires.push(wire);

      const events = await live.run(bridge.api["queue.follow"], {
        input: { snapshots: true },
        signal: wire.signal,
      });
      const seen: unknown[] = [];
      void (async () => {
        for await (const event of events) seen.push(event);
      })();
      return seen;
    },
    read: () => live.run(bridge.api["queue.read"], { input: {} }),
    write: () =>
      live.run(bridge.api["queue.action"], {
        input: { id: "hq-one", version: "1", action: "note", note: "hello" },
      }),
    close: async () => {
      wires.forEach((w) => w.abort());
      pending.resolve("[]");
      await live.close();
    },
  };
}

test("two Queue subscribers and manual reads share a synchronized Mission snapshot", async () => {
  const q = await setup();
  try {
    const a = await q.follow();
    await expect.poll(() => a[0]).toMatchObject({ kind: "snapshot", rows: [row("1")] });

    const b = await q.follow();
    await expect.poll(() => b[0]).toEqual(a[0]);
    expect(JSON.stringify(a)).not.toContain("private");
    for (let n = 0; n < 4; n++) expect(await q.read()).toEqual({ kind: "read", rows: [row("1")] });
    expect(q.counts()).toEqual([1, 1]);

    for (let n = 0; n < 8; n++) q.change();
    await expect.poll(q.counts).toEqual([1, 2]);
    q.change();
    q.finish(page("obsolete"));
    await expect.poll(() => a[1]).toMatchObject({ kind: "snapshot", rows: [row("3")] });
    await expect.poll(() => b[1]).toEqual(a[1]);
    expect(q.counts()).toEqual([1, 3]);
  } finally {
    await q.close();
  }
});

test("an action invalidates the Mission snapshot for every tab before the next read", async () => {
  const q = await setup();
  try {
    const seen = await q.follow();
    await expect.poll(() => seen[0]).toMatchObject({ kind: "snapshot" });
    expect(await q.write()).toEqual({ kind: "saved" });

    const after = q.read();
    q.finish(page("2"));
    expect(await after).toEqual({ kind: "read", rows: [row("2")] });
    await expect.poll(() => seen[1]).toMatchObject({ kind: "snapshot", rows: [row("2")] });
    expect(q.counts()).toEqual([1, 2]);
  } finally {
    await q.close();
  }
});
