import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { harnessChange, type HarnessRead } from "./account-contract";
import { bridge } from "./bridge";
import { providers } from "./start-agent";
import { models, pinned } from "./tune";

// Engines > Harnesses (mission horrible-account): each harness with an account, its pins, its auto compact, and the
// ones not used, off on every server. The page reads it through the server; a change goes to every server at once.

/** The harnesses as last read; `loading` until the first read answers. */
export const harnessRows = data<HarnessRead | { kind: "loading" }>({
  label: "harness.rows",
  initial: { kind: "loading" },
});

/** The harness open in the detail; null: the list alone (on a phone, the list shows). */
export const openHarness = data<string | null>({ label: "harness.open", initial: null });

/** Reads every server's harnesses, through the server. */
export const readHarnesses = operation({
  label: "harness.rows.read",
  input: z.object({}),
  depends: { read: bridge.api["harness.read"], set: harnessRows.controller },
  run: async ({ read, set }) => {
    const answer = await read
      .run({ input: {} })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    set.set(answer);
    return answer;
  },
});

/** Opens a harness in the detail, or goes back to the list (null). */
export const pickHarness = operation({
  label: "harness.pick",
  input: z.object({ id: z.nullable(z.string()) }),
  depends: { open: openHarness.controller },
  run: ({ open }, { input }) => {
    open.set(input.id);
    return input.id === null ? ({ kind: "list" } as const) : ({ kind: "detail" } as const);
  },
});

/**
 * Sets a harness's pins or compact, or turns it on or off, on every server; then reads them again (the page saves
 * through saveHarness, src/paseo/profiles.ts, which reads the accounts again too). The pickers and
 * the new-agent list read again too: a pin moves a model up, a harness off leaves them.
 */
export const setHarness = operation({
  label: "harness.save",
  input: harnessChange,
  depends: {
    save: bridge.api["harness.set"],
    readHarnesses,
    providers: providers.controller,
    models: models.controller,
    pinned: pinned.controller,
  },
  run: async ({ save, readHarnesses, providers, models, pinned }, { input }) => {
    const answer = await save
      .run({ input })
      .catch(() => ({ kind: "refused", why: "Connection lost. Refresh to try again." }) as const);
    if (answer.kind === "refused") return answer;

    providers.set(null);
    models.set({});
    pinned.set({});
    await readHarnesses.run({ input: {} });
    return answer;
  },
});
