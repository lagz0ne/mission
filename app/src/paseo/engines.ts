import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  type AccountEntry,
  enginesChange,
  type EnginesRead,
  type EnginesSaved,
  type EnginesWords,
  type ModelRow,
} from "./account-contract";
import { bridge } from "./bridge";

// Engines (the human, 12-19: "models (as in same model across providers)"): one row for each model, with each account
// that serves it. Two accounts on Claude give the same model ids, so a model they both serve is one row.

/** The models of the accounts that are on, each once; most accounts first, then by name. */
export const modelRows = operation({
  label: "engines.models",
  run: (_, { input: entries }: { input: readonly AccountEntry[] }): ModelRow[] => {
    const rows = new Map<string, ModelRow>();
    for (const entry of entries) {
      if (!entry.enabled) continue;

      for (const model of entry.models) {
        const row = rows.get(model.id) ?? {
          id: model.id,
          label: model.label || model.id,
          accounts: [],
        };
        if (row.label === row.id && model.label) row.label = model.label;
        row.accounts.push({
          id: entry.id,
          label: entry.label,
          ready: entry.status === "ready",
          main: entry.model === model.id,
        });
        rows.set(model.id, row);
      }
    }

    return [...rows.values()].sort(
      (a, b) => b.accounts.length - a.accounts.length || a.label.localeCompare(b.label),
    );
  },
});

/** Engines > Defaults as last read; `loading` until the first read answers. */
export const enginesDefaults = data<EnginesRead | { kind: "loading" }>({
  label: "engines.defaults",
  initial: { kind: "loading" },
});

const lost = { kind: "failed", error: "Connection lost. Refresh to try again." } as const;

/**
 * The page's reads of Engines (bugee's sweep, 12-20: a fast visit started and cut new reads), as readProfiles reads:
 * an automatic read (the route's warmup) joins one in flight, or takes an answer under 15 s old; a read asked for (a
 * refresh, a read after a save) always goes to the server, and an older one that answers late is not shown.
 */
const enginesReader = resource({
  label: "engines.reader",
  depends: {
    engines: bridge.api["engines.read"],
    defaults: enginesDefaults.controller,
  },
  factory: ({ engines, defaults }, { clock }) => {
    const reuse = <T extends { kind: string }>(
      read: () => Promise<T>,
      set: (answer: T) => void,
    ) => {
      let pending: Promise<T> | undefined;
      let last: T | undefined;
      let turns = 0;
      let freshUntil = 0;

      return (automatic?: boolean): Promise<T> => {
        if (automatic && pending) return pending;
        const fresh = last && clock.currentTimeMillis() < freshUntil;
        if (automatic && fresh && last) return Promise.resolve(last);

        const turn = ++turns;
        const now = read().then((answer) => {
          if (turn !== turns) return answer;

          pending = undefined;
          last = answer;
          freshUntil = answer.kind === "read" ? clock.currentTimeMillis() + 15_000 : 0;
          set(answer);
          return answer;
        });
        pending = now;
        return now;
      };
    };

    return {
      engines: reuse(
        () => engines.run({ input: {} }).catch(() => lost),
        (answer) => defaults.set(answer),
      ),
    };
  },
});

/** Reads the defaults and the rolling from the mission config, through the server. */
export const readEngines = operation({
  label: "engines.defaults.read",
  input: z.object({ automatic: z.optional(z.boolean()) }),
  depends: { reader: enginesReader },
  run: ({ reader }, { input }) => reader.engines(input.automatic),
});

/** The defaults and the rolling for a change: as last read, else read now (a dialog open from Accounts' list). */
export const knownEngines = operation({
  label: "engines.defaults.known",
  depends: { defaults: enginesDefaults.controller, readEngines },
  run: async ({ defaults, readEngines }) => {
    const got = defaults.get();
    return got.kind === "read" ? got : readEngines.run({ input: { automatic: true } });
  },
});

/** The defaults as last read, as a change names what it was made from; undefined while they are not read. */
const readWords = operation({
  label: "engines.defaults.words",
  depends: { defaults: enginesDefaults.controller },
  run: ({ defaults }): EnginesWords | undefined => {
    const got = defaults.get();
    if (got.kind !== "read") return undefined;

    const { lead, mode, thinking, rotation } = got;
    return {
      lead,
      mode,
      thinking,
      rotation: rotation && {
        accounts: rotation.rooms.map((one) => one.id),
        switchAt: rotation.switchAt,
        fallback: rotation.fallback,
      },
    };
  },
});

/**
 * Writes a change of the defaults and the rolling to the mission config, then reads them again. The change names the
 * defaults it was made from: when the file says other words now, nothing is written, and they are read again too.
 */
export const saveEngines = operation({
  label: "engines.defaults.save",
  input: enginesChange,
  depends: { save: bridge.api["engines.set"], readEngines, readWords },
  run: async ({ save, readEngines, readWords }, { input }): Promise<EnginesSaved> => {
    const was = readWords.run();
    const answer = await save
      .run({ input: { ...input, ...(was ? { was } : {}) } })
      .catch((): EnginesSaved => ({
        kind: "refused",
        why: "Connection lost. Refresh to try again.",
      }));
    if (answer.kind === "saved" || answer.changed) await readEngines.run({ input: {} });
    return answer;
  },
});
