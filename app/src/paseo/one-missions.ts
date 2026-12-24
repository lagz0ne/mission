import { operation } from "@tinkered/core";

import type { Account } from "./one-fixtures";

type Intent = "Open" | "Close" | "Move" | "Remove" | "Confirm" | "Undo" | "Cancel" | "Add";
export type Pick = (action: Intent, source?: Account, target?: string) => void;

// Only local preview state. A pending choice can still be undone after opening another row.
type Change = { action: "Move" | "Remove" | "Add"; target?: string };
type Input = {
  accounts: Account[];
  source?: Account;
  action: Intent;
  target?: string;
  pending?: Map<string, Change>;
};

export type Panel = {
  key: string;
  step: "actions" | "choose" | "confirm" | "blocked" | "pending" | "add" | "closed";
  pending: Map<string, Change>;
  choices?: Account[];
  title?: string;
  removing?: boolean;
};

export const plan = operation({
  label: "accounts.preview.missions",
  run: (_, { input }: { input: Input }): Panel => {
    const { accounts, source, action, target } = input;
    const key = source?.key ?? "";
    const pending = new Map(input.pending);
    const base = { key, pending };
    if (action === "Close") return { ...base, step: "closed" };
    if (action === "Undo") pending.delete(key);
    if (pending.has(key)) return { ...base, step: "pending" };

    const queue = (action: Change["action"]): Panel => {
      pending.set(key, { action, target });
      return { ...base, step: "pending" };
    };
    const add = (): Panel => (action === "Add" && target ? queue("Add") : { ...base, step: "add" });
    if (!source) return add();

    const destination = (intent: "Move" | "Remove"): Panel => {
      const choices = accounts.filter((a) => {
        if (a.key === key || a.issue || pending.has(a.key)) return false;
        return source.service ? a.vendor === source.vendor : !a.service && (a.left ?? 0) > 0;
      });
      if (!choices.length)
        return {
          ...base,
          step: "blocked",
          title: "No other " + (source.service ? source.vendor + " " : "") + "account available",
        };
      if (!choices.some((a) => a.key === target))
        return { ...base, step: "choose", choices, removing: intent === "Remove" };
      return queue(intent);
    };
    const remove = (): Panel => {
      if (source.otherWork || [...pending.values()].some((change) => change.target === key))
        return { ...base, step: "blocked", title: "Account still in use" };
      if (source.missions) return destination("Remove");
      return action === "Confirm" ? queue("Remove") : { ...base, step: "confirm" };
    };
    const next = (): Panel => {
      if (action === "Remove" || action === "Confirm") return remove();
      if (action === "Move" && source.missions) return destination("Move");
      return { ...base, step: "actions" };
    };
    return next();
  },
});
