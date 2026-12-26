import { z } from "zod/mini";

/** APP_STATE_DIR/cloudflare/keys.json. Only the owner reads this file. Project names are Mission keys. */
export const cloudflarePath = "cloudflare/keys.json";
export const accountId = z.string().check(z.regex(/^[a-f0-9]{32}$/i));
export const cloudToken = z.string().check(z.regex(/^[^\s\p{Cc}]{8,512}$/u));
export const cloudPick = z.object({ keyId: z.uuid(), accountId });
export const projectKey = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/));

const account = z.object({ id: accountId, name: z.string(), domains: z.array(z.string()) });
const key = z.object({
  id: z.uuid(),
  name: z.string(),
  token: cloudToken,
  owned: z.boolean(),
  accountId: z.union([z.literal(""), accountId]),
  accounts: z.array(account),
  works: z.boolean(),
  checked: z.number(),
  expires: z.optional(z.number()),
  attempt: z.number(),
  issue: z.string(),
});

export const cloudflareFile = z.strictObject({
  version: z.literal(1),
  keys: z.array(key),
  projects: z.record(projectKey, cloudPick),
});
export type CloudFile = z.infer<typeof cloudflareFile>;
export type CloudKey = CloudFile["keys"][number];
export type CloudAccount = CloudKey["accounts"][number];
