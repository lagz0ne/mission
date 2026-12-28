import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agentCall } from "./homes";
import { screen } from "./screen";

// Find in a chat, as Paseo's own find does: the daemon searches the agent's whole timeline (its user and agent
// messages, any case) and says where each match is; the chat goes to one at a time, newest first.

/** A chat's find: what it looks for, each match's sequence number (oldest first), and which one shows. */
export type Found = {
  agent: string;
  query: string;
  hits: readonly number[];
  /** The match that shows, an index in `hits`; -1 before a search. */
  at: number;
  state: "open" | "searching" | "done" | "failed";
  error: string;
};

/** Each chat's find while its bar is open. */
export const finds = data({
  label: "paseo.chat.finds",
  mode: "keyed",
  key: (found: Found) => ({ agent: found.agent }),
});

/**
 * A place in another chat that the human goes to: that chat takes it once its lines are in (chat-screen.tsx, Landing).
 * Its number counts only in its `epoch`: Paseo can number a chat anew.
 */
export const landing = data<{ agent: string; seq: number; epoch: string } | null>({
  label: "paseo.chat.landing",
  initial: null,
});

/** What the daemon says of a search: where the matches are (a page of them), and the cursor of the next page. */
const searched = z.custom<{ locations: readonly { seq: number }[]; nextCursor: number | null }>();

/** A search reads at most this many pages of matches: 200 a page. */
const pages = 5;

/** Opens the chat's find bar, or closes it. */
export const toggleFind = operation({
  label: "paseo.chat.find.toggle",
  input: z.object({ agent: z.string() }),
  depends: { finds: finds.controller },
  run: ({ finds }, { input: { agent } }) => {
    if ([...finds.get()].some((one) => one.agent === agent)) {
      finds.delete({ agent });
      return { kind: "closed" } as const;
    }

    finds.set({ agent, query: "", hits: [], at: -1, state: "open", error: "" });
    return { kind: "opened" } as const;
  },
});

/** Searches the agent's timeline for `query`; the newest match shows first. */
export const find = operation({
  label: "paseo.chat.find",
  input: z.object({ agent: z.string(), query: z.string().check(z.minLength(1)) }),
  depends: { call: agentCall, finds: finds.controller },
  run: async ({ call, finds }, { input: { agent, query } }) => {
    const mine: Found = { agent, query, hits: [], at: -1, state: "searching", error: "" };
    finds.set(mine);
    const hits: number[] = [];
    let cursor: number | null | undefined;
    for (let page = 0; page < pages && cursor !== null; page += 1) {
      const answer = await call.run({
        input: {
          agent,
          method: "searchAgentTimeline",
          args: [{ agentId: agent, query, ...(cursor === undefined ? {} : { cursor }) }],
        },
      });
      // a newer search, or the bar closed while the daemon read: this answer is old
      if (finds.of({ agent }).get() !== mine) return { kind: "stale" } as const;

      if (answer.kind === "failed") {
        finds.set({ agent, query, hits: [], at: -1, state: "failed", error: answer.error });
        return answer;
      }

      const read = searched.parse(answer.value);
      hits.push(...read.locations.map((one) => one.seq));
      cursor = read.nextCursor;
    }

    finds.set({ agent, query, hits, at: hits.length - 1, state: "done", error: "" });
    const seq = hits.at(-1);
    return seq === undefined ? ({ kind: "none" } as const) : ({ kind: "found", seq } as const);
  },
});

/** Goes to the match before (`by` -1) or after (1) the one that shows, round at the ends. */
export const step = operation({
  label: "paseo.chat.find.step",
  input: z.object({ agent: z.string(), by: z.union([z.literal(-1), z.literal(1)]) }),
  depends: { finds: finds.controller },
  run: ({ finds }, { input: { agent, by } }) => {
    const found = [...finds.get()].find((one) => one.agent === agent);
    if (!found?.hits.length) return { kind: "none" } as const;

    const at = (found.at + by + found.hits.length) % found.hits.length;
    finds.set({ ...found, at });
    return { kind: "found", seq: found.hits[at] ?? 0 } as const;
  },
});

/** A chat's feed, as far as find needs it: it goes to a match. */
type Jumps = Promise<{ jump: (seq: number, epoch?: string) => Promise<boolean> }>;

/**
 * Find's marks in the page: the match's line scrolls to the middle and its words light up, through the CSS highlight
 * API (no new nodes, nothing draws again). The line is the last one that starts at or before the match.
 */
export const marks = resource({
  label: "paseo.chat.find.marks",
  depends: { screen },
  factory: ({ screen }, { defer }) => {
    // the one highlight find lights: its ranges change; it is the page's while a chat reads it. A browser with no
    // highlight API (Safari before 17.2): the ranges are kept in a plain set, so find still scrolls to its line, with
    // no colour (the whole mission page broke on `new Highlight()` there)
    const can =
      typeof Highlight === "function" && typeof CSS !== "undefined" && "highlights" in CSS;
    const lit = can ? new Highlight() : new Set<Range>();
    if (!(lit instanceof Set)) {
      CSS.highlights.set("find", lit);
      defer(() => void CSS.highlights.delete("find"));
    }

    // each chat's ranges in it: a pair's screen has two chats, each with its own find (pair.4)
    // with the chat they are in: a range of a text that went moves to a parent, so the chat's box says it is gone
    const mine = new Map<string, { chat: Element; ranges: Range[] }>();
    const drop = (agent: string) => {
      for (const range of mine.get(agent)?.ranges ?? []) lit.delete(range);
      mine.delete(agent);
    };

    // the marks of a chat that is gone (another mission's, an old doer's) go with it
    const sweep = () => {
      for (const [gone, { chat }] of mine) {
        if (!chat.isConnected) drop(gone);
      }
    };

    const self = {
      /** the agent's chat's marks, and no other's */
      clear: (agent: string) => drop(agent),

      show: (seq: number, query: string, agent: string, retry = 0) => {
        // in that agent's chat: a pair's screen has two (the lead's and the doer's), each with its own numbers
        // gone (another agent's chat now, or none): no mark
        const chat = document.querySelector(`[data-chat-agent="${CSS.escape(agent)}"]`);
        if (!chat) return;

        // A hit may name any chunk of a merged message. Its nearest preceding line can be a closed run.
        const row = [...chat.querySelectorAll<HTMLElement>("[data-at], [data-quiet]")].findLast(
          (one) => Number(one.dataset.at ?? one.dataset.quiet) <= seq,
        );
        if (!row) return;
        if (row instanceof HTMLDetailsElement && row.hasAttribute("data-quiet")) {
          row.open = true;
          if (retry < 5) screen.frame(() => self.show(seq, query, agent, retry + 1));
          return;
        }

        drop(agent);
        sweep();
        const ranges: Range[] = [];
        mine.set(agent, { chat, ranges });
        self.reveal(row, query, ranges);
      },
      reveal: (row: HTMLElement, query: string, ranges: Range[]) => {
        const steps = row.closest("details[data-steps]");
        if (steps instanceof HTMLDetailsElement) steps.open = true;
        const peer = row.querySelector<HTMLDetailsElement>("details[data-peer]");
        if (peer) peer.open = true;

        row.scrollIntoView({ block: "center" });
        if (query) self.highlight(row, query, ranges);
      },
      highlight: (row: HTMLElement, query: string, ranges: Range[]) => {
        const word = query.toLowerCase();
        const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const text = node.textContent?.toLowerCase() ?? "";
          for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
            const range = new Range();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            lit.add(range);
            ranges.push(range);
          }
        }
      },

      // A find's answer: its match's items in the chat, then, once they have drawn, the mark; no match clears it.
      // With an epoch, a chat that has other numbers now goes nowhere: that number is another message there.
      go: (
        chat: Jumps,
        answer: { kind: string; seq?: number; epoch?: string },
        query: string,
        agent: string,
      ) => {
        if (answer.kind === "stale") return;

        drop(agent);
        const { seq, epoch } = answer;
        if (answer.kind !== "found" || seq === undefined) return;

        void chat
          .then((feed) => feed.jump(seq, epoch))
          .then((there) => {
            if (epoch !== undefined && !there) return;
            screen.frame(() => screen.frame(() => self.show(seq, query, agent)));
          });
      },
    };
    return self;
  },
});
