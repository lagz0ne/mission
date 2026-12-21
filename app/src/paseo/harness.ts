import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { harnessChange, type HarnessRead, type HarnessSaved } from "./account-contract";
import { bridge } from "./bridge";
import { providers } from "./start-agent";
import { models, pinned } from "./tune";

// Engines > Harnesses (mission horrible-account): each harness with an account, its pins, its auto compact, and the
// ones not used, off on every server. The page reads it through the server; a change goes to every server at once.

/** The harnesses as last read (Engines > Harnesses, and the new-agent forms); `loading` until the first read answers. */
export const harnessRows = data<HarnessRead | { kind: "loading" }>({
  label: "harness.rows",
  initial: { kind: "loading" },
});

/** A count of the harness reads begun: only the newest writes `harnessRows`, an older one that ends later does not. */
export const harnessTurn = data<number>({ label: "harness.turn", initial: 0 });

/** Why the last harness read failed ("" when it did not): the rows keep the last good read beside it. */
export const harnessError = data<string>({ label: "harness.error", initial: "" });

/** The harness open in the detail; null: the list alone (on a phone, the list shows). */
export const openHarness = data<string | null>({ label: "harness.open", initial: null });

/**
 * The last turn on or off and what each server said, by harness: kept apart from the harness it was for, which can
 * leave the list it was turned in when the harnesses are read again.
 */
export const turned = data<{ harness: string; said: HarnessSaved } | null>({
  label: "harness.turned",
  initial: null,
});

/**
 * Reads every server's harnesses, through the server; a read begun since writes in its place. A failed read never
 * takes the place of a good one: the good rows stay (the pickers keep leaving out what it found unused), and the
 * failure is said beside them.
 */
export const readHarnesses = operation({
  label: "harness.rows.read",
  input: z.object({}),
  depends: {
    read: bridge.api["harness.read"],
    set: harnessRows.controller,
    error: harnessError.controller,
    turns: harnessTurn.controller,
  },
  run: async ({ read, set, error, turns }) => {
    const turn = turns.get() + 1;
    turns.set(turn);
    const answer = await read
      .run({ input: {} })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    if (turns.get() !== turn) return answer;

    error.set(answer.kind === "failed" ? answer.error : "");
    if (answer.kind === "read" || set.get().kind !== "read") set.set(answer);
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
    turned: turned.controller,
  },
  run: async ({ save, readHarnesses, providers, models, pinned, turned }, { input }) => {
    const answer = await save
      .run({ input })
      .catch(() => ({ kind: "refused", why: "Connection lost. Refresh to try again." }) as const);
    if (input.kind === "on") turned.set({ harness: input.harness, said: answer });
    if (answer.kind === "refused") return answer;

    providers.set(null);
    models.set({});
    pinned.set({});
    await readHarnesses.run({ input: {} });
    return answer;
  },
});
