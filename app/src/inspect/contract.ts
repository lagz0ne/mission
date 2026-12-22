import { data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

// Inspection of a live tab, asked from the server: the reverse of a call. The server writes an ask in a cell the tabs
// read live (as the board's missions); the tab it names (or every tab, "*") answers with a call. Read only: what the
// tab holds, never code to run. The operator asks on the server's own machine (inspect.server.ts).

/**
 * What a tab can be asked. Reads: its storage, its service worker, its scope's cells, its React tree, where it is, how
 * much memory it holds, what is on its screen, how one element looks, its errors, a picture. Acts, one tab at a time:
 * click, type, scroll, go to a path, a key, reload. A fixed list: the tab runs no code it is sent.
 */
export const what = z.enum([
  "storage",
  "worker",
  "scope",
  "react",
  "where",
  "memory",
  "screen",
  "look",
  "errors",
  "picture",
  "click",
  "type",
  "scroll",
  "go",
  "key",
  "reload",
]);

/** The asks that change the tab: one named tab only, never every tab. */
export const acts: ReadonlySet<string> = new Set([
  "click",
  "type",
  "scroll",
  "go",
  "key",
  "reload",
]);

/**
 * One ask: to one tab by its id, or "*" to every tab; `filter` narrows it (a key, a label, a component's name, a CSS
 * selector, a path); `text` is what an act types or presses.
 */
export const ask = z.object({
  tab: z.string().check(z.minLength(1)),
  id: z.string().check(z.minLength(1)),
  what,
  filter: z.string(),
  text: z._default(z.string(), ""),
});

export type Ask = z.infer<typeof ask>;

/** The asks waiting for an answer; the server writes them and takes each one back once it is answered. */
export const asks = data({
  label: "inspect.asks",
  mode: "keyed",
  parse: ask,
  key: (one: Ask) => ({ tab: one.tab, id: one.id }),
});

/** The asks, live in each tab that reads them. */
export const inspectLive = remoteData({ inspectAsks: asks });

/** A tab's answer to an ask: what it found. `late`: the server stopped waiting for it. */
export const inspectApi = rpc({
  "inspect.answer": {
    input: z.object({ tab: z.string(), id: z.string(), body: z.unknown() }),
    output: z.union([z.object({ kind: z.literal("taken") }), z.object({ kind: z.literal("late") })]),
  },
});
