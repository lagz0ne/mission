import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { queue, refreshQueue, warmQueue } from "@/paseo/queue";
import { queueSource } from "@/paseo/queue.server";

import { fakeLink, joined } from "./paseo-side";

const row = {
  id: "hq-a",
  title: "Test",
  status: "open",
  priority: 1,
  from: "tools",
  created_at: new Date().toISOString(),
};

test("Queue shows a shared preview before the first slow read and keeps it if that read fails", async () => {
  const pending = Promise.withResolvers<string>();
  const reading = Promise.withResolvers<void>();
  let reads = 0;
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(queueSource, async () => async () => {
        if (++reads === 1) return JSON.stringify([row]);
        reading.resolve();
        return pending.promise;
      }),
    ],
  });
  try {
    await live.run(bridge.api["queue.read"], { input: {} });
    const refresh = live.run(refreshQueue, { input: {} });
    await reading.promise;

    const shown = live.resolve(queue);
    expect(shown.rows).toEqual([row]);
    expect(shown.loading).toBe(true);
    expect(shown.updated).toBeTruthy();

    pending.resolve("invalid");
    await refresh;
    expect(live.resolve(queue)).toEqual({ ...shown, loading: false, failed: true });
    expect(reads).toBe(2);
  } finally {
    pending.resolve("[]");
    await live.close();
  }
});

test("Queue opening during warmup joins the same Hub command", async () => {
  const pending = Promise.withResolvers<string>();
  let reads = 0;
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(queueSource, async () => async () => {
        reads++;
        return pending.promise;
      }),
    ],
  });

  try {
    const warm = live.run(warmQueue);
    await expect.poll(() => reads).toBe(1);
    const refresh = live.run(refreshQueue, { input: {} });
    await expect.poll(() => live.resolve(queue).loading).toBe(true);
    pending.resolve(JSON.stringify([row]));
    await Promise.all([warm, refresh]);

    expect(live.resolve(queue)).toMatchObject({ rows: [row], loading: false, failed: false });
    expect(reads).toBe(1);
  } finally {
    pending.resolve("[]");
    await live.close();
  }
});

test("Queue warms before navigation and revalidates the visible snapshot on opening", async () => {
  let reads = 0;
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(queueSource, async () => async () => JSON.stringify(++reads === 1 ? [row] : [])),
    ],
  });
  try {
    await live.run(warmQueue);
    await live.run(warmQueue);
    expect(live.resolve(queue).rows).toEqual([row]);
    expect(reads).toBe(1);

    await live.run(refreshQueue, { input: {} });
    expect(live.resolve(queue)).toMatchObject({ rows: [], loading: false, failed: false });
    expect(reads).toBe(2);
  } finally {
    await live.close();
  }
});
