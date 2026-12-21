import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import {
  harnessChange,
  heldServers,
  type Harness,
  type HarnessRead,
  type HarnessSaved,
  type HarnessServer,
} from "./account-contract";
import { bridge } from "./bridge";
import { pickedProvider, providers } from "./start-agent";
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
 * A new read with the last good one kept for each server that did not answer it: that server's rows stay, marked
 * stale, so what it left out stays out. Only a server that answered replaces its rows.
 */
const mergeRows = operation({
  label: "harness.rows.merge",
  depends: { heldServers },
  run: (
    { heldServers },
    {
      input: { was, now },
    }: {
      input: {
        was: HarnessRead | { kind: "loading" };
        now: Extract<HarnessRead, { kind: "read" }>;
      };
    },
  ) => {
    if (was.kind !== "read") return now;

    const gone = new Set(now.offline.map((one) => one.server));
    const kept = (harness: Harness) =>
      harness.servers
        .filter((at) => gone.has(at.server))
        .map((at): HarnessServer => ({ ...at, stale: true }));
    const joined = now.harnesses.map((harness) => {
      const old = was.harnesses.find((one) => one.id === harness.id);
      const more = (old ? kept(old) : []).filter(
        (at) => !harness.servers.some((one) => one.server === at.server),
      );
      const servers = [...harness.servers, ...more];
      return { ...harness, servers, inUse: heldServers.run({ input: servers }).length > 0 };
    });

    const lost = was.harnesses.flatMap((old) => {
      const servers = kept(old);
      const known = now.harnesses.some((one) => one.id === old.id);
      // in use only as its kept servers say: never the old flag, which other servers gave
      const inUse = heldServers.run({ input: servers }).length > 0;
      return known || !servers.length ? [] : [{ ...old, servers, inUse }];
    });
    return { ...now, harnesses: [...joined, ...lost] };
  },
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
    mergeRows,
  },
  run: async ({ read, set, error, turns, mergeRows }) => {
    const turn = turns.get() + 1;
    turns.set(turn);
    const answer = await read
      .run({ input: {} })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    if (turns.get() !== turn) return answer;

    error.set(answer.kind === "failed" ? answer.error : "");
    if (answer.kind === "read") {
      set.set(mergeRows.run({ input: { was: set.get(), now: answer } }));
    } else if (set.get().kind !== "read") {
      set.set(answer);
    }
    return answer;
  },
});

/**
 * Sets a form's provider once it opens, when none is chosen: the first the daemon lists on a harness in use here (by
 * the last read; any, when none is read). From then on the field shows that choice; the browser never picks one.
 */
export const defaultProvider = operation({
  label: "paseo.new.default",
  input: z.object({ form: z.string() }),
  depends: {
    all: providers.controller,
    rows: harnessRows.controller,
    picked: pickedProvider.controller,
  },
  run: ({ all, rows, picked }, { input: { form } }) => {
    if (picked.get()[form]) return { kind: "kept" } as const;

    const said = rows.get();
    const unused =
      said.kind === "read"
        ? said.harnesses
            .filter((one) => !one.inUse)
            .flatMap((one) => one.servers.filter((at) => at.home))
            .flatMap((at) => at.providers)
        : [];
    const first = (all.get() ?? []).find((one) => !unused.includes(one));
    if (!first) return { kind: "none" } as const;

    picked.set({ ...picked.get(), [form]: first });
    return { kind: "set" } as const;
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
