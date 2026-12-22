import { type Entry, projection } from "@repo/test/fixtures/hub-projection";
import { useRun } from "@tinkered/react";
import { act, createElement, useEffect } from "react";
import { expect, test } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser/context";

import { refreshQueue } from "@/paseo/queue";
import { QueueScreen } from "@/paseo/queue-screen";

type Open = (
  read: () => Promise<string>,
  screen: typeof QueueScreen,
) => Promise<{ element: HTMLElement; close: () => Promise<void> }>;

const batch = (revision: number): Entry[] =>
  Array.from({ length: 6 }, (_, i) => ({
    hub: "fixture",
    revision,
    objects: new Map(),
    request: {
      id: "hq-" + i,
      title: "Sample revision " + revision,
      priority: 2,
      status: "blocked",
      created_at: new Date().toISOString(),
      created_by: "writer",
      labels: ["from:tools"],
    },
  }));

function screenFor(cache: ReturnType<typeof projection>) {
  return function ProjectedQueue() {
    const refresh = useRun(refreshQueue);
    useEffect(
      () =>
        cache.subscribe(() => {
          if (!document.hidden) refresh.run({ input: {} });
        }),
      [refresh],
    );
    return createElement(QueueScreen);
  };
}

const enter = async (element: HTMLElement) => {
  await act(async () => element.querySelector<HTMLElement>("a[href='/queue']")!.click());
};

const refresh = async (element: HTMLElement) => {
  await act(async () =>
    element.querySelector<HTMLButtonElement>("[aria-label='Refresh queue']")!.click(),
  );
};

const now = () => Math.round(performance.now());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function measure(open: Open, projected: boolean) {
  const cache = projection();
  cache.apply(batch(1));
  let begin = 0,
    end = 0,
    revision = 1,
    reads = 0;

  // Same remote read delay on a user-initiated snapshot and on feed ingestion.
  // A connected projection is already populated before the tab opens.
  const fetch = async () => {
    begin = now();
    await sleep(4691);

    cache.apply(batch(revision));
    end = now();
  };

  const { element, close } = await open(
    async () => {
      if (!projected) await fetch();

      reads++;
      return JSON.stringify(cache.read("fixture"));
    },
    projected ? screenFor(cache) : QueueScreen,
  );
  const waitForRow = async (previous: number, start: number, phase: string) => {
    while (
      reads === previous ||
      element.querySelector("[aria-label='Refresh queue']:disabled") ||
      !element.querySelector("[data-request]")?.textContent?.includes("revision " + revision)
    ) {
      if (now() - start > 75000) throw Error("Row missing after " + phase);
      await new Promise(requestAnimationFrame);
    }
  };

  const samples = [];

  try {
    for (const phase of ["open", "refresh", "change"]) {
      const start = now();
      const previous = reads;
      begin = end = start;

      if (phase === "open") await enter(element);
      if (phase === "refresh") await refresh(element);
      if (phase === "change") {
        revision++;
        if (projected) await fetch();
      }

      await waitForRow(previous, start, phase);
      const hit = now();
      samples.push({
        projected,
        phase,
        wait: begin - start,
        source: end - begin,
        render: hit - end,
        total: hit - start,
      });
    }
    return samples;
  } finally {
    await close();
  }
}

export function hubReplay(open: Open) {
  test("Hub projection distinguishes unavailable, empty and stale, and updates visible rows", async () => {
    await page.viewport(1280, 800);
    const cache = projection();
    cache.connection(false);

    const { element, close } = await open(
      async () => JSON.stringify(cache.read("fixture")),
      screenFor(cache),
    );
    const alert = () => element.querySelector("[role=alert]")?.textContent;

    const status = () => element.querySelector("[role=status]")?.textContent;
    const first = () => element.querySelector<HTMLElement>("[aria-label=Blocked] [data-request]");
    const row = () => first()?.innerText;

    try {
      await enter(element);
      await expect.poll(alert).toContain("Could not reach");
      expect(element.textContent).not.toContain("The queue is empty");
      cache.connection(true);

      await expect.poll(() => element.textContent).toContain("The queue is empty");
      expect(alert()).toBeUndefined();
      cache.apply(batch(1));
      await expect.poll(row).toContain("revision 1");

      expect(row()).toContain("P2");
      const page = () => element.querySelector<HTMLElement>("[data-request-page]")?.innerText;
      expect(page()).toBeUndefined();
      await act(async () => first()?.querySelector("a")?.click());
      await expect.poll(page).toContain("from tools");

      const last = status();

      expect(last).toContain("Updated");
      cache.connection(false);
      await expect.poll(alert).toContain("last known");
      expect(status()).toBe(last);

      expect(row()).toContain("revision 1");
      cache.connection(true);

      await expect.poll(alert).toBeUndefined();
      cache.apply(batch(2));
      await expect.poll(row).toContain("revision 2");
      expect(page()).toContain("from tools");
    } finally {
      await close();
    }
  });

  if (import.meta.env.VITE_HUB_REPLAY === "1") {
    test("Hub projection browser benchmark", async () => {
      await page.viewport(1280, 800);

      const runs = [];
      for (const projected of [false, true, true, false, false, true]) {
        runs.push(...(await measure(open, projected)));
        await commands.writeFile(".tinker/hub-replay.json", JSON.stringify(runs));
      }
    }, 360000);
  }
}
