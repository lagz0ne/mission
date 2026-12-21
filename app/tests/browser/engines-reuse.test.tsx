import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { compactRead } from "@/paseo/compact.server";
import { compactRows, enginesDefaults, readCompact, readEngines } from "@/paseo/engines";

import { enginesSaid, fakeLink, joined } from "./paseo-side";

// Engines' reads (bugee's sweep, 12-20: a fast visit started and cut new reads): the route's warmup joins a read in
// flight or takes an answer under 15 s old; a read asked for always goes to the server, and a late older one is not shown.

const engines = (model: string) => ({
  kind: "read" as const,
  lead: { provider: "claude", model },
  mode: "",
  thinking: "",
  ctxMax: 400_000,
  rotation: null,
});

async function setup() {
  const slow = Promise.withResolvers<void>();
  let reads = 0;
  let compacts = 0;
  let failing = false;

  const live = await joined(fakeLink([], false, { call: async () => null }).link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(enginesSaid, async () => {
        const version = ++reads;
        if (version === 1) await slow.promise;
        return engines("v" + version);
      }),
      preset(compactRead, async () => {
        ++compacts;
        return failing
          ? { kind: "failed" as const, error: "daemon away" }
          : { kind: "read" as const, rows: [] };
      }),
    ],
  });
  return {
    warm: () =>
      Promise.all([
        live.run(readEngines, { input: { automatic: true } }),
        live.run(readCompact, { input: { automatic: true } }),
      ]),
    force: () => live.run(readEngines, { input: {} }),
    shown: () => {
      const now = live.resolve(enginesDefaults);
      return now.kind === "read" ? now.lead.model : now.kind;
    },
    rows: () => live.resolve(compactRows).kind,
    counts: () => [reads, compacts],
    fail: () => {
      failing = true;
    },
    finish: () => slow.resolve(),
    close: async () => {
      slow.resolve();
      await live.close();
    },
  };
}

test("a warmup joins the read in flight and takes a fresh answer; a read asked for goes to the server", async () => {
  const view = await setup();
  try {
    const first = view.warm();
    const second = view.warm();
    view.finish();
    await Promise.all([first, second]);
    expect(view.counts()).toEqual([1, 1]);
    expect(view.shown()).toBe("v1");

    await view.warm();
    expect(view.counts()).toEqual([1, 1]);

    await view.force();
    expect(view.counts()).toEqual([2, 1]);
    expect(view.shown()).toBe("v2");
  } finally {
    await view.close();
  }
});

test("a read asked for while a slow warmup runs wins: the warmup's late answer is not shown", async () => {
  const view = await setup();
  try {
    const warm = view.warm();
    await expect.poll(() => view.counts()[0]).toBe(1);
    await view.force();
    expect(view.shown()).toBe("v2");

    view.finish();
    await warm;
    expect(view.shown()).toBe("v2");
  } finally {
    await view.close();
  }
});

test("a failed answer is not kept: the next warmup reads again", async () => {
  const view = await setup();
  try {
    view.finish();
    view.fail();
    await view.warm();
    expect(view.rows()).toBe("failed");

    await view.warm();
    expect(view.counts()[1]).toBe(2);
  } finally {
    await view.close();
  }
});
