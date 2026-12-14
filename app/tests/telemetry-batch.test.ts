import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { httpBackend } from "~/components/http";
import { telemetry } from "~/components/telemetry";

const tick = operation({ label: "batch.tick", run: () => 1 });

/**
 * A tab's telemetry on a test clock. Its fetch keeps the record count of each POST, so nothing
 * leaves this process; `hide` stands for the page going hidden.
 */
const tab = async () => {
  const clock = makeTestClock({ now: 1_765_700_000_000 });
  const posts: number[] = [];
  const logs: string[] = [];
  const hidden = new Set<() => void>();
  const app = await createScope({
    clock,
    tags: [
      httpBackend(async (_url, init) => {
        const batch =
          typeof init?.body === "string" ? JSON.parse(init.body) : { traces: [], logs: [] };
        posts.push(batch.traces.length + batch.logs.length);
        for (const line of batch.logs) logs.push(line.msg);
        return new Response(null, { status: 202 });
      }),
    ],
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      telemetry.browser({
        service: "batch-test",
        console,
        hide: (listener: () => void, stop: AbortSignal) => {
          hidden.add(listener);
          stop.addEventListener("abort", () => hidden.delete(listener));
        },
      }),
    ],
  }).ready;

  /** Moves the clock on, and lets the sends it woke run. */
  const pass = async (ms: number) => {
    await new Promise((done) => setTimeout(done, 20));
    clock.advance(ms);
    await new Promise((done) => setTimeout(done, 20));
  };
  /** Each run of `tick` is one span. */
  const spans = (count: number) => {
    for (let i = 0; i < count; i += 1) app.run(tick);
  };
  const hide = () => {
    for (const listener of hidden) listener();
  };
  return { app, posts, logs, pass, spans, hide };
};

const sum = (posts: number[]) => posts.reduce((all, one) => all + one, 0);

test("a burst under a full batch waits for the 5 s window, then goes in one request", async () => {
  const { app, posts, pass, spans } = await tab();
  await pass(0);
  const before = posts.length;

  spans(10);
  await pass(1_000);
  await pass(1_000);
  expect(posts.length - before).toBe(0);

  await pass(3_000);
  expect(posts.length - before).toBe(1);
  expect(posts.at(-1)).toBeGreaterThanOrEqual(10);

  await app.close();
});

test("a full batch (64 records, the route's cap) goes at once; the rest waits for the window", async () => {
  const { app, posts, pass, spans } = await tab();
  await pass(0);
  const before = posts.length;

  spans(80);
  await pass(0);
  expect(posts.slice(before)).toEqual([64]);

  await pass(5_000);
  expect(posts.length - before).toBe(2);
  expect(sum(posts.slice(before))).toBeGreaterThanOrEqual(80);

  await app.close();
});

test("the page going hidden sends what is queued at once, without waiting for the window", async () => {
  const { app, posts, pass, spans, hide } = await tab();
  await pass(0);
  const before = posts.length;

  spans(10);
  await pass(0);
  expect(posts.length - before).toBe(0);

  hide();
  await pass(0);
  expect(posts.length - before).toBe(1);
  expect(posts.at(-1)).toBeGreaterThanOrEqual(10);

  await app.close();
});

test("the page going hidden with more than a batch queued sends all of it", async () => {
  const { app, posts, pass, spans, hide } = await tab();
  await pass(0);
  const before = posts.length;

  spans(200);
  await pass(0);
  const early = posts.length - before;
  expect(early).toBe(3);

  hide();
  await pass(0);
  expect(posts.length - before).toBe(4);
  expect(sum(posts.slice(before))).toBeGreaterThanOrEqual(200);

  await app.close();
});

test("a span from a tab is one record: no `core.span` log line repeats it", async () => {
  const { app, posts, logs, pass, spans, hide } = await tab();
  await pass(0);
  hide();
  await pass(0);
  const before = posts.length;

  spans(1);
  hide();
  await pass(0);
  expect(posts.slice(before)).toEqual([1]);
  expect(logs).not.toContain("core.span");

  await app.close();
});
