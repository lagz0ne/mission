import type { RotationStrategy } from "@repo/shared/rotation-strategy.ts";
import { z } from "zod/mini";

import type { AccountEntry } from "./account-contract";

export const roles = ["reporter", "lead", "doer"] as const;
export type Role = (typeof roles)[number];
const option = z.string().check(z.minLength(1));

export const roleChange = z.object({
  role: z.enum(roles),
  was: z.string(),
  patch: z.strictObject({
    model: z.optional(option),
    effort: z.optional(option),
    mode: z.optional(option),
  }),
});

export type RoleChange = z.infer<typeof roleChange>;
export type Patch = RoleChange["patch"];

export type RoleRow = {
  role: Role;
  provider: string;
  model: string;
  effort: string;
  mode: string;
  automatic?: boolean;
  /** The project chat only. named: the config or the environment names its effort; own: it has a model or mode word;
   *  leadNamed: the environment names the lead. */
  chat?: { named?: boolean; own?: boolean; leadNamed?: true };
  /** Missing entries a change of lead engine would make explicit. */
  keep?: ("reporter" | "doer")[];
  fixed: Partial<Record<keyof Patch, string>>;
  was: string;
};

export type Profile = Pick<
  AccountEntry,
  "id" | "base" | "label" | "models" | "modes" | "model" | "thinkingOptionId" | "status"
>;

export type RoleBook = {
  rows: RoleRow[];
  profiles: Profile[];
  cap: string[];
  rolling: string[];
  /** The logins that are switched on, ready or not; a start picks no other. */
  on?: string[];
  strategy?: RotationStrategy;
  fallback?: string[];
  /** The file names a provider that is for doers only for other work: which, in words. */
  wrong?: string;
};
