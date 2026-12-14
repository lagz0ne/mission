import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { httpBackend } from "~/components/http";
import { telemetry } from "~/components/telemetry";

const tick = operation({ label: "batch.tick", run: () => 1 });

/** What the route takes, as far as these tests read it. */
const posted = z.object({ traces: z.array(z.unknown()), logs: z.array(z.unknown()) });

/**
 * How the fake storage answers: `ok` at once, `fail` with a 500, `hang` never (as a page that
 * unloads never sees an answer) until the request is aborted.
 */
type Answer = "ok" | "fail" | "hang";

/**
 * A tab's telemetry on a test clock. Its fetch keeps each POST's record counts, so nothing leaves
 * this process. With `hide` false the tab uses the default page listener.
 */
const tab = async (fake = true) => {
  const clock = makeTestClock({ now: 1_765_700_000_000 });
  const posts: { traces: number; logs: number }[] = [];
  const answer: { now: Answer } = { now: "ok" };
  const hidden = new Set<() => void>();
  const app = await createScope({
    clock,
    tags: [
      httpBackend((_url, init) => {
        const batch = posted.safeParse(
          JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
        );
        posts.push(
          batch.success
            ? { traces: batch.data.traces.length, logs: batch.data.logs.length }
            : { traces: -1, logs: -1 },
        );

        const now = answer.now;
        if (now === "ok") return Promise.resolve(new Response(null, { status: 202 }));
        if (now === "fail") return Promise.resolve(new Response(null, { status: 500 }));
        return new Promise<Response>((_done, refuse) =>
          init?.signal?.addEventListener("abort", () => refuse(new Error("aborted"))),
        );
      }),
    ],
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      telemetry.browser({
        service: "batch-test",
        console,
        ...(fake
          ? {
              hide: (listener: () => void, stop: AbortSignal) => {
                hidden.add(listener);
                stop.addEventListener("abort", () => hidden.delete(listener));
              },
            }
          : {}),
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
  /** Records per POST since `from`. */
  const sizes = (from: number) => posts.slice(from).map((one) => one.traces + one.logs);
  /** Closes the tab; its close waits 1.5 s at most for requests that hang. */
  const close = async () => {
    const closing = app.close();
    await pass(1_500);
    await closing;
  };
  return { app, posts, answer, pass, spans, hide, sizes, close };
};

/** Starts a tab with nothing sent yet, so each test counts only its own POSTs. */
const quiet = async (fake = true) => {
  const one = await tab(fake);
  await pass(one);
  return { ...one, from: one.posts.length };
};

const pass = async (one: { pass: (ms: number) => Promise<void> }) => {
  await one.pass(0);
};

const sum = (sizes: number[]) => sizes.reduce((all, one) => all + one, 0);

test("a burst under a full batch waits for the 5 s window, then goes in one request", async () => {
  const one = await quiet();
  one.spans(10);
  await one.pass(1_000);
  await one.pass(1_000);
  expect(one.sizes(one.from)).toEqual([]);

  await one.pass(3_000);
  expect(one.sizes(one.from)).toEqual([10]);
  await one.close();
});

test("a full batch (64 records, the route's cap) goes at once; the rest waits for the window", async () => {
  const one = await quiet();
  one.spans(80);
  await one.pass(0);
  expect(one.sizes(one.from)).toEqual([64]);

  await one.pass(5_000);
  expect(one.sizes(one.from)).toEqual([64, 16]);
  await one.close();
});

test("a span from a tab is one record: a trace, with no core.span log line beside it", async () => {
  const one = await quiet();
  one.spans(1);
  one.hide();
  await one.pass(0);

  expect(one.posts.slice(one.from)).toEqual([{ traces: 1, logs: 0 }]);
  await one.close();
});

test("the page going hidden sends what is queued at once, without waiting for the window", async () => {
  const one = await quiet();
  one.spans(10);
  await one.pass(0);
  expect(one.sizes(one.from)).toEqual([]);

  one.hide();
  await one.pass(0);
  expect(one.sizes(one.from)).toEqual([10]);
  await one.close();
});

test("a hide starts two batches at once when no answer comes, as on an unload, and no third", async () => {
  const one = await quiet();
  // Storage refuses: 200 records back up.
  one.answer.now = "fail";
  one.spans(200);
  await one.pass(0);
  const before = one.posts.length;

  // The page unloads: no answer ever comes. Two batches (2 x 32 KB, the keepalive quota) start now.
  one.answer.now = "hang";
  one.hide();
  await one.pass(0);
  expect(one.sizes(before)).toEqual([64, 64]);

  one.hide();
  await one.pass(0);
  expect(one.sizes(before)).toEqual([64, 64]);
  await one.close();
});

test("a hide while a send waits for its answer starts the rest at once", async () => {
  const one = await quiet();
  one.answer.now = "hang";
  one.spans(10);
  await one.pass(5_000);
  expect(one.sizes(one.from)).toEqual([10]);

  one.spans(5);
  one.hide();
  await one.pass(0);
  expect(one.sizes(one.from)).toEqual([10, 5]);
  await one.close();
});

test("a hide on an empty queue leaves no mode behind: the next full batch still keeps its tail", async () => {
  const one = await quiet();
  one.hide();
  await one.pass(0);

  one.spans(80);
  await one.pass(0);
  expect(one.sizes(one.from)).toEqual([64]);
  await one.close();
});

test("the window sends a backlog's full batches, not one batch per 5 s", async () => {
  const one = await quiet();
  one.answer.now = "fail";
  one.spans(150);
  await one.pass(0);
  const before = one.posts.length;

  one.answer.now = "ok";
  await one.pass(5_000);
  expect(one.sizes(before)).toEqual([64, 64]);
  await one.pass(5_000);
  expect(sum(one.sizes(before))).toBe(150);
  await one.close();
});

test("two hides in a row send the queue once, and the window still runs after them", async () => {
  const one = await quiet();
  one.spans(10);
  one.hide();
  one.hide();
  await one.pass(0);
  expect(one.sizes(one.from)).toEqual([10]);

  one.spans(7);
  await one.pass(5_000);
  expect(one.sizes(one.from)).toEqual([10, 7]);
  await one.close();
});

test("the page's own listener: hidden and pagehide send, a visible change does not", async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  try {
    const one = await quiet(false);
    one.spans(3);
    page.dispatchEvent(new Event("visibilitychange"));
    await one.pass(0);
    expect(one.sizes(one.from)).toEqual([]);

    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    await one.pass(0);
    expect(one.sizes(one.from)).toEqual([3]);

    one.spans(2);
    globalThis.dispatchEvent(new Event("pagehide"));
    await one.pass(0);
    expect(one.sizes(one.from)).toEqual([3, 2]);
    await one.close();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});
