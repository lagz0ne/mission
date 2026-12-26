import { resource } from "@tinkered/core";

import type { Patch, RoleBook, RoleRow } from "./roles-contract";

export type Option = { id: string; label?: string };
export type Field = { value: string; options: readonly Option[]; valid: boolean; why: string };

/** One set of choices for the form and the save guard. A missing catalogue never grants permission. */
export const roleOptions = resource({
  label: "roles.options",
  factory: () => (book: RoleBook, row: RoleRow, patch: Patch) => {
    const profile = book.profiles.find((p) => p.id === row.provider);
    const model = patch.model ?? row.model;
    const select = (key: keyof Patch, value: string, options: readonly Option[]): Field => ({
      value,
      options,
      valid: !options.length || options.some((option) => option.id === value),
      why: row.fixed[key] ?? (options.length ? "" : "Unavailable"),
    });
    const models = () => {
      const own = profile?.models ?? [];
      if (row.role === "doer") return own;
      return own.filter((m) =>
        book.rolling.every((id) =>
          book.profiles.find((p) => p.id === id)?.models.some((item) => item.id === m.id),
        ),
      );
    };

    const permission = () => {
      const modes = profile?.modes ?? [];
      if (row.role === "doer") return modes.filter((m) => book.cap.includes(m.id));
      return modes.filter((m) => profile?.base !== "codex" || m.id !== "auto");
    };
    const options = profile?.models.find((m) => m.id === model)?.thinkingOptions ?? [];
    const level = patch.effort ?? row.effort;
    const effort = (): Field => {
      const pinned =
        row.role !== "doer" && (!model || profile?.model === model) && profile?.thinkingOptionId;
      if (pinned) return { value: pinned, options: [], valid: true, why: "Set by profile" };

      return select("effort", level, options);
    };
    return {
      model: select("model", model, models()),
      effort: effort(),
      mode: select("mode", patch.mode ?? row.mode, permission()),
    };
  },
});
