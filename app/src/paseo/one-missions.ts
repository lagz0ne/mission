import { operation } from "@tinkered/core";

import type { StrategyBook } from "./account-contract";
import { additions, serviceChoices, type Account } from "./one-fixtures";

// Only the static Accounts sample owns this selection. No config or account calls.
export const strategy = operation({
  label: "accounts.preview.strategy",
  run: (_, { input }: { input: StrategyBook["current"] }) => input,
});

type Intent =
  | "Check"
  | "Checked"
  | "Service"
  | "Sign in"
  | "Token"
  | "Wrong"
  | "Expired"
  | "Finish"
  | "Close"
  | "Inspect"
  | "Move"
  | "Remove"
  | "Confirm"
  | "Undo"
  | "Cancel"
  | "Add";

export type Pick = (action: Intent, source?: Account, target?: string) => void;

// Only local preview state. A pending choice can still be undone after opening another row.
type Change = { action: "Move" | "Remove"; target?: string };

export type Input = {
  accounts: Account[];
  source?: Account;
  action: Intent;
  target?: string;
  pending?: Map<string, Change>;
  added?: Account[];
};

export type Panel = {
  key: string;
  added: Account[];
  message?: string;
  vendor?: string;
  step:
    | "checking"
    | "service"
    | "waiting"
    | "token"
    | "done"
    | "inspect"
    | "choose"
    | "confirm"
    | "blocked"
    | "pending"
    | "add"
    | "closed";
  pending: Map<string, Change>;
  subject?: string;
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
    const added = input.added ?? [];
    const base = { key, pending, added };

    const close = (): Panel | undefined => {
      if (action === "Inspect") return { ...base, step: "inspect", subject: target };
      if (action === "Close" || action === "Cancel") return { ...base, step: "closed" };
      if (action === "Undo") {
        pending.delete(key);
        return { ...base, step: "closed" };
      }
      if (pending.has(key)) return { ...base, step: "pending" };

      return undefined;
    };

    const check = (): Panel | undefined => {
      if (action === "Check") return { ...base, step: "checking" };
      if (action === "Checked" && source) {
        const checked = source.issue
          ? { ...source, issue: "Sign-in expired" }
          : { ...source, age: 0 };
        return {
          ...base,
          step: "closed",
          added: [...added.filter((one) => one.key !== key), checked],
        };
      }
      return undefined;
    };

    const finish = (): Panel => {
      const candidate = source ?? additions[target ?? ""];
      if (!candidate) return { ...base, step: "add" };
      const duplicate =
        !source &&
        accounts.find((one) => one.vendor === candidate.vendor && one.name === candidate.name);
      if (duplicate) {
        return {
          ...base,
          key: duplicate.key,
          step: "done",
          message: "You already have this account",
        };
      }

      const updated = { ...candidate, age: 0, issue: undefined };
      return {
        ...base,
        key: candidate.key,
        step: "done",
        message: source ? "Signed in" : undefined,
        added: [...added.filter((one) => one.key !== candidate.key), updated],
      };
    };

    const signIn = (): Panel | undefined => {
      const vendor = source ? source.vendor : target;
      const form = { ...base, vendor };
      const failure = () => (action === "Expired" ? "Code expired. Try again." : undefined);

      if (action === "Add") return { ...base, step: "add" };
      if (["Service", "Expired"].includes(action)) {
        return {
          ...form,
          step: "service",
          message: failure(),
        };
      }
      if (action === "Sign in") return { ...form, step: "waiting" };
      if (["Token", "Wrong"].includes(action)) {
        return {
          ...form,
          step: "token",
          message: action === "Wrong" ? "Invalid token. Try again." : undefined,
        };
      }
      if (action === "Finish") return finish();
      return undefined;
    };

    const result = close() ?? check() ?? signIn();
    if (result) return result;
    if (!source) return { ...base, step: "closed" };

    const queue = (action: Change["action"]): Panel => {
      pending.set(key, { action, target });
      return { ...base, step: "pending" };
    };

    const destination = (intent: "Move" | "Remove"): Panel => {
      const candidates = source.service ? [...accounts, ...serviceChoices] : accounts;
      const choices = candidates.filter((a) => {
        if (a.key === key || a.issue || pending.has(a.key)) return false;
        return source.service ? a.vendor === source.vendor : !a.service && (a.left ?? 0) > 0;
      });
      if (!choices.length) {
        return {
          ...base,
          step: "blocked",
          title: "No other " + (source.service ? source.vendor + " " : "") + "account available",
        };
      }
      if (!choices.some((a) => a.key === target)) {
        return { ...base, step: "choose", choices, removing: intent === "Remove" };
      }
      return queue(intent);
    };
    const remove = (): Panel => {
      if (source.otherWork || [...pending.values()].some((change) => change.target === key)) {
        return { ...base, step: "blocked", title: "Account still in use" };
      }
      if (source.missions) return destination("Remove");
      return action === "Confirm" ? queue("Remove") : { ...base, step: "confirm" };
    };
    const next = (): Panel => {
      if (action === "Remove" || action === "Confirm") return remove();
      if (action === "Move" && source.missions) return destination("Move");
      return { ...base, step: "closed" };
    };
    return next();
  },
});
