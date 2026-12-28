import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { type ChatQuestions, pinsApi, questions } from "@/board/contract";
import { link } from "@/paseo/bridge.server";
import { agents } from "@/paseo/contract";
import type { TimelinePage } from "@/paseo/daemon";
import { farDoers, farLeads } from "@/paseo/far";
import { fsModule, jsonOf } from "@/paseo/own.server";

import {
  type ChatState,
  chatState,
  type Kept,
  questionRules,
  type Reach,
  type Row,
} from "./rules.server";

// The human's questions, kept on the server, so they are there after a restart, on each device, and when no tab was open
// as the answer came. The server hears that an agent moved, not what was said. So it reads the chat of each mission's
// lead and doer and of Project chat from its last place: as it starts, and each time that agent moves. The words stay in
// the chat: a chat's file has ids, places, times and the start of each question, no answer.

/** How many lines one read asks for, how many chats are read at once, and the waits after a read and a failed one (ms). */
const PAGE = 200;
const AT_ONCE = 4;
const restFor = 2000;
const retryAfter = 30_000;

/** The server's env: APP_STATE_DIR names the state folder; else a built server uses the user's data folder, mission/. */
export const questionEnv = tag<Readonly<Record<string, string | undefined>>>({
  label: "questions.env",
  default: {},
});

/** The files of the questions, by name. A file that is not there reads as ""; a disk that fails throws. */
export const questionDisk = resource({
  label: "questions.disk",
  depends: { env: questionEnv, fs: fsModule },
  factory: async ({ env, fs }) => {
    // dev and most tests keep it in memory, as the menu's order (order.server.ts)
    const data = env.XDG_DATA_HOME || `${env.HOME ?? ""}/.local/share`;
    const state = env.APP_STATE_DIR || (env.NODE_ENV === "production" ? `${data}/mission` : "");
    const memory = new Map<string, string>();
    return {
      read: async (name: string) => {
        if (!state) return memory.get(name) ?? "";
        return fs.readFile(`${state}/questions/${name}.json`, "utf8").catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
          throw error;
        });
      },
      /** A temp file, then a rename: a stop in the middle leaves the last whole file. */
      write: async (name: string, text: string) => {
        if (!state) return void memory.set(name, text);

        const path = `${state}/questions/${name}.json`;
        const temp = `${path}.${crypto.randomUUID()}.tmp`;
        await fs.mkdir(`${state}/questions`, { recursive: true, mode: 0o700 });
        try {
          await fs.writeFile(temp, text, { mode: 0o600 });
          await fs.rename(temp, path);
        } catch (error) {
          await fs.rm(temp, { force: true }).catch(() => undefined);
          throw error;
        }
      },
    };
  },
});

/** A chat's state as its file has it. `lost`: the file was there and does not read. */
type Loaded = ChatState & { lost: boolean };

/** Each chat's state: read from its file, changed one at a time, and put in the live cell. */
export const questionStore = resource({
  label: "questions.store",
  depends: { disk: questionDisk, json: jsonOf, rules: questionRules, live: questions.controller },
  factory: async ({ disk, json, rules, live }, { closing, clock }) => {
    const tails = new Map<string, Promise<unknown>>();
    const self = {
      load: async (chat: string): Promise<Loaded> => {
        const text = await disk.read(encodeURIComponent(chat));
        const read = chatState.safeParse(json.run({ input: text }));
        return read.success
          ? { ...read.data, lost: false }
          : { questions: [], reads: [], lost: text !== "" };
      },

      /** The live cell as the state is; the same state again tells no tab. */
      show: (chat: string, all: readonly Kept[]) => {
        if (closing.aborted) return;
        const now: ChatQuestions = { chat, questions: rules.view(all) };
        const before = live.of({ chat }).get();
        if (now.questions.length === 0) return before && live.delete({ chat });
        if (JSON.stringify(before) !== JSON.stringify(now)) live.set(now);
      },

      /** One change of a chat, after the ones before it. It reads the file anew: another server may have written it. */
      change: <Out>(
        chat: string,
        make: (state: Loaded) => { state?: ChatState; out: Out },
      ): Promise<Out> => {
        const next = (tails.get(chat) ?? Promise.resolve()).then(async () => {
          const before = await self.load(chat);
          const { state, out } = make(before);
          if (!state) return out;

          const { questions, reads } = state;
          const text = JSON.stringify({ questions, reads });
          if (
            before.lost ||
            text !== JSON.stringify({ questions: before.questions, reads: before.reads })
          ) {
            await disk.write(encodeURIComponent(chat), `${text}\n`);
          }
          return out;
        });
        tails.set(
          chat,
          next.catch(() => undefined),
        );
        return next;
      },

      /** When the server first kept questions: what was asked before then is not kept. */
      since: async () => {
        const read = z
          .object({ since: z.number() })
          .safeParse(json.run({ input: await disk.read("since") }));
        if (read.success) return read.data.since;

        const since = clock.currentTimeMillis();
        await disk.write("since", `${JSON.stringify({ since })}\n`);
        return since;
      },
    };
    return self;
  },
});

/** An agent whose chat is read: its chat's key, its server ("" for this one), when it moved last, and how its row is now. */
type Watched = {
  chat: string;
  agent: string;
  server: string;
  moved: number;
  stamp: string;
  busy: boolean;
  closed: boolean;
};

type Cursor = { epoch: string; seq: number };

/** What a read of a chat brings: the lines after the last place, by number, and what a rewind took. */
type Lines = { rows: Map<number, Row>; gone: { from: number; to: number }[]; epoch: string };

/** Reads one agent's chat from its last place, and keeps what its turns say. */
export const questionReader = resource({
  label: "questions.reader",
  depends: { link, store: questionStore, rules: questionRules },
  factory: async ({ link, store, rules }, { clock }) => {
    // the lines of each chat's turn that still runs: its next read asks only for what came after
    const held = new Map<string, { seq: number; lines: Lines }>();
    const start: { since?: Promise<number> } = {};
    const self = {
      since: () => {
        start.since ??= store.since().catch((error: unknown) => {
          start.since = undefined;
          throw error;
        });
        return start.since;
      },

      page: (one: Watched, after?: Cursor, before?: Cursor) =>
        link.timeline(one.agent, PAGE, after, before, one.server || undefined),

      /** A page into the lines: what a rewind took goes, what is there comes. */
      take: (lines: Lines, page: TimelinePage) => {
        for (const { seq, retireFromSeq } of page.retirements ?? []) {
          lines.gone.push({ from: retireFromSeq, to: seq });
          for (const at of lines.rows.keys()) {
            if (at >= retireFromSeq && at < seq) lines.rows.delete(at);
          }
        }

        for (const entry of page.entries) lines.rows.set(entry.seqStart, rules.row(entry));
      },

      /** The lines after `from`, into `lines`; undefined when the chat does not know that place any more. */
      on: async (one: Watched, from: number, lines: Lines): Promise<Lines | undefined> => {
        const { epoch } = lines;
        // a chat with no line yet
        if (epoch === "") return lines;

        let seq = from;
        for (;;) {
          const page = await self.page(one, { epoch, seq });
          if (page.reset) return undefined;

          self.take(lines, page);
          const end = page.endCursor?.seq ?? 0;
          if (!page.hasNewer || end <= seq) return lines;
          seq = end;
        }
      },

      /** The lines back to `since`, a page at a time from the newest; `more`: the chat has older ones. */
      back: async (one: Watched, since: number) => {
        const lines: Lines = { rows: new Map(), gone: [], epoch: "" };
        let page = await self.page(one);
        const { epoch, seq: end } = page.endCursor ?? { epoch: "", seq: 0 };
        for (;;) {
          self.take(lines, page);
          const [oldest] = page.entries;
          const more = page.hasOlder && page.startCursor;

          if (!oldest || !more || Date.parse(oldest.timestamp) < since) break;
          page = await self.page(one, undefined, more);
        }

        const rows = [...lines.rows.values()].sort((a, b) => a.seq - b.seq);
        return { rows, epoch, end, more: page.hasOlder };
      },

      /** The first read of a chat: the place just before its lines since `since`. */
      first: async (one: Watched, since: number): Promise<Reach> => {
        const { rows, epoch, end, more } = await self.back(one, since);
        const older = rows.filter((row) => Date.parse(row.at) < since);
        const next = rows[older.length];
        const before = older.at(-1);
        const { at, turn } = before ?? { at: "", turn: "" };

        return {
          agent: one.agent,
          server: one.server,
          epoch,
          seq: next ? next.seq - 1 : end,
          at,
          turn,
          part: !before && more,
          stamp: "",
        };
      },

      /** Where a read begins with no place that holds, by time: what came after it is new. */
      floor: async (known: Reach | undefined, lost: boolean) => {
        if (known?.at) return Date.parse(known.at) + 1;
        // a broken file: only what comes from now on
        return lost ? clock.currentTimeMillis() : self.since();
      },

      /** The place a read goes on from: the kept one; for a new chat, or one whose place is lost, by time. */
      place: async (one: Watched, state: Loaded, fresh = false): Promise<Reach> => {
        const known = state.reads.find(
          ({ agent, server }) => agent === one.agent && server === one.server,
        );
        if (known?.epoch && !fresh) return known;
        return self.first(one, await self.floor(known, state.lost));
      },

      /** The lines since that place: of a turn that still runs, only the new ones; of one that ended, all again. */
      lines: async (one: Watched, reach: Reach) => {
        const key = `${one.server} ${one.agent}`;
        const all = () =>
          self.on(one, reach.seq, { rows: new Map(), gone: [], epoch: reach.epoch });
        const before = self.held(key, reach);
        const some = before ? await self.newer(one, before) : await all();

        // Paseo says on a line, later, that its turn ended well: the lines of a turn that is over are read once more
        const over = some && (!one.busy || self.turns(some).length > 1);
        const lines = over && before ? await all() : some;

        if (lines) held.set(key, { seq: reach.seq, lines });
        else held.delete(key);
        return lines;
      },

      held: (key: string, { seq, epoch }: Reach) => {
        const before = held.get(key);
        return before?.seq === seq && before.lines.epoch === epoch ? before.lines : undefined;
      },

      /** The lines after the last one; that one may have grown, so it is read again. */
      newer: (one: Watched, lines: Lines) =>
        self.on(one, Math.max(1, ...lines.rows.keys()) - 1, lines),

      turns: (lines: Lines) => rules.turns(lines.rows.values()),

      /**
       * Is its chat not to be read? Paseo starts a closed agent for a read when it does not have that agent's lines, and a
       * started agent costs. So a closed one is read only when its lines were read before; and one that did not move since
       * questions are kept has none here.
       */
      still: async (one: Watched, known: Reach | undefined) => {
        if (one.closed && !known?.epoch) return true;
        return !known && one.moved < (await self.since());
      },

      /** One read of a chat, kept. `settled`: false asks for one more look, as the turn's end may still be on its way. */
      read: async (one: Watched, sure: boolean): Promise<{ settled: boolean }> => {
        const before = await store.load(one.chat);
        const known = before.reads.find(
          ({ agent, server }) => agent === one.agent && server === one.server,
        );
        if (known?.stamp === one.stamp || (await self.still(one, known))) {
          store.show(one.chat, before.questions);
          return { settled: true };
        }

        const kept = await self.place(one, before);
        const found = await self.lines(one, kept);
        const reach = found ? kept : await self.place(one, before, true);
        const lines = found ?? (await self.lines(one, reach));
        if (!lines) throw new Error("The chat changed while it was read");

        return self.keep(one, reach, lines, sure);
      },

      /** What the lines say, kept with the place after the last turn that is over. */
      keep: async (one: Watched, reach: Reach, lines: Lines, sure: boolean) => {
        const { agent, server } = one;
        const turns = self.turns(lines);
        const last = turns.at(-1);
        // it ended well, or the agent is at rest and a second look found no end
        const ended = () => !last || last.some((row) => row.ended);
        const over = ended() || (sure && !one.busy);

        const all = await store.change(one.chat, (state) => {
          const old = lines.gone.reduce(
            (all, { from, to }) => rules.rewound(all, reach, from, to),
            state.questions,
          );
          const end = turns.at(over ? -1 : -2)?.at(-1);
          const stamp = over ? one.stamp : "";
          const next: Reach = end
            ? { ...reach, seq: end.end, at: end.at, turn: end.turn, part: false, stamp }
            : { ...reach, stamp };

          const { epoch, part, turn } = reach;
          const questions = rules.after(old, turns, { agent, server, epoch, part, turn, over });
          const others = state.reads.filter(
            (read) => read.agent !== agent || read.server !== server,
          );
          return { state: { questions, reads: [...others.slice(-9), next] }, out: questions };
        });

        store.show(one.chat, all);
        if (over) held.delete(`${server} ${agent}`);
        return { settled: over || one.busy };
      },
    };
    return self;
  },
});

/** Follows the agents from the server's start: a chat is read as its agent moves, one read at a time for each. */
export const questionKeeper = resource({
  label: "questions.keeper",
  depends: {
    reader: questionReader,
    home: agents.controller,
    leads: farLeads.controller,
    doers: farDoers.controller,
  },
  factory: async ({ reader, home, leads, doers }, { defer, closing, clock }) => {
    // each agent's row as it was last read, the ones that moved since, and the ones that wait or are read now
    const seen = new Map<string, string>();
    const moved = new Map<string, Watched>();
    const held = new Set<string>();
    const count = { reads: 0 };
    const self = {
      /** The leads and doers here and on the linked hosts; one of a host that is this server's own counts once. */
      watched: (): Watched[] => {
        const here = home.get().map((agent) => ({ agent, server: "" }));
        const mine = new Set(here.map((one) => one.agent.id));
        const far = [...leads.get(), ...doers.get()].filter(
          (one) => !one.stale && !mine.has(one.agent.id),
        );
        return [...here, ...far].flatMap(({ agent, server }) => {
          const { role, project, mission } = agent.labels;
          const chatOf = () => {
            if (role === "doer") return `${server} ${agent.id}`;
            return role === "lead" && project && mission ? `${project}/${mission}` : undefined;
          };
          const chat = chatOf();

          const busy = agent.status === "running" || agent.status === "initializing";
          const stamp = `${agent.updatedAt} ${agent.status}`;
          const closed = agent.status === "closed";
          const moved = Date.parse(agent.updatedAt);
          return chat ? [{ chat, agent: agent.id, server, moved, stamp, busy, closed }] : [];
        });
      },

      look: () => {
        if (closing.aborted) return;

        const all = new Map(self.watched().map((one) => [`${one.server} ${one.agent}`, one]));
        // one that is gone, or whose host is away, is not read again until it is back
        for (const key of seen.keys()) {
          if (all.has(key)) continue;
          seen.delete(key);
          moved.delete(key);
        }

        for (const [key, one] of all) {
          if (seen.get(key) === one.stamp) continue;
          seen.set(key, one.stamp);
          moved.set(key, one);
        }
        self.next();
      },

      next: () => {
        for (const [key, one] of moved) {
          if (count.reads >= AT_ONCE || closing.aborted) return;
          if (held.has(key)) continue;

          moved.delete(key);
          self.start(key, one);
        }
      },

      start: (key: string, one: Watched, sure = false) => {
        held.add(key);
        count.reads++;
        void self.read(key, one, sure);
      },

      /** One read, then a rest: an agent at work moves many times a second. */
      read: async (key: string, one: Watched, sure: boolean) => {
        const how = await reader.read(one, sure).catch(() => undefined);
        count.reads--;
        self.next();

        await clock.sleep(how ? restFor : retryAfter, closing).catch(() => undefined);
        held.delete(key);
        if (closing.aborted) return;

        // moved meanwhile: the next look has it
        if (!moved.has(key) && seen.has(key)) self.again(key, one, how);
        self.next();
      },

      /** Once more, after a failure or for the end of a turn. */
      again: (key: string, one: Watched, how?: { settled: boolean }) => {
        if (!how) moved.set(key, one);
        else if (!how.settled) self.start(key, one, true);
      },
    };

    // the time questions are kept from is this start, not the first read; a disk that fails is asked again by a read
    void reader.since().catch(() => undefined);
    defer(home.watch(self.look));
    defer(leads.watch(self.look));
    defer(doers.watch(self.look));
    self.look();
    return self;
  },
});

/** Moves questions to Unpinned by hand, or back. One the chat has no more is passed over. */
export const moveQuestions = operation({
  label: "questions.move",
  input: pinsApi["question.move"].input,
  depends: { store: questionStore },
  run: async ({ store }, { input: { chat, ids, off } }) => {
    try {
      const all = await store.change(chat, ({ questions, reads, lost }) => {
        // a broken file has none to move, and stays broken for the next read to see
        if (lost) return { out: questions };

        const next = questions.map((one) => (ids.includes(one.id) ? { ...one, off } : one));
        return { state: { questions: next, reads }, out: next };
      });
      store.show(chat, all);
      return { kind: "kept" } as const;
    } catch (error) {
      return {
        kind: "refused",
        why: error instanceof Error ? error.message : String(error),
      } as const;
    }
  },
});

/** The human opened an answer: its mark goes, on each device. */
export const seeAnswer = operation({
  label: "questions.see",
  input: pinsApi["question.seen"].input,
  depends: { store: questionStore },
  run: async ({ store }, { input: { chat, id, agent, seq } }) => {
    try {
      const all = await store.change(chat, ({ questions, reads, lost }) => {
        if (lost) return { out: questions };

        const seen = `${agent} ${seq}`;
        const next = questions.map((one) => (one.id === id ? { ...one, seen } : one));
        return { state: { questions: next, reads }, out: next };
      });
      store.show(chat, all);
      return { kind: "kept" } as const;
    } catch (error) {
      return {
        kind: "refused",
        why: error instanceof Error ? error.message : String(error),
      } as const;
    }
  },
});

/** The human's questions on the server: `board.pins` takes `move` and `seen`, and the keeper starts with the server. */
export const questionServer = capsule({
  label: "questions.server",
  config: { env: questionEnv },
  exports: { move: moveQuestions, seen: seeAnswer, keeper: questionKeeper },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(questionKeeper, {
        role: "worker",
        explain: "Keeps the human's questions and where their answers are",
      });
      return done;
    },
  },
});
