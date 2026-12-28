import { continuesTimelineTurn, isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";
import { names, topOf, wordsOf } from "@repo/shared/answers.ts";
import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Question } from "@/board/contract";
import { humanMessagePrefix } from "@/paseo/contract";
import type { TimelinePage } from "@/paseo/daemon";
import { peerCalls } from "@/paseo/peer";

// Which message of the human is a question, and which reply is its answer (the human, 12-28: "if user ask a question and
// other messages coming in, make sure those questions and answered are pinned", then "answered question should be moved
// to unpinned"). Never a guess: a reply is the answer only when the agent says so in the mark at its top
// (shared/answers.ts), or when its turn had that one question, nothing else, and no older question was open. All of it is
// decided once the turn is over, from Paseo's own record of the chat.

/** A place in a chat; the words of a message stay in the chat, the state has only where they are. */
const place = z.object({
  agent: z.string(),
  server: z.string(),
  /** how the chat's lines were numbered then; a number means nothing in another epoch */
  epoch: z.string(),
  seq: z.number(),
  at: z.string(),
});

type Place = z.infer<typeof place>;

/** A question as the state file keeps it. `shown`: another message came after it. `off`: the human unpinned it. */
const kept = z.extend(place, {
  id: z.string(),
  text: z.string(),
  cut: z.boolean(),
  shown: z.boolean(),
  off: z.boolean(),
  answer: z.optional(place),
  missed: z.optional(place),
  /** When it went to Unpinned, or got its answer (ms); 0 while it is open. What a chat drops goes by this. */
  left: z.number(),
  /** The answer the human opened, as "<agent> <seq>"; "" for none. */
  seen: z.string(),
});

export type Kept = z.infer<typeof kept>;

/**
 * How far a chat of an agent was read: its last turn that is over. `turn`: that turn's id, as more of it can still come.
 * `part`: the next turn was not read from its start. `stamp`: the agent's row then, so a restart reads only what moved.
 * `looks`: how often the next turn was looked at, over, with no sign of how it ended.
 */
const reach = z.object({
  agent: z.string(),
  server: z.string(),
  epoch: z.string(),
  seq: z.number(),
  at: z.string(),
  turn: z.string(),
  part: z.boolean(),
  stamp: z.string(),
  looks: z.number(),
});

export type Reach = z.infer<typeof reach>;

/** One chat's state file: its questions, the oldest first, and how far each agent's chat was read. */
export const chatState = z.object({ questions: z.array(kept), reads: z.array(reach) });

export type ChatState = z.infer<typeof chatState>;

/** A line of a chat, as the rules read it. Its `text` is only kept for a human's message and for a reply's marks. */
export type Row = {
  seq: number;
  end: number;
  at: string;
  turn: string;
  /** a message starts here: the human's, another sender's, a job's or a schedule's */
  starts: boolean;
  /** Paseo marks a line of a turn that ended well, and of no other */
  ended: boolean;
  kind: "human" | "other" | "reply" | "work" | "none";
  id: string;
  text: string;
  marks: readonly string[];
  broken: boolean;
  /** a reply with no text a person reads: it answers nothing */
  bare: boolean;
};

/** The agent whose chat is read, whether its last turn is over, and the time now (ms). */
type Read = {
  agent: string;
  server: string;
  epoch: string;
  part: boolean;
  turn: string;
  over: boolean;
  /** another agent of this chat was not read yet: its questions are not known, so no reply is matched now */
  hold: boolean;
  now: number;
};

/** One turn as it is worked on: all the questions of the chat, the turn's lines, and what a line means for them. */
type Work = {
  all: Kept[];
  turn: readonly Row[];
  /** the questions asked before a line, as their times say */
  before: (row: Row) => Kept[];
  /** that surely was before a line: only such a one can have it as its answer */
  sure: (one: Kept, row: Row) => boolean;
  /** the ones that surely came after a line: no mark of it can mean them */
  later: (one: Kept, row: Row) => boolean;
  place: (row: Row) => Place;
  pair: (one: Kept, row: Row) => void;
};

/** How much of a question its row and its match have. */
const TEXT_MOST = 240;
/** What a chat keeps: its open questions (older ones go to Unpinned), its pairs, and the unpinned with no answer. */
export const OPEN_MOST = 100;
export const PAIRS_MOST = 50;
export const UNPINNED_MOST = 100;

/** Paseo's calls that are a message with no human in it, beside the peers' (peer.ts). */
const jobs = new Set(["heartbeat", "task_notification", "change_request_update"]);

const askSign = /[?？؟]/;

const askWord =
  /^(?:what|why|how|when|who|which|where|can|could|is|are|do|does|did|should|would|will)\b/i;

/** "Do it", "do that": an order, though it starts as a question can. */
const order = /^do\s+(?:it|that|this|so|not)\b/i;
/** A card's button that sends an answer: "Q59 …: A". */
const cardAnswer = /^Q\d+\b[^\n]*:/;
/** Code and links, whose signs ask nothing. */
const unread = /`{3}[^]*?(?:`{3}|$)|~{3}[^]*?(?:~{3}|$)|`[^`\n]*`|\b(?:https?:\/\/|www\.)\S+/g;

/** Is this message of the human a question? One message is one entry, however many it asks. */
export const asksQuestion = operation({
  label: "questions.asks",
  input: z.string(),
  run: (_, { input }) => {
    const words = input.trim();
    if (cardAnswer.test(words) || words.startsWith("/")) return false;

    const plain = words.replace(unread, " ").trim();
    return askSign.test(plain) || (askWord.test(plain) && !order.test(plain));
  },
});

/** The start of a question for its row: whole words, and enough of them for a mark. */
export const questionStart = operation({
  label: "questions.start",
  input: z.string(),
  run: (_, { input }) => {
    const line = input.normalize("NFC").replace(/\s+/g, " ").trim();
    if (line.length <= TEXT_MOST) return { text: line, cut: false };

    const some = line.slice(0, TEXT_MOST + 1);
    return { text: some.slice(0, some.lastIndexOf(" ")).trimEnd() || some, cut: true };
  },
});

/**
 * What a chat keeps. An open question over the number is not dropped: it goes to Unpinned, the oldest first. There the
 * ones that came first go first, and never one that comes in this step: the human can see each there.
 */
export const boundQuestions = operation({
  label: "questions.bound",
  run: (_, { input: { all, now } }: { input: { all: readonly Kept[]; now: number } }) => {
    const open = all.filter((one) => !one.answer && !one.off);
    const over = new Set(open.slice(0, -OPEN_MOST).map((one) => one.id));
    const next = all.map((one) =>
      over.has(one.id) ? { ...one, off: true, shown: true, left: now } : one,
    );

    const oldest = (some: readonly Kept[], most: number) =>
      [...some]
        .sort((a, b) => a.left - b.left)
        .slice(0, Math.max(0, some.length - most))
        .filter((one) => one.left !== now);
    const pairs = next.filter((one) => one.answer);
    const unpinned = next.filter((one) => !one.answer && one.off);
    const out = new Set([...oldest(pairs, PAIRS_MOST), ...oldest(unpinned, UNPINNED_MOST)]);
    return next.filter((one) => !out.has(one));
  },
});

/** Which questions a turn that is over answers: by the marks of its replies, else by being the only question there is. */
export const turnAnswers = resource({
  label: "questions.answers",
  factory: () => ({
    /** What a turn that is over answers. `unsure`: an older question is open, or the turn was not read whole. */
    answers: ({ all, turn, before, sure, later, place, pair }: Work, unsure: boolean) => {
      const last = turn.findLast((row) => row.kind === "reply" && !row.bare);
      if (!last) return;

      const well = turn.some((row) => row.ended);
      // read once for the turn: a second reply to one of them still finds it as it was
      const waits = new Set(all.filter((one) => !one.answer).map((one) => one.id));
      const stands = new Set(all.filter((one) => !one.answer && !one.off).map((one) => one.id));
      /** Pairs what the marks of a reply name. False: one of them names no one question. */
      const right = (row: Row) => {
        if (!well || row.bare) return false;

        const could = all.filter((one) => !later(one, row));
        const named = (mark: string) => {
          const all = could.filter((one) => names(mark, wordsOf(one.text)));
          const some = all.filter((one) => waits.has(one.id));
          // the same question, unpinned and asked again: the one that stands is meant
          const again = (one: Kept) =>
            !stands.has(one.id) &&
            !one.cut &&
            some.some(
              (two) => stands.has(two.id) && !two.cut && wordsOf(two.text) === wordsOf(one.text),
            );
          const those = some.filter((one) => !again(one));
          // one that has its answer takes no other, and the reply is still for no one else
          if (some.length === 0) return { right: all.length > 0 };

          const [one] = those;
          // two, or one that may have come after it: not known which
          if (!one || those.length > 1 || !sure(one, row)) return { right: false };
          return { right: true, one };
        };

        const found = row.marks.map(named);
        // one that the human unpinned gets its answer too, and stays in Unpinned
        for (const { one } of found) if (one) pair(one, row);
        return !row.broken && found.every((one) => one.right);
      };
      /** No reply says so: a question says where its answer may be. One with a wrong mark may be for any of them. */
      const missed = (reply: Row, any: boolean) => {
        const mine = new Set(turn.map((row) => row.id));
        for (const one of before(reply)) {
          const here = any || mine.has(one.id) || !one.missed;
          if (!one.answer && here) one.missed = place(reply);
        }
      };
      /** The question the turn began with, with nothing else read, and a reply at the end. */
      const single = () => {
        const [first, ...rest] = turn.filter((row) => row.kind !== "none");
        const messages = turn.filter((row) => row.kind === "human" || row.kind === "other");
        if (messages.length !== 1 || first?.kind !== "human" || first.turn === "") return;
        if (rest.at(-1) !== last) return;

        return all.find((one) => one.id === first.id && stands.has(one.id));
      };

      const marked = turn.filter((row) => row.marks.length > 0 || row.broken);
      if (marked.length > 0) {
        const wrong = marked.filter((row) => !right(row)).at(-1);
        if (wrong) missed(wrong.bare ? last : wrong, true);
        return;
      }

      const only = well && !unsure ? single() : undefined;
      if (only) pair(only, last);
      else missed(last, false);
    },
  }),
});

export const questionRules = resource({
  label: "questions.rules",
  depends: { asks: asksQuestion, start: questionStart, bound: boundQuestions, turnAnswers },
  factory: ({ asks, start, bound, turnAnswers }) => {
    const self = {
      /** A line of the timeline as the rules read it. */
      row: (entry: TimelinePage["entries"][number]): Row => {
        const { item } = entry;
        const starts = isTimelineTurnTrigger(item);
        const message = () => {
          if (item.type !== "user_message") return undefined;

          const id = item.clientMessageId ?? item.messageId ?? "";
          if (!id.startsWith(humanMessagePrefix)) return { kind: "other" } as const;
          return { kind: "human", id, text: item.text } as const;
        };
        const reply = () => {
          if (item.type !== "assistant_message") return undefined;
          // Paseo writes why a turn failed as a reply; it answers nothing
          if (item.text.startsWith("[System Error]")) return { kind: "work" } as const;

          const { marks, broken, text } = topOf(item.text);
          const bare = text.trim() === "";
          return { kind: "reply", marks: marks.map(wordsOf), broken, bare } as const;
        };
        const call = () => {
          if (item.type !== "tool_call") return undefined;

          const other = starts || peerCalls.has(item.name) || jobs.has(item.name);
          return { kind: other ? "other" : "work" } as const;
        };
        const kind = item.type === "error" ? "work" : "none";

        return {
          seq: entry.seqStart,
          end: entry.seqEnd,
          at: entry.timestamp,
          turn: entry.turnId ?? "",
          starts,
          ended: Boolean(entry.turnMetrics?.length),
          id: "",
          text: "",
          marks: [],
          broken: false,
          bare: false,
          ...(message() ?? reply() ?? call() ?? { kind }),
        };
      },

      /** The rows by turn, as the chat has them: a message steered into a turn stays in it. */
      turns: (rows: Iterable<Row>) => {
        const all: Row[][] = [];
        let before: Row | undefined;
        for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
          const last = all.at(-1);
          const same =
            before &&
            continuesTimelineTurn(before.turn || undefined, row.turn || undefined, row.starts);
          if (last && same) last.push(row);
          else all.push([row]);
          before = row;
        }

        return all;
      },

      /**
       * The questions after these turns, from the ones before. A turn that is not over yet brings its questions and
       * shows the older ones, and answers nothing.
       */
      after: (kept: readonly Kept[], turns: readonly (readonly Row[])[], read: Read) => {
        const { agent, server, epoch } = read;
        const place = ({ seq, at }: Row): Place => ({ agent, server, epoch, seq, at });
        // the same messages, their lines numbered anew: each question's place is where it is now
        const now = new Map(turns.flat().map((row) => [row.id, row]));
        const all = kept.map((one) => {
          const row = now.get(one.id);
          return { ...one, ...(row ? place(row) : {}) };
        });

        const numbered = (one: Kept) =>
          one.agent === agent && one.server === server && one.epoch === epoch;
        /** How long after a question a line came: more than 0 is after it. By number in one chat, else by time. */
        const since = (one: Kept, row: Row) =>
          numbered(one) ? row.seq - one.seq : Date.parse(row.at) - Date.parse(one.at);

        for (const [at, turn] of turns.entries()) {
          // Paseo gives the lines of an old log that has no times the time it was read: that time says nothing
          const timed = (row: Row) => turn.some((other) => other.at !== row.at);
          const known = (one: Kept, row: Row) =>
            numbered(one) || (one.server === server && timed(row));
          const sure = (one: Kept, row: Row) => known(one, row) && since(one, row) > 0;
          const later = (one: Kept, row: Row) => known(one, row) && since(one, row) <= 0;
          const before = (row: Row) => all.filter((one) => since(one, row) > 0);
          const pair = (one: Kept, row: Row) => {
            one.answer = place(row);
            one.left = read.now;
            delete one.missed;
          };
          const work: Work = { all, turn, before, sure, later, place, pair };

          /** Does an older question stand, or one that may be older? */
          const waited = () => {
            const [first] = turn;
            if (!first) return false;

            return all.some(
              (one) =>
                !one.answer &&
                !one.off &&
                !later(one, first) &&
                !turn.some((row) => row.id === one.id),
            );
          };
          // the turn began before these lines: more of it was read before, or never
          const more = () => {
            const id = turn[0]?.turn;
            return at === 0 && (read.part || (id !== "" && id === read.turn));
          };

          self.messages(work);
          if (read.hold || (at === turns.length - 1 && !read.over)) continue;
          turnAnswers.answers(work, waited() || more());
        }

        return bound.run({ input: { all, now: read.now } });
      },

      /**
       * A turn's messages: a new question, and each older one now has a message after it. A turn that runs is read again
       * and again: its questions are known then.
       */
      messages: (work: Work) => {
        for (const row of work.turn) {
          if (row.kind !== "human" && row.kind !== "other") continue;

          const before = work.before(row);
          const waits = before.filter((one) => !one.answer);
          for (const one of row.kind === "other" ? before : waits) one.shown = true;
          // a second question before the first has its answer: both show
          if (row.kind === "human") {
            self.add(
              work,
              row,
              waits.some((one) => !one.off),
            );
          }
        }
      },

      add: ({ all, place }: Work, row: Row, shown: boolean) => {
        const { id, text } = row;
        if (all.some((one) => one.id === id)) return;
        if (!asks.run({ input: text })) return;

        const { text: words, cut } = start.run({ input: text });
        all.push({
          ...place(row),
          id,
          text: words,
          cut,
          shown,
          off: false,
          left: 0,
          seen: "",
        });
      },

      /** A rewind took these lines of an agent's chat: their questions go, and a question they answered is open again. */
      rewound: (
        all: readonly Kept[],
        read: { agent: string; server: string; epoch: string },
        from: number,
        to: number,
      ) => {
        const gone = (one: Place) =>
          one.agent === read.agent &&
          one.server === read.server &&
          one.epoch === read.epoch &&
          one.seq >= from &&
          one.seq < to;
        return all
          .filter((one) => !gone(one))
          .map(({ missed, answer, ...one }) => ({
            ...one,
            ...(answer && !gone(answer) ? { answer } : {}),
            ...(answer && gone(answer) && !one.off ? { left: 0 } : {}),
            ...(missed && !gone(missed) ? { missed } : {}),
          }));
      },

      /** What the tabs see: only the questions another message came after, the newest first. */
      view: (all: readonly Kept[]): Question[] =>
        all
          .filter((one) => one.shown)
          .map(({ shown: _shown, left: _left, off, seen, ...one }) => ({
            ...one,
            pinned: !one.answer && !off,
            fresh: one.answer !== undefined && `${one.answer.agent} ${one.answer.seq}` !== seen,
          }))
          .reverse(),
    };
    return self;
  },
});
