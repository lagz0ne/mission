// roleStarts belongs to the machine config. The page and both starters look up the ledger key after nameStep.
import { reviewerOf, type ReviewerWord } from "./provider-mode.ts";

export type StartRole = "lead" | "doer" | "reviewer";
export type StartRows = Partial<Record<StartRole, ReviewerWord>>;
export interface RoleStarts { machine?: StartRows; projects?: Record<string, StartRows>; missions?: Record<string, StartRows> }
export interface StartProfile {
  id: string;
  models: readonly { id: string; names?: readonly string[]; thinkingOptions?: readonly { id: string }[]; efforts?: readonly string[] }[];
  modes?: readonly { id: string }[];
  base?: string;
}
export interface RoleRead {
  source: "mission" | "project" | "machine";
  key: string;
  row: ReviewerWord | null;
  problems: string[];
}

const own = (o: unknown, k: string): unknown =>
  o !== null && typeof o === "object" && Object.hasOwn(o, k) ? Reflect.get(o, k) : undefined;

const scopes = (config: unknown, key: string) => {
  const starts = own(config, "roleStarts"), project = key.split("/")[0] ?? "";
  return [
    ["mission", key, own(own(starts, "missions"), key)],
    ["project", project, own(own(starts, "projects"), project)],
    ["machine", "", own(starts, "machine")],
  ] as const;
};

/** The model word of the row that wins for this role, as written, also when the row is broken; "" for none. */
export function rowModel(config: unknown, key: string, role: StartRole): string {
  for (const [, , rows] of scopes(config, key)) {
    const raw = own(rows, role);
    if (raw === undefined) continue;
    const model = own(raw, "model");
    return typeof model === "string" ? model : "";
  }
  return "";
}

/** Keep bad rows visible for repair. No catalogue means a structural read, null means the catalogue failed.
 * A present but broken row wins its scope too: report it and fall back to the old start policy. */
export function roleStart(config: unknown, key: string, role: StartRole, profiles?: readonly StartProfile[] | null): RoleRead | null {
  for (const [source, at, rows] of scopes(config, key)) {
    const raw = own(rows, role);
    if (raw === undefined) continue;
    const row = reviewerOf(raw).reviewer ?? null, problems: string[] = [];
    if (!row) problems.push("expected login/model");
    else {
      for (const field of ["mode", "effort"] as const) {
        const v = own(raw, field);
        if (v !== undefined && (typeof v !== "string" || !/^\S+$/.test(v))) problems.push("invalid " + field);
      }
      const split = row.model.indexOf("/"), login = row.model.slice(0, split), model = row.model.slice(split + 1);
      if (own(own(config, "doerOnly"), login) !== undefined) problems.push(login + " requires an explicit doer model");
      if (profiles === null) problems.push("login list unavailable");
      else if (profiles) {
        const p = profiles.find((v) => v.id === login);
        const m = p?.models.find((v) => v.id === model || v.names?.includes(model));
        if (!p) problems.push(login + " is unavailable");
        else if (!m) problems.push(login + " does not offer " + model);
        else {
          const efforts = m.efforts ?? m.thinkingOptions?.map((v) => v.id);
          if (row.effort && efforts?.length && !efforts.includes(row.effort)) problems.push("unsupported effort " + row.effort);
          const mode = row.mode === "auto" && (p.base ?? p.id) === "codex" ? "auto-review" : row.mode;
          if (mode && p.modes && !p.modes.some((v) => v.id === mode)) problems.push("unsupported mode " + mode);
        }
      }
    }
    return { source, key: at, row, problems };
  }
  return null;
}

/** Only for a configured role. Keep stdout (the new id) usable by scripts. */
export function startSays(role: StartRole, why: string, provider?: string): string {
  return role + ": " + (why ? why + (provider ? " " : "") : "") + (provider ? "Starting on " + provider + "." : "");
}
