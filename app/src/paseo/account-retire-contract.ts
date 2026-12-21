import { z } from "zod/mini";

// Accounts > Hand-over (docs/research/horrible-account/ux.md 5.5): pause or remove an account on a server. Its work
// moves first (accounts.move); the account changes only when no lead or chat is left on it there.

const id = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/));
const server = z.string().check(z.minLength(1));

/**
 * Pause (turn off) or remove one profile on one server. wipe: also delete its login folder, with the human's own tick:
 * only when removed, and only on this server.
 */
export const retireAsk = z.object({
  server,
  id,
  mode: z.enum(["pause", "remove"]),
  wipe: z.boolean(),
});

export type RetireAsk = z.infer<typeof retireAsk>;

/**
 * done (said: what changed), refused (why: work is left on it, busy, not allowed), failed (the change did not take),
 * unknown (Paseo's answer did not come and the read again failed: ask again to see).
 */
export type AccountRetired =
  | { kind: "done"; said: string }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string }
  | { kind: "unknown"; why: string };
