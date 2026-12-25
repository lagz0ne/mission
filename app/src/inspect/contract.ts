import { data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

import { copyLine, copyView } from "./copy-contract";

// Inspection of a live tab, asked from the server: the reverse of a call. The server writes an ask in a cell the tabs
// read live (as the board's missions); the tab it names (or every tab, "*") answers with a call. Read only: what the
// tab holds, never code to run. The operator asks on the server's own machine (inspect.server.ts).

/**
 * What a tab can be asked. Reads: its storage, its service worker, its scope's cells, its React tree, where it is, how
 * much memory it holds, what is on its screen, how one element looks, its errors, the facts that go with a picture
 * (facts.ts), a copy of its view (copy.ts), which the server draws as a picture. Acts, one tab at a time: click, type, scroll, go to a path, a key, reload. A fixed
 * list: the tab runs no code it is sent.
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
  "facts",
  "copy",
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

/** A picture of a copy, a PNG in base64; or why there is none, in plain words. */
export const drawn = z.union([
  z.object({ kind: z.literal("drawn"), png: z.string() }),
  z.object({ kind: z.literal("none"), why: z.string() }),
]);

export type Drawn = z.infer<typeof drawn>;

/** What names a copy to draw: its id, how many pieces it has, and the view it was written from. */
export const copyAsk = z.object({ copy: z.string(), pieces: z.number(), view: copyView });

/**
 * A tab's answer to an ask: what it found. `late`: the server stopped waiting for it. A piece of a copy of its view
 * (copy.ts); full: the server keeps no more. The picture of that copy, drawn on the server (draw.server.ts).
 */
export const inspectApi = rpc({
  "inspect.piece": {
    input: z.object({
      copy: z.string().check(z.minLength(8), z.maxLength(64)),
      at: z.number().check(z.gte(0), z.lte(5000)),
      lines: z.array(copyLine).check(z.maxLength(30_000)),
    }),
    output: z.object({ kind: z.enum(["taken", "full"]) }),
  },
  "inspect.draw": { input: copyAsk, output: drawn },
  "inspect.answer": {
    input: z.object({ tab: z.string(), id: z.string(), body: z.unknown() }),
    output: z.union([z.object({ kind: z.literal("taken") }), z.object({ kind: z.literal("late") })]),
  },
});
