import { operation } from "@tinkered/core";

import type { AccountEntry, ModelRow } from "./account-contract";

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
