import { data } from "@tinkered/core";

import type { Picture } from "./feed";

// The messages the human sent that are not yet lines of their chat, in the tab's scope: the chat shows each at once,
// in its place and look, until its line comes and takes that place (sending.ts sends them; feed.ts lands them).

/**
 * Where a message stands until its line is in the chat: waiting (behind one sent before it, or about to go), sending
 * (on its way to the daemon), sent (the daemon took it), queued (the daemon took it for after the running turn),
 * unsent (surely not sent), unclear (maybe sent: the human looks before sending it again).
 */
export type Stand = "waiting" | "sending" | "sent" | "queued" | "unsent" | "unclear";

/** A message on its way, by its agent and id. */
export type Outgoing = {
  agent: string;
  /** the id the daemon gets for it (humanMessageId): its line comes back with it */
  id: string;
  /** the order the human sent in: a message to an agent goes once all before it went */
  at: number;
  stand: Stand;
  /** sent after the running turn (Ctrl+Enter), as Paseo queues it */
  queue: boolean;
  /** a plugin's slash command: no line comes, so it shows only if it fails */
  command: boolean;
  error: string;
  /** its line is in the chat: that line shows it from now on */
  landed: boolean;
  /** whether it steers a running turn, fixed at its first try: a retry asks the daemon the same */
  steer?: boolean;
  /** when the daemon took it, by the tab's clock; 0: not yet */
  took: number;
  /** the words and pictures, behind a reader, so an inspection of the cell does not print them */
  body: () => { text: string; images: readonly Picture[] };
};

/** The words in a chat's box, and how many pictures are still being read for it. */
export type Draft = { text: string; reading?: number };

// Keep drafts in the tab's scope across remounts. A reader keeps unsent text out of serialized cell inspections.
export const drafts = data<ReadonlyMap<string, () => Draft>>({
  label: "paseo.chat.drafts",
  initial: new Map(),
});

export const outbox = data({
  label: "paseo.chat.outbox",
  mode: "keyed",
  key: (one: Outgoing) => ({ agent: one.agent, id: one.id }),
});
