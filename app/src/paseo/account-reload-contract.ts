import { z } from "zod/mini";

// An account changed (a new token, a sign-in): the chats loaded before that still run on the old login until each is
// reloaded (account-reload.server.ts).

/** One profile on one server. */
export const reloadAsk = z.object({
  server: z.string().check(z.minLength(1)),
  provider: z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)),
});

export type ReloadAsk = z.infer<typeof reloadAsk>;

/** A chat that still runs on the old login; rest: no turn and no job of it runs, so a reload stops nothing. */
export type OldChat = { id: string; name: string; rest: boolean };

export type OldPlace = ReloadAsk & { chats: OldChat[] };

/** The old chats of each account that changed; signing: a sign-in still runs; silent: the servers that did not answer. */
export type OldRead =
  | { kind: "read"; places: OldPlace[]; signing: boolean; silent: string[] }
  | { kind: "failed"; error: string };

/** What a reload did: the chats that did not reload, each with why. */
export type Reloaded =
  | { kind: "done"; failed: { name: string; why: string }[] }
  | { kind: "refused"; why: string };
