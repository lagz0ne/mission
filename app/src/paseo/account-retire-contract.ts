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

/**
 * Archive these chats of one profile on one server (Paseo's own archive: Unarchive brings one back). keep: its chats
 * that stay or move, so a chat that is in neither list came since the human saw them.
 */
export const archiveAsk = z.object({
  server,
  from: id,
  agents: z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.maxLength(1000)),
  keep: z.array(z.string()),
});

export type ArchiveAsk = z.infer<typeof archiveAsk>;

/** One chat's archive: archived, or failed (why: it began to work, it left the account, Paseo refused). */
export type ArchiveLine = { id: string; name: string; state: "archived" | "failed"; why: string };

/** Each chat's line, or why none was archived: refused (busy, a new chat came), or failed (the server). */
export type AccountArchived =
  | { kind: "archived"; lines: ArchiveLine[] }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string };
