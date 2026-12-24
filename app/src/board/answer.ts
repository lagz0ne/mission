import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { say } from "@/paseo/feed";

import { type AskOf, unsent } from "./answered";
import { board } from "./index";
import { askKey } from "./list";

// The human's answer to an ask: kept on the leg first, so it lasts; then told to the lead, if one runs.

const missions = board.live.missions.where({});

/**
 * Holds an ask open in this tab, as its leg asked, with no error; says whether an earlier send held it. Before the note
 * goes: the ledger then says answered, and may move the leg.
 */
const holdAsk = operation({
  label: "board.answer.hold",
  depends: { unsent: unsent.controller, keyOf: askKey, missions },
  run: ({ unsent, keyOf, missions }, { input }: { input: AskOf }) => {
    const key = keyOf(input);
    const before = unsent.get().find((one) => one.key === key);
    const now = missions
      .get()
      .flatMap((one) => one.legs.filter((leg) => keyOf({ ...one, ...leg }) === key))
      .find((leg) => leg.state === "ask");

    const held = { key, asked: now ?? before?.asked };
    unsent.update((all) => [...all.filter((one) => one.key !== key), held]);
    return !!before;
  },
});

/**
 * Keeps the answer on its leg as `mission note` would, then sends it to the mission's lead (`agent`,
 * "" for none) as `mission send` would. With no lead it stays on the leg for the next one.
 */
export const answer = operation({
  label: "board.answer",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    leg: z.string(),
    since: z.string(),
    text: z.string(),
    agent: z.string(),
  }),
  depends: {
    note: board.api["ask.answer"],
    say,
    unsent: unsent.controller,
    keyOf: askKey,
    hold: holdAsk,
  },
  run: async ({ note, say, unsent, keyOf, hold }, { input }) => {
    const { agent, since: _since, ...ask } = input;
    // answered once it reached where it goes: the leg for the next lead, or the lead; until then this tab keeps it
    // open, and a send that failed keeps its box and why
    const key = keyOf(input);
    const again = hold.run({ input });
    const kept = await note.run({ input: ask });
    // refused, it is as it was: open here only when an earlier send failed
    if (kept.kind === "refused" && again) return kept;

    if (kept.kind === "refused" || agent === "") {
      unsent.update((all) => all.filter((one) => one.key !== key));
      return kept;
    }

    // the words the lead reads: the leg it answers, and that the ledger has it already
    const text = `Answer to ask ${input.leg} (on the leg as a human: note): ${input.text.trim()}`;
    // Pictures beside the chat draft belong to that draft, even when this answer goes to the same lead.
    const sent = await say.run({ input: { agent, text, images: [] } });
    if (sent.kind === "failed") {
      unsent.update((all) => all.map((one) => (one.key === key ? { ...one, failed: sent } : one)));
      return sent;
    }

    unsent.update((all) => all.filter((one) => one.key !== key));
    return { kind: "sent" } as const;
  },
});
