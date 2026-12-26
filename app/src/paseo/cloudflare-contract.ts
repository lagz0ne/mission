import type { CloudFile, CloudKey } from "@repo/shared/cloudflare.ts";
import { z } from "zod/mini";

export const cloudAsk = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("check"), id: z.string() }),
  z.object({
    action: z.literal("save"),
    id: z.optional(z.string()),
    name: z.string(),
    token: z.string(),
    owned: z.boolean(),
    accountId: z.string(),
  }),
  z.object({
    action: z.literal("pick"),
    project: z.string(),
    pick: z.nullable(z.object({ keyId: z.string(), accountId: z.string() })),
  }),
  z.object({ action: z.literal("remove"), id: z.string(), projects: z.array(z.string()) }),
]);

export type CloudAsk = z.infer<typeof cloudAsk>;

export type CloudRow = Pick<
  CloudKey,
  "id" | "name" | "owned" | "accountId" | "accounts" | "works" | "checked" | "expires" | "issue"
> & {
  /** Only on the save reply. This notice is never written to the key file. */
  lostProjects?: string[];
};

export type CloudBook = { keys: CloudRow[]; projects: CloudFile["projects"]; error: string };
