import { continuesTimelineTurn, isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";
import { topOf } from "@repo/shared/answers.ts";
import { data, operation, resource } from "@tinkered/core";

import type { Line } from "./feed";
import { peerCalls, peerOf } from "./peer";

// Match waitsOn in server/core/hooks.ts. Keep the full line for the consecutive-wait comparison.
const waiting = /^\W*WAITING:\s*(human|jobs|workers)/i;

// Err on the side of showing requests, including those written as instructions without a question mark.
const question =
  /[?？؟]|\b(?:please|you must|can you|could you|will you|would you|do you|did you|are you|have you|shall you|needs? (?:your|human)|waiting for you|waiting for your|(?:what|who|where|why|when|how|which) .{0,100}(?:should|can|would)|(?:should|shall|may|can|do) (?:i|we))\b/i;

const notice =
  /^(?:nothing new|no changes?|nothing to do|no response requested|no reply needed|noted)\b/i;

const refusal = /\b(?:permission|access)\s+(?:(?:was|is|has been)\s+)?(?:denied|refused)\b/i;

const refusalAny =
  /(?=[\s\S]*\b(?:permission|approval|access|request)\b)(?=[\s\S]*\b(?:denied|refused|rejected)\b)/i;

const action =
  /\b(?:(?:permission|approval|action|input|decision|confirmation) (?:needed|required)|confirm|choose|select|decide|approve|reply|answer|blocked|failed|failure|error)\b/i;

// A marked report can discuss failures or include Markdown. Keep direct asks and rendered cards visible.
const ask =
  /(?:^|[.!:]\s+)\s*(?:grant (?:access|permission)|confirm|choose|select|decide|approve|(?:reply|answer)(?=\s+(?:yes|no|with|the|this|to|me)\b|[.!]?$)|ask|pick)\b|\b(?:permission|approval|action|input|decision|confirmation) (?:needed|required)\b/im;

// To sign in is the human's to do, so it counts anywhere in the words, not only where a sentence starts, also
// with a word or two between ("sign back in"). An agent's word on its own sign-in ("I can now sign in") is a report.
const signIn =
  /(?<!\bI (?:(?:can|could|did|will) )?(?:(?:now|also|again|already) )?)\b(?:sign|log)(?:\s+[a-z]{1,8}){0,2}?\s+in(?:to)?\b/i;

const card = /(?:^|\n)\s*(?:\x60{3,}|~{3,})\s*(?:ui|app)\b/i;

// What is for the human. Every place that calls a text safe, short or quiet holds it against this whole list; a
// place may add to it.
const need = [question, ask, signIn, refusal, card];

// A peer can forward a reporter or a whole mailbox, including inside a Paseo wrapper.
// Only sender metadata matters here. The words of requests to other agents are not requests to the reader.
const forwarded =
  /From the reporter of \S+ \(the human's word\):|Mailbox: \d+ notes? \([^)]*\b[1-9]\d* human\b|\d+ (?:min|h \d+ min) ago, human:|<paseo-message\b[^>]*\bkind="(?:agent-)?(?:human|errored|needs[-_ ]permission)"/i;

const markup =
  /[\x60|<>[\]]|(?:^|\n)(?: {4}|\t| *(?:[-+*]|\d+[.)]|#+)\s| *~~~)|(?:https?:\/\/|www\.|\b[\w.-]+\.[a-z]{2,}\b)/i;

// Paseo projects a schedule fire as heartbeat and a completed background job as task_notification.
const automaticCalls = new Set(["heartbeat", "task_notification"]);

// Routine permission tools: exact names, also under an mcp__<server>__ prefix.
const routineTools = new Set([
  "mcp__mission__doer",
  "list_pending_permissions",
  "respond_to_permission",
]);

type Fact = {
  automatic: boolean;
  safe: boolean;
  failed?: boolean;
  waits?: string[];
  quiet?: boolean;
  soft?: boolean;
  permission?: boolean;
};

type Turn = {
  first: number;
  last: number;
  waits: string[];
  safe: boolean;
  replied: boolean;
  permission: boolean;
  soft: boolean;
  endsQuiet: boolean;
};

/** A decision on a completed line is reusable across later chunks and history pages. */
export const quietRules = resource({
  label: "paseo.chat.quiet.rules",
  depends: { peers: peerOf },
  factory: ({ peers }) => {
    const known = new WeakMap<Line, Fact>();
    const self = {
      read: (item: Line["item"]): Fact => {
        if (item.type !== "assistant_message") return self.other(item);
        // The feed keeps the first or last line's quiet mark from this read.
        const top = topOf(item.text);
        const body = top.text.trimEnd();
        const last = body.slice(body.lastIndexOf("\n") + 1);
        const kind = waiting.exec(last.replace(/[*_]/g, ""))?.[1]?.toLowerCase();
        const waits = body
          .split(/\r?\n/)
          .filter(
            (line) => waiting.exec(line.replace(/[*_]/g, ""))?.[1]?.toLowerCase() === "human",
          );

        // Keep fences for the card check, but expose instructions hidden by Markdown decoration.
        const plain = body.replace(/[*_]/g, "").replace(/^(?:[ \t>]|[-+] |\d+[.)] )+/gm, "");
        const routine = () => {
          if (top.quiet) return true;
          const words = kind ? body.slice(0, -last.length).trimEnd() : body;
          if (!words) return kind === "jobs";
          if (words.length > 120 || markup.test(words) || /\n\s*\n/.test(words)) return false;
          return notice.test(plain) && !action.test(plain.replace(notice, ""));
        };

        // a reply that says which question of the human it answers is for the human
        const answers = top.marks.length > 0 || top.broken;
        // A marked reply keeps the narrow refusal; an unmarked one also blocks the wider pair.
        const held = () =>
          (top.quiet ? need : [...need, refusalAny]).some((rule) => rule.test(plain));
        const safe = routine() && !answers && !held();
        const short = () =>
          !top.quiet &&
          !answers &&
          body.length <= 240 &&
          !/\n\s*\n/.test(body) &&
          !markup.test(body) &&
          ![...need, refusalAny, action].some((rule) => rule.test(plain));
        const soft = !safe && short();
        return { automatic: false, waits, safe, quiet: top.quiet, soft };
      },
      peer: (item: Line["item"]): Fact => {
        const from = peers.of(item);
        if (!from) return { automatic: false, safe: false };
        const mail = /^(\d+) notes?$/.exec(from.kind);
        if (mail && (Number(mail[1]) !== from.notes.length || from.notes.some((n) => !n.meta))) {
          return { automatic: false, safe: false };
        }

        // Mission's own goal check and report ask for a quiet answer; the same kinds from another sender are not routine
        const routine =
          /(?:^Mission\n(?:goal check|report)|\n(?:message|finished|closed|coordination|needs permission|\d+ notes?))$/.test(
            `${from.from}\n${from.kind}`,
          );
        const reporter = from.kind === "question" && from.from.startsWith("reporter of ");
        const human = from.notes.some((n) => n.meta.endsWith(", human") || forwarded.test(n.text));
        return {
          automatic: true,
          safe: (routine || reporter) && !human,
          permission: from.kind === "needs permission",
        };
      },
      tool: (item: Extract<Line["item"], { type: "tool_call" }>): Fact => {
        const no = { automatic: false, safe: false };
        if (item.status !== "completed" && item.status !== "failed") return no;
        const failed = () =>
          item.status === "failed" ||
          !!item.error ||
          (item.detail.type === "shell" && !!item.detail.exitCode);

        if (peerCalls.has(item.name)) return failed() ? no : self.peer(item);
        // task_notification contains "ask", but is a report, not a request.
        if (automaticCalls.has(item.name)) {
          return { automatic: true, safe: !failed() && item.detail.type === "plain_text" };
        }
        const blocked = () => {
          const bare = item.name.replace(/^mcp__.*__/, "");
          if (routineTools.has(item.name) || routineTools.has(bare)) return false;

          const split = item.name
            .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
            .toLowerCase()
            .split(/[^a-z0-9]+/);
          const words = split.filter((one) => one !== "");
          const flat = words.join("");
          return (
            flat.includes("permission") ||
            flat.includes("approval") ||
            flat.includes("requestuserinput") ||
            flat.includes("sendmessagetouser") ||
            words.includes("ask")
          );
        };
        if (blocked()) return no;

        return {
          automatic: false,
          failed: failed(),
          safe: !["sub_agent", "plan", "worktree_setup"].includes(item.detail.type),
        };
      },
      other: (item: Line["item"]): Fact => {
        if (item.type === "tool_call") return self.tool(item);
        if (item.type === "user_message" && !item.images?.length) return self.peer(item);
        return { automatic: false, safe: item.type === "reasoning" };
      },
      /** The human's own prompt, as the chat draws it: "me". */
      own: ({ item }: Line) => item.type === "user_message" && !peers.of(item),
      fact: (line: Line) => {
        if (line.unsafe || line.phase !== "complete") return { automatic: false, safe: false };
        const fact = known.get(line) ?? self.read(line.item);
        known.set(line, fact);
        return fact;
      },
      turns: (all: readonly Line[], cards?: ReadonlySet<string>) => {
        const folded: [number, number][] = [];
        let prior: string[] = [];
        let turn: Turn | undefined;
        let before: Line | undefined;
        // A canonical turn id keeps a steer in its original turn. Older histories use prompt boundaries.
        const starts = (line: Line) =>
          !before ||
          before.ended ||
          !continuesTimelineTurn(before.turn, line.turn, isTimelineTurnTrigger(line.item));
        const accept = (line: Line, fact: Fact) => {
          if (
            (!fact.safe && !fact.soft) ||
            (line.item.type === "tool_call" && cards?.has(line.item.callId))
          ) {
            return false;
          }
          return !fact.waits || fact.waits.every((wait) => prior.includes(wait));
        };
        const include = (turn: Turn, line: Line, fact: Fact) => {
          turn.last = line.at;
          turn.safe &&= accept(line, fact);

          if (fact.permission) {
            turn.permission = true;
            turn.replied = false;
            turn.endsQuiet = false;
          }
          if (fact.soft) turn.soft = true;
          if (line.item.type === "assistant_message") turn.endsQuiet = fact.quiet === true;

          // A failed step needs a later quiet answer. An earlier reply cannot hide a final error.
          if (fact.failed) turn.replied = false;
          if (fact.waits) {
            turn.waits.push(...fact.waits);
            turn.replied = true;
          }
        };
        const finish = () => {
          if (!turn) return;
          const marked = !turn.permission || turn.endsQuiet;
          if (turn.safe && turn.replied && marked && (!turn.soft || turn.endsQuiet)) {
            folded.push([turn.first, turn.last]);
          }
          prior = turn.waits;
        };

        for (const line of all) {
          const fact: Fact = self.fact(line);
          if (!turn || starts(line)) {
            finish();
            turn = {
              first: line.at,
              last: line.at,
              safe: fact.automatic,
              waits: [],
              replied: false,
              permission: false,
              soft: false,
              endsQuiet: false,
            };
          }

          include(turn, line, fact);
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
