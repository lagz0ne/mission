import { exits } from "@tinkered/cli/test";
import { capsule, createScope, data, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { httpBackend } from "~/components/http";
import { exportHealth, telemetry } from "~/components/telemetry";

import { inspectBook } from "@/inspect/book";

/** What the route takes, as far as this test reads it. */
const posted = z.object({ traces: z.array(z.unknown()), logs: z.array(z.unknown()) });

const seen = data<number>({ label: "read.seen", initial: 1 });

/** A keyed resource: a reader builds it, and the build is a span that ends inside the read. */
const doubled = resource({
  label: "read.doubled",
  config: {},
  depends: { seen },
  factory: ({ seen }) => seen * 2,
});

test("a span that ends inside a resource read writes the export status after the read, with no WriteInRead", async () => {
  /** Every write a hook saw refused, by its error's kind. */
  const refused: string[] = [];
  const writes = capsule({
    label: "read.writes",
    governance: true,
    hooks: {
      write(event) {
        try {
          event.next();
        } catch (error) {
          refused.push(error instanceof Error ? error.message : "thrown");
          throw error;
        }
      },
    },
  });
  const posts: number[] = [];
  const hidden = new Set<() => void>();
  const app = await createScope({
    clock: makeTestClock({ now: 1_765_700_000_000 }),
    tags: [
      httpBackend((_url, init) => {
        const batch = posted.safeParse(
          JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
        );
        posts.push(batch.success ? batch.data.traces.length + batch.data.logs.length : -1);
        return Promise.resolve(new Response(null, { status: 202 }));
      }),
    ],
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      inspectBook,
      writes,
      telemetry.browser({
        service: "read-test",
        console,
        hide: (listener: () => void, stop: AbortSignal) => {
          hidden.add(listener);
          stop.addEventListener("abort", () => hidden.delete(listener));
        },
      }),
    ],
  }).ready;
  await new Promise((done) => setTimeout(done, 20));

  expect(app.resolve(doubled({})).get()).toBe(2);
  await new Promise((done) => setTimeout(done, 20));

  expect(refused).toEqual([]);
  const health = app.resolve(exportHealth);
  expect(health.kind).toBe("queued");

  // The page goes hidden: the send takes every queued record, so it counts what the status said.
  for (const listener of hidden) listener();
  await new Promise((done) => setTimeout(done, 20));
  expect(posts.reduce((all, one) => all + one, 0)).toBe(health.pending);

  await app.close();
});
