import { continuesTimelineTurn, isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";
import { data, operation, resource } from "@tinkered/core";

import type { Line } from "./feed";
import { peerCalls, peerOf } from "./peer";

/** Only a whole first line of the agent's reply is a mark. Keep it in the feed for classification. */
export const quietMark = /^<!-- quiet -->[ \t]*(?:\r?\n|$)/;

// Err on the side of showing requests, including those written as instructions without a question mark.
const question =
  /[?？؟]|\b(?:please|you must|can you|could you|will you|would you|needs? (?:your|human)|waiting for you|waiting for your|(?:what|who|where|why|when|how|which) .{0,100}(?:should|can|would))\b/i;

const action =
  /\b(?:(?:permission|approval|action|input|decision|confirmation) (?:needed|required)|confirm|choose|select|decide|approve|reply|answer|blocked|failed|failure|error)\b/i;

const markup =
  /[\x60|<>[\]]|(?:^|\n)(?: {4}|\t| *(?:[-+*]|\d+[.)]|#+)\s| *~~~)|(?:https?:\/\/|www\.|\b[\w.-]+\.[a-z]{2,}\b)/i;

type Fact = { peer: boolean; safe: boolean; wait?: string };
type Turn = { first: number; last: number; wait: string; safe: boolean; replied: boolean };

/** A decision on a completed line is reusable across later chunks and history pages. */
export const quietRules = resource({
  label: "paseo.chat.quiet.rules",
  depends: { peers: peerOf },
  factory: ({ peers }) => {
    const known = new WeakMap<Line, Fact>();
    const self = {
      read: (item: Line["item"]): Fact => {
        if (item.type !== "assistant_message") return self.other(item);
        const text = item.text;
        const body = text.replace(quietMark, "").trimEnd();
        const wait = /(?:^|\n)(WAITING:[^\n]*)$/.exec(body)?.[1] ?? "";
        const words = body.slice(0, body.length - wait.length).trimEnd();

        const short = words.length <= 120 && !/\n\s*\n/.test(words);
        const plain =
          ![question, action].some((pattern) => pattern.test(body)) && !markup.test(words);
        return { peer: false, wait, safe: plain && (short || quietMark.test(text)) };
      },
      peer: (item: Line["item"]): Fact => {
        const from = peers.of(item);
        if (!from) return { peer: false, safe: false };
        const mail = /^(\d+) notes?$/.exec(from.kind);
        if (mail && (Number(mail[1]) !== from.notes.length || from.notes.some((n) => !n.meta))) {
          return { peer: false, safe: false };
        }

        const safe =
          /^(?:message|finished|closed|coordination|\d+ notes?)$/.test(from.kind) &&
          from.notes.every(
            (n) =>
              !/human|--ask/.test(n.meta) &&
              !question.test(n.text) &&
              !action.test(n.text) &&
              !/WAITING:\s*human\b/i.test(n.text),
          );
        return { peer: true, safe };
      },
      tool: (item: Extract<Line["item"], { type: "tool_call" }>): Fact => {
        const no = { peer: false, safe: false };
        if (item.status !== "completed" || item.error) return no;
        if (peerCalls.has(item.name)) return self.peer(item);
        if (/ask|permission|request.user.input|send.message.to.user|approval/i.test(item.name)) {
          return no;
        }

        const detail = item.detail;
        if (detail.type === "shell" && detail.exitCode) return no;
        return {
          peer: false,
          safe: !["sub_agent", "plan", "worktree_setup"].includes(detail.type),
        };
      },
      other: (item: Line["item"]): Fact => {
        if (item.type === "tool_call") return self.tool(item);
        if (item.type === "user_message" && !item.images?.length) return self.peer(item);
        return { peer: false, safe: item.type === "reasoning" };
      },
      fact: (line: Line) => {
        if (line.unsafe || line.phase !== "complete") return { peer: false, safe: false };
        const fact = known.get(line) ?? self.read(line.item);
        known.set(line, fact);
        return fact;
      },
      turns: (all: readonly Line[], cards?: ReadonlySet<string>) => {
        const folded: [number, number][] = [];
        let prior = "";
        let turn: Turn | undefined;
        let before: Line | undefined;
        // A canonical turn id keeps a steer in its original turn. Older histories use prompt boundaries.
        const starts = (line: Line) =>
          !before ||
          before.ended ||
          !continuesTimelineTurn(before.turn, line.turn, isTimelineTurnTrigger(line.item));
        const accept = (line: Line, fact: Fact) => {
          if (!fact.safe || (line.item.type === "tool_call" && cards?.has(line.item.callId))) {
            return false;
          }
          return !/^WAITING:\s*human\b/i.test(fact.wait ?? "") || fact.wait === prior;
        };
        const finish = () => {
          if (!turn) return;
          if (turn.safe && turn.replied) folded.push([turn.first, turn.last]);
          prior = turn.wait;
        };

        for (const line of all) {
          const fact: Fact = self.fact(line);
          if (!turn || starts(line)) {
            finish();
            turn = { first: line.at, last: line.at, safe: fact.peer, wait: "", replied: false };
          }

          turn.last = line.at;
          turn.safe &&= accept(line, fact);
          if (fact.wait !== undefined) {
            turn.wait = fact.wait;
            turn.replied = true;
          }

          before = line;
        }
        if (before?.ended) finish();
        return folded;
      },
    };
    return self;
  },
});

/** Lazy mounting keeps a closed run out of the DOM, including its tools and plugin frames. */
export const openedQuiet = data({
  label: "paseo.chat.quiet.open",
  mode: "keyed",
  key: (one: { agent: string; id: string }) => one,
});

export const foldQuiet = operation({
  label: "paseo.chat.quiet.fold",
  depends: { opened: openedQuiet.controller },
  run: ({ opened }, { input }: { input: { agent: string; id: string; open: boolean } }) => {
    const { agent, id, open } = input;
    if (open) opened.set({ agent, id });
    else opened.delete({ agent, id });
    return open;
  },
});
