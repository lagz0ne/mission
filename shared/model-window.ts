// Which usage windows of an account count for an agent. Paseo's reading of a Claude account has, beside "five_hour" and
// "weekly", a weekly window for each model with a limit of its own ("weekly_model_fable"), or for a surface
// ("weekly_surface_…"). Such a window says nothing of the account's other models. Used by src/mission and server.

/** The model families whose limits are told apart. */
export const FAMILIES = ["opus", "sonnet", "haiku", "fable"] as const;

/** The family a model's name (or a window's id) says, "" when none. */
export const familyOf = (name: string | null | undefined): string => FAMILIES.find((f) => (name ?? "").toLowerCase().includes(f)) ?? "";

/** Whether the window counts for an agent on model; no model known: only the account's own windows do. */
export const windowCounts = (id: string, model: string | null | undefined): boolean =>
  !/^weekly_(?:model|surface)_/.test(id) || (id.startsWith("weekly_model_") && familyOf(id) !== "" && familyOf(id) === familyOf(model));
