import { z } from "zod/mini";

export type Defaults = { model?: string; thinkingOptionId?: string };

export type AccountEntry = Defaults & {
  id: string;
  label: string;
  base: string;
  enabled: boolean;
  status: string;
  leads: { id: string; name: string; background: boolean }[];
  models: { id: string; label?: string; thinkingOptions?: { id: string }[] }[];
  /** Providers sharing a credential folder are distinct routes to the same login. */
  shared: string[];
};

export type ModelAccount = { id: string; label: string; ready: boolean; main: boolean };
/** One model, with each account that serves it (Engines > Models). */
export type ModelRow = { id: string; label: string; accounts: ModelAccount[] };

export type AccountBook = { server: string; entries: AccountEntry[]; models?: ModelRow[] };
const id = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/));
const target = { server: id, id };

export const accountRequest = z.discriminatedUnion("action", [
  z.object({ ...target, action: z.literal("enable") }),
  z.object({ ...target, action: z.literal("check") }),
  z.object({
    ...target,
    action: z.literal("disable"),
    replacement: z.string(),
    leads: z.array(z.string()),
  }),
  z.object({ ...target, action: z.literal("defaults"), model: z.string(), thinking: z.string() }),
]);

export type AccountRequest = z.infer<typeof accountRequest>;
export type AccountResult = { ok: boolean; message: string };

export const pairing = z.object({
  id,
  attempt: z.string(),
  action: z.enum(["start", "poll", "cancel"]),
});

export type Pairing = {
  phase: "waiting" | "finished" | "failed";
  message: string;
  attempt?: string;
  url?: string;
  code?: string;
};
