import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

// A pair mission's two chats (mission/mediator-2, pair.4; the human, 12-21 15:10): wide, the lead's and the doer's side
// by side; narrow, one fills the chat area and a two-part toggle "Lead | Doer" over it picks which.

/** Which chat of a pair fills a narrow chat area, by mission ("<project>/<slug>"); none kept: the lead's. */
export const pairSide = data<Readonly<Record<string, "lead" | "doer">>>({
  label: "chats.pairSide",
  initial: {},
});

/**
 * What the human last saw of each chat of a pair, by agent id: its change time then. A side's agent changed since (a
 * new message, or a new state) while the other side filled the area: that side of the toggle is in medium weight.
 */
export const pairSeen = data<Readonly<Record<string, string>>>({
  label: "chats.pairSeen",
  initial: {},
});

/** Shows one chat of a pair, and keeps what the human saw of each agent until now (by id: its change time). */
export const seePair = operation({
  label: "chats.seePair",
  input: z.object({
    key: z.string(),
    side: z.enum(["lead", "doer"]),
    seen: z.record(z.string(), z.string()),
  }),
  depends: { side: pairSide.controller, seen: pairSeen.controller },
  run: ({ side, seen }, { input }) => {
    side.update((all) => ({ ...all, [input.key]: input.side }));
    seen.update((all) => ({ ...all, ...input.seen }));
    return input.side;
  },
});
