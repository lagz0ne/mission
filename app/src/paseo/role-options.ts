import { providerFamily } from "@repo/shared/provider-mode.ts";
import { chatEffort, listedModel } from "@repo/shared/role-defaults.ts";
import { resource } from "@tinkered/core";

import { permissions } from "./permission-rule";
import type { Patch, Profile, RoleBook, RoleRow } from "./roles-contract";

export type Option = { id: string; label?: string };

export type Field = {
  value: string;
  options: readonly Option[];
  valid: boolean;
  why: string;
  mixed: boolean;
  summary?: string;
};

export const names = { reporter: "Project manager", lead: "Mission lead", doer: "Doer" };

type Value = {
  value: string;
  options: readonly Option[];
  valid: boolean;
  pinned?: boolean;
  /** The start does not go to this account. */
  skip?: boolean;
};

/** Resolve on the account that actually starts the role. Only leads and project chats use daemon defaults. */
const start = resource({
  label: "roles.start",
  depends: { permissions },
  factory:
    ({ permissions }) =>
    (book: RoleBook, row: RoleRow, patch: Patch, profile: Profile | undefined) => {
      const doer = row.role === "doer";
      const wanted = patch.model ?? row.model;
      const model = wanted || (doer ? "" : (profile?.model ?? ""));
      const models = profile?.models ?? [];
      const profileEffort = () =>
        !doer && (!wanted || wanted === profile?.model) && profile?.thinkingOptionId;

      // What a start on this account would ask for, and the model it would ask it of.
      const roleStart = () => {
        const pinned = profileEffort();
        const on = models.find((m) => m.id === model);
        return { value: pinned || patch.effort || row.effort, on, pinned: !!pinned, skip: false };
      };
      // The chat's words, a saved pick before the file's.
      const chatWords = (chat: NonNullable<RoleRow["chat"]>) => ({
        provider: row.provider,
        model: patch.model ?? row.model,
        effort: patch.effort ?? row.effort,
        mode: patch.mode ?? row.mode,
        leadNamed: chat.leadNamed,
        named: chat.named || !!patch.effort,
        own: chat.own || !!(patch.model || patch.mode),
      });
      const leadWords = () => {
        const lead = book.rows.find((r) => r.role === "lead");
        return {
          lead: lead ? [lead.provider, lead.model].filter(Boolean).join("/") : row.provider,
          leadMode: lead?.mode ?? row.mode,
        };
      };
      // The project chat: by the rules of its start.
      const chatStart = (chat: NonNullable<RoleRow["chat"]>, account: Profile) => {
        const words = { ...chatWords(chat), ...leadWords() };

        const bases = Object.fromEntries(book.profiles.map((p) => [p.id, p.base]));
        const got = chatEffort(words, account, bases);
        if (!got) return { ...roleStart(), skip: true };

        const on = listedModel(models, got.model);
        return { value: got.effort, on, pinned: got.profiled, skip: false };
      };
      const effort = (): Value => {
        const start = row.chat && profile ? chatStart(row.chat, profile) : roleStart();
        const levels = start.on?.thinkingOptions ?? [];
        const valid = !start.value || !levels.length || levels.some((o) => o.id === start.value);
        return {
          value: start.value,
          options: levels,
          valid,
          pinned: start.pinned,
          skip: start.skip,
        };
      };
      const selectedMode = () => {
        const automatic = row.automatic ?? row.mode === "auto";
        const base = profile?.base ?? row.provider;
        const saved = automatic ? undefined : row.mode;
        // Mission resolves automatic review itself, even before the profile lists its modes.
        return permissions.resolve(base, [], patch.mode || saved) || row.mode;
      };
      const permission = () => {
        const mode = selectedMode();
        const allowed = (m: Option) =>
          (!doer || book.cap.includes(m.id)) && (profile?.base !== "codex" || m.id !== "auto");
        const options = (profile?.modes ?? [])
          .filter(allowed)
          .map((o) =>
            o.id === "auto-review"
              ? { ...o, label: "Auto review" }
              : o.id === "auto"
                ? { ...o, label: "Auto" }
                : o,
          );
        return { value: mode, options, valid: options.some((o) => o.id === mode) };
      };

      const selected = (): Value => ({
        value: model,
        options: models,
        valid: !!profile && (!model || models.some((m) => m.id === model)),
      });
      return { model: selected(), effort: effort(), mode: permission() };
    },
});

/** Fallback starts have their own defaults. Only the primary accounts constrain these choices. */
export const roleRotation = resource({
  label: "roles.rotation",
  factory: () => (book: Pick<RoleBook, "rolling" | "profiles" | "strategy">, provider: string) => {
    const strategy = book.strategy?.fallback ?? "configured";
    const rolling = book.rolling;
    if (strategy === "configured") return { rolling, otherTool: false };

    const bases = Object.fromEntries(book.profiles.map((p) => [p.id, p.base]));
    const tool = providerFamily(provider, bases);
    const same = rolling.filter((id) => tool !== null && providerFamily(id, bases) === tool);
    const first = strategy === "same-family-first";
    return {
      rolling: first && !same.length ? rolling : same,
      otherTool: first && same.length < rolling.length,
    };
  },
});

export const startAccounts = resource({
  label: "roles.accounts",
  depends: { roleRotation },
  factory:
    ({ roleRotation }) =>
    (book: RoleBook, row: RoleRow) => {
      if (row.role === "doer") return [row.provider];
      // the project chat passes by a login that is switched off, as its start does
      const here = (id: string) => !row.chat || !book.on || book.on.includes(id);
      const { rolling } = roleRotation(
        { ...book, rolling: book.rolling.filter(here) },
        row.provider,
      );
      return rolling.length ? rolling : [row.provider];
    },
});

/** Show what every start gets. An edit must count on every account that can be picked. */
export const roleOptions = resource({
  label: "roles.options",
  depends: { start, startAccounts },
  factory:
    ({ start, startAccounts }) =>
    (book: RoleBook, row: RoleRow, patch: Patch) => {
      const lock = book.strategy?.unknown?.length ? "Unknown token strategy" : "";
      const providers = startAccounts(book, row);
      const on = (id: string) =>
        start(
          book,
          row,
          patch,
          book.profiles.find((p) => p.id === id),
        );
      const rolled = providers.map(on);
      // where the chat's start takes none of them, it goes to its own word's login
      const starts = rolled.every((s) => s.effort.skip) ? [on(row.provider)] : rolled;

      // the accounts a start goes to; where it goes to none of them, all
      const values = (key: keyof (typeof starts)[number]): Value[] => {
        const every: Value[] = starts.map((s) => s[key]);
        const picked = every.filter((v) => !v.skip);
        return picked.length ? picked : every;
      };
      const field = (key: keyof (typeof starts)[number]): Field => {
        const all = values(key);
        const first = all[0];
        if (!first) throw Error("Missing account");

        const mixed = all.some((v) => v.value !== first.value);
        const options = first.options.filter((o) =>
          all.every((v) => v.options.some((x) => x.id === o.id)),
        );
        const valid = all.every((v) => v.valid);

        const unavailable = all.length > 1 ? "No shared choice" : "Unavailable";
        const why = all.some((v) => v.pinned)
          ? "Set by profile"
          : (row.fixed[key] ?? (options.length ? "" : unavailable));
        const summary = () => (key === "mode" && mixed ? "Auto / Auto review" : undefined);
        return {
          summary: summary(),
          value: mixed ? "" : first.value,
          options,
          valid,
          why: lock || why,
          mixed,
        };
      };
      return { model: field("model"), effort: field("effort"), mode: field("mode") };
    },
});

/** Only fields the command still shares can change another role. */
export const roleImpact = resource({
  label: "roles.impact",
  depends: { roleOptions },
  factory:
    ({ roleOptions }) =>
    (book: RoleBook, row: RoleRow, patch: Patch) => {
      const affected: Partial<Record<keyof Patch, string>> = {};
      const keep = patch.model && patch.model !== row.model ? row.keep : undefined;
      const result = { affected, blocked: "", keep };
      if (row.role !== "lead") return result;

      const changes = (other: RoleRow, keys: (keyof Patch)[]) => {
        const inherited: Patch = {};
        for (const key of keys) {
          if (other.fixed[key] && patch[key]) inherited[key] = patch[key];
        }
        return inherited;
      };
      const check = (other: RoleRow, keys: (keyof Patch)[]) => {
        const inherited = changes(other, keys);
        if (!Object.keys(inherited).length) return;
        const before = roleOptions(book, other, {});
        const after = roleOptions(book, other, inherited);

        for (const key of keys) {
          if (inherited[key] && (before[key].mixed || before[key].value !== after[key].value)) {
            affected[key] = names[other.role];
          }
        }
        if (Object.values(after).some((field) => !field.valid)) result.blocked = names[other.role];
      };
      for (const other of book.rows) {
        if (other.role === "reporter") check(other, ["model", "mode"]);
        if (other.role === "doer") check(other, ["effort"]);
      }
      return result;
    },
});
