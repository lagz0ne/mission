import { isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";
import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Entry } from "./bridge.server";
import type { Agent } from "./contract";
import type { TimelineCursor, TimelinePage } from "./daemon";
import type { Line } from "./feed";
import { jsonOf, stateFile, stateWrite, textOf } from "./own.server";
import { quietRules } from "./quiet";

// A turn that ends quiet is not the human's (the human, 12-26: "we should also have hidden message"): it sends no push
// and does not show its agent as waiting on them. Paseo says that a turn ended, not how it reads. So the server reads
// the lines of each run that ends and asks the chat's own rule (quietRules). Quiet is what that rule folds, and nothing
// else is: a run that fails, asks, or cannot be read in time is told as before.
//
// Above all: nothing here makes Paseo start, resume or create an agent. A page is asked only of an agent that the app
// saw at work since the last whole list of its server, and that nothing since has called closed or archived. Every
// other end is told by its row. Checked against the Paseo 0.22.3 server: such an agent is loaded, or its history is
// stored and read without a resume. Check that again when Paseo is updated.

/** What the end of a run decides on its agent's row. */
type Marks = Pick<Agent, "attention" | "told">;

/** Reads a page of an agent's lines, as the link does: the newest, or those before a cursor. */
type ReadPage = (limit: number, before?: TimelineCursor) => Promise<TimelinePage>;

/** A row as it came: whose it is, and how to read its chat and to change the row later. */
type Came = { server: string; entry: Entry; read: ReadPage; later: (marks: Marks) => void };

/** What the daemon says of an agent's unread mark. `at`: when it was raised. */
type Raw = { busy: boolean; due: boolean; finished: boolean; at: string; updated: string };

/** The turns of a run, by id: the first and the last. Turns that wait in line start with no rest between them. */
const run = z.object({ first: z.string(), last: z.string() });

type Run = z.infer<typeof run>;

/** What one read judges: the run, if a row told of one, and the last turn that was judged before it, if one was.
 *  `fresh`: the human read up to the run, so it starts at the run's own first line. */
type Turns = Partial<Run> & { after?: string; fresh?: boolean };

/** A read's row and what it saw: `row`, when the daemon had last changed the agent as that row said. `turn`: the
 *  chat's newest one, which is judged from then on; none when the page shows a later state than the row, as it may
 *  hold turns that ended since. */
type Saw = { row: string; turn?: string };

const kept = z.object({
  server: z.string(),
  agent: z.string(),
  /** it works now, or did when this was written */
  busy: z.boolean(),
  /** an end that is for the human has not been read by them: the mark stands, whatever quiet ends come after */
  up: z.boolean(),
  /** a row came with no unread mark while it worked: the human may have read it, so what is next for them is told
   *  again */
  again: z.boolean(),
  /** the time of a mark that a quiet end raised; "": none */
  quiet: z.string(),
  /** when the daemon had last changed the agent, as the row at rest said that was read as quiet; "": none was */
  seen: z.string(),
  /** an end is read now, or was when this was written */
  owed: z.boolean(),
  /** the turns a row saw at work whose end is not judged yet */
  run: z.optional(run),
  /** the newest turn a read covered; it never comes from `run` */
  done: z.optional(z.string()),
  /** the change and mark times of the row that was last judged or told */
  asked: z.optional(z.string()),
});

const keptAll = z.array(kept);

/** What a mark counts while the app runs. `reads`: the reads that are out or wait. `told`: as its row has it; 0:
 *  none. `text`: as last kept. `ends`: how many runs ended. `lists`: how many whole lists came, each with rows
 *  missed before it maybe. `looks`: how often the human read the mark. `bound`: which read `done` is from, in the
 *  order they began. `worked`: the agent was seen at work since the last whole list, and no row or page since has
 *  called it closed or archived. `fresh`: the human has read the mark, and no end or whole list came since: the next
 *  run's own first line starts its read. */
const counts = {
  reads: 0,
  told: 0,
  text: "",
  ends: 0,
  lists: 0,
  looks: 0,
  bound: 0,
  worked: false,
  fresh: false,
};

type Mark = z.infer<typeof kept> & typeof counts & { raw?: Raw; came?: Came; shown?: boolean };

/** The reads of one server: how many are out, and the ends that wait for a place. */
type Queue = { out: number; next: ((go: boolean) => void)[] };

/** The lines a first page and each older one ask for, how many pages at most, and how long a read may take (ms). */
const FIRST = 40;
const PAGE = 100;
const PAGES = 6;
export const readFor = 10_000;
/** How many ends are read at once on one server, and how long one waits for its turn before it is told (ms). */
const AT_ONCE = 4;
const waitFor = 60_000;
/** A page that no answer ends frees its place after this long: the daemon's client gives a request up sooner. */
const stuckFor = 90_000;

/** The file the marks are kept in, so a restart of the app raises none that a quiet end left down. */
const FILE = "turn-ends.json";

/** What the lines read so far say of a run, up to its end. `whole`: the chat has no older ones. */
type Read = { all: readonly Line[]; turns: Turns; whole: boolean };

/** Does a run read as quiet? `more`: the lines so far do not say. */
export const quietRun = operation({
  label: "paseo.turnEnds.run",
  depends: { rules: quietRules },
  run: ({ rules }, { input }: { input: Read }): "quiet" | "told" | "more" => {
    const { all, turns, whole } = input;
    const last = all.at(-1);
    /** Are the run's lines in the chat? With no run to name, there is nothing to look for. */
    const there = () => !turns.last || all.some((line) => line.turn === turns.last);
    // they can be further back: a turn that came before the page was read may fill all of it
    const further = () => (whole ? "told" : "more");
    if (!last || !there()) return further();

    // Every line after the run's last one is judged with it: one that has no turn can still ask, and a turn
    // that began since is not surely quiet. One push too many is fine, one too few is not.
    const lines = [...all.slice(0, -1), { ...last, ended: true }];

    /** Is the last reply alone for the human? Most ends are, and nothing older has to be read then. */
    const open = () => {
      const said = lines.findLast((line) => line.item.type === "assistant_message");
      if (!said) return false;

      const fact = rules.fact(said);
      return !fact.safe && !fact.soft;
    };
    if (open()) return "told";

    /** Where a turn's first line is, its prompt with it: a prompt can come without its turn's id. */
    const first = (turn?: string) => {
      const at = lines.findIndex((line) => line.turn === turn);
      const prompt = lines[at - 1];
      return prompt && !prompt.turn && isTimelineTurnTrigger(prompt.item) ? at - 1 : at;
    };
    /** After the human's last own message: what came before it they had in front of them as they wrote. */
    const mine = () => {
      const at = lines.findLastIndex(rules.own);
      if (at >= 0) return at + 1;
      return whole ? 0 : -1;
    };
    /** From the end of the turn judged before: a line between has no turn of its own, and can ask. While no turn is
     *  judged, nothing else says where the unread part starts. */
    const start = () => {
      if (turns.fresh) return first(turns.first);
      if (!turns.after) return mine();

      const done = lines.findLastIndex((line) => line.turn === turns.after);
      if (done < 0) return -1;

      // the run judged before is judged again, unless the chat shows a newer turn that no row told of
      const newer = lines.slice(done + 1).some((line) => !!line.turn);
      const same = !turns.last || turns.after === turns.last;
      return same && !newer ? first(turns.first ?? turns.after) : done + 1;
    };
    const from = start();

    /** Do the lines go back far enough? A wait that stands is told from a new one by the whole turn before it. */
    const enough = () => {
      if (from < 1) return false;
      const waits = lines.slice(from).some((line) => rules.fact(line).waits?.length);
      if (!waits) return true;

      const turn = lines[from - 1]?.turn;
      return turn !== undefined && lines.slice(0, from).some((line) => line.turn !== turn);
    };
    if (!whole && !enough()) return "more";
    // not found, or a message with nothing after it, which says nothing of the run that ended
    const unknown = () => from < 0 || from === lines.length;
    if (unknown()) return "told";

    const folds = rules.turns(lines);
    const folded = ({ at }: Line) => folds.some(([a, b]) => a <= at && at <= b);
    return lines.slice(from).every(folded) ? "quiet" : "told";
  },
});

/** What a row says of its agent. `was`: the mark before it; none: the agent is new here. */
const rowStep = operation({
  label: "paseo.turnEnds.step",
  run: (_, { input }: { input: { was?: Pick<Mark, "busy" | "run">; entry: Entry } }) => {
    const { agent } = input.entry;
    const raw: Raw = {
      busy: agent.status === "running",
      due: agent.requiresAttention ?? false,
      finished: agent.attentionReason === "finished",
      at: agent.attentionTimestamp ?? "",
      updated: agent.updatedAt,
    };
    const { busy } = raw;
    const was = input.was ?? { busy };
    const starts = busy && !was.busy;

    /** The turns to be judged with this run. */
    const before = () => (starts ? undefined : input.was?.run);
    /** The run's turns with the one that is now; a run that starts has one. */
    const now = (): Run | undefined => {
      const sofar = before();
      const turn = busy ? agent.activeTurn?.turnId : undefined;
      return turn ? { first: sofar?.first ?? turn, last: turn } : sofar;
    };
    return { raw, busy, run: now() };
  },
});

/**
 * How a row at rest is judged. `told`: it is for the human as it is. `read`: its run says. `none`: nothing to
 * judge. `ended`: a run ended with it.
 */
const rowJudge = operation({
  label: "paseo.turnEnds.judge",
  run: (_, { input }: { input: { mark: Mark; entry: Entry; ended: boolean } }) => {
    const { mark, entry, ended } = input;
    const { agent } = entry;
    const raw = mark.raw;
    if (!raw || mark.busy) return "none";

    const asks = () => !!agent.pendingPermissions?.length || agent.attentionReason === "permission";
    const asked = () => mark.asked === `${raw.updated} ${raw.at}`;
    /** Each failure has its own mark time: a later change of a failed agent says nothing new. */
    const told = () => (agent.status === "error" ? !!mark.asked?.endsWith(` ${raw.at}`) : asked());
    // A row at rest that no read has called quiet, with no end of it seen: a question may have come with it.
    const open = () => {
      const proven = mark.quiet === raw.at && mark.seen === raw.updated;
      return (!mark.up || mark.again) && !proven && !asked();
    };
    /** An unread end or error that no run showed. Only an agent seen at work is read for it; else its row tells it,
     *  once for the times of its mark and change. While a read is out it waits: the read's end judges the row
     *  again, from the boundary the read left. */
    const later = () => {
      const news = () => raw.due && !asks() && !mark.reads;
      if (!news()) return "none";

      const readFirst = () => mark.worked && agent.status === "idle" && raw.finished;
      if (readFirst()) return open() ? "read" : "none";
      return told() ? "none" : "told";
    };
    const readable = () => agent.status === "idle" && !asks() && !(raw.due && !raw.finished);
    /** A failure or a closing that is read already says nothing new. */
    const end = () => {
      if (agent.status !== "idle" && !raw.due) return "none";
      return readable() ? "read" : "told";
    };
    return ended ? end() : later();
  },
});

/** Whether the row shows its agent as waiting on the human. */
const rowShows = operation({
  label: "paseo.turnEnds.shows",
  run: (_, { input }: { input: Mark }) => {
    const { raw, busy, reads, quiet, seen, up } = input;
    if (!raw) return !!input.shown;

    // Down only for a row that was itself read as quiet; at work and while a read is out, as it was.
    const proven = () => raw.at !== "" && raw.at === quiet && (busy || raw.updated === seen);
    const held = raw.finished && (reads > 0 || proven());
    return raw.due && (held ? up : true);
  },
});

/**
 * The mark of each agent here and of each lead and doer on a linked host. A mark is down only when the agent's row as
 * it is now was itself read as quiet. An end that was told keeps it up until the human reads it, whatever quiet ends
 * come after. While an end is read, the mark stays as it was.
 */
export const turnEnds = resource({
  label: "paseo.turnEnds",
  depends: {
    run: quietRun,
    step: rowStep,
    judged: rowJudge,
    shows: rowShows,
    stateFile,
    stateWrite,
    textOf,
    jsonOf,
  },
  factory: async (d, { closing, clock }) => {
    const { run, step, judged, shows, stateFile, stateWrite, textOf, jsonOf } = d;
    const marks = new Map<string, Mark>();
    const queues = new Map<string, Queue>();
    const disk = { text: "", writes: Promise.resolve() };
    // one count for all agents: one that left and came back never counts down; `reads`: how many began
    const count = { told: 0, reads: 0 };
    const self = {
      load: async () => {
        const file = stateFile.run({ input: FILE });
        if (!file) return;

        // without what the file held the app starts all the same, and knows no agent
        disk.text = await textOf.run({ input: file }).catch(() => "");
        const read = keptAll.safeParse(jsonOf.run({ input: disk.text }));
        for (const one of read.success ? read.data : []) {
          // one whose read was out as the app stopped got no word: it is told by its next row
          const asked = one.owed ? "" : one.asked;
          marks.set(`${one.server} ${one.agent}`, { ...one, ...counts, asked });
        }
      },

      /** The marks as they are now, in the file; the same again writes nothing. */
      save: () => {
        const text = JSON.stringify([...marks.values()].map((one) => kept.parse(one)));
        if (text === disk.text) return;

        disk.text = text;
        disk.writes = disk.writes
          .then(() =>
            closing.aborted ? undefined : stateWrite.run({ input: { name: FILE, text } }),
          )
          .catch(() => undefined);
      },

      /** A row came: its mark now. What has to be read is read, and `later` gets what it says. */
      take: (came: Came): Marks => {
        const { server, entry } = came;
        const agent = entry.agent.id;
        const key = `${server} ${agent}`;
        const was = marks.get(key);
        const now = step.run({ input: { was, entry } });
        const fresh = {
          server,
          agent,
          up: now.raw.due,
          again: false,
          quiet: "",
          seen: "",
          owed: false,
          // what the agent ended before the app knew it was told as it ended: not again
          asked: `${now.raw.updated} ${now.raw.at}`,
        };
        const mark: Mark = was ?? { ...fresh, ...counts, busy: now.busy, run: now.run };
        marks.set(key, mark);
        /** A row's word on whether its agent is loaded: seen at work stands until a row calls it closed or archived. */
        const works = () => {
          const shut = entry.agent.status === "closed" || !!entry.agent.archivedAt;
          mark.worked = !shut && (mark.worked || now.busy);
          // an unread end on a row at work came after what the human read, maybe with no row of its own
          if (now.busy && now.raw.due && entry.agent.attentionReason !== "permission") {
            mark.fresh = false;
          }
        };
        works();

        /** Whether a run ended with this row; the first row after a start also for one that was read then. */
        const over = () => {
          const ran = mark.busy && !now.busy;
          // what the human read while the app was down needs no word
          return mark.raw ? ran : now.raw.due && ran;
        };
        const ended = over();
        if (ended) mark.ends += 1;

        /** A row came with no unread mark. At rest the human read it, or none was raised: nothing is unread. At
         *  work a new turn may have taken it down, so it stands. */
        const gone = () => {
          mark.again = mark.up;
          // read by the human: at rest, or as they took an unread mark off a working agent
          mark.fresh ||= !now.busy || mark.up;
          if (now.busy) return;

          mark.up = false;
          mark.again = false;
          mark.looks += 1;
        };
        if (was && !now.raw.due) gone();

        Object.assign(mark, now);
        mark.came = came;
        if (was) self.judge(mark, ended);
        return self.settle(mark);
      },

      /** Judges the row as it is: tells it, reads its run, or leaves it. */
      judge: (mark: Mark, ended: boolean) => {
        const { came, raw } = mark;
        if (!came || !raw) return;

        const how = judged.run({ input: { mark, entry: came.entry, ended } });
        if (how === "none") return;

        const run = mark.run;
        // its end is judged now: a later row at rest does not use it
        mark.run = undefined;
        mark.asked = `${raw.updated} ${raw.at}`;
        if (how === "told") return self.tell(mark, mark.looks);

        mark.reads += 1;
        mark.owed = true;
        void self.look(mark, came, run, raw);
      },

      /** An end that is for the human. It stays unread unless they read the mark since; then it says nothing of the
       *  mark as it is now. */
      tell: (mark: Mark, looks: number) => {
        mark.told = count.told += 1;
        if (mark.looks !== looks) return;

        mark.quiet = "";
        mark.again = false;
        if (mark.busy || mark.raw?.due) mark.up = true;
      },

      /** One read of a run. What it says as quiet counts only for the row, list and watch it began with. */
      look: async (mark: Mark, came: Came, run: Run | undefined, raw: Raw) => {
        const { ends, lists, looks } = mark;
        const saw: Saw = { row: raw.updated };
        const began = { order: 0 };
        const turns = async (): Promise<Turns> => {
          began.order = count.reads += 1;
          return { ...run, after: mark.done, fresh: mark.fresh && !!run };
        };
        const quiet = await self.timed(came, turns, saw).catch(() => false);
        // an agent that left the list says nothing any more, also when one of its id is listed again
        if (closing.aborted || marks.get(`${mark.server} ${mark.agent}`) !== mark) return;

        mark.reads -= 1;
        if (!mark.reads) mark.owed = false;

        /** The newest ended turn the read covered is judged now. A read that began later keeps its own. */
        const cover = () => {
          if (!saw.turn || began.order < mark.bound) return;

          mark.bound = began.order;
          mark.done = saw.turn;
          mark.fresh = false;
        };
        /** What the last run's read leaves: a quiet one takes its mark's time, if the row is still the same. One of
         *  an older end, or from before a whole list came, says nothing. */
        const judgedRun = () => {
          if (mark.ends !== ends || mark.lists !== lists) return;
          // the turns judged stay judged, whatever the row says by now
          cover();
          if (!quiet) return;

          mark.quiet = raw.at;
          if (mark.busy || mark.raw?.updated !== raw.updated) return;

          mark.seen = raw.updated;
        };
        if (!quiet) {
          self.tell(mark, looks);
          // it told the mark's end, also when a row changed the agent meanwhile
          if (mark.raw?.at === raw.at) mark.asked = `${mark.raw.updated} ${raw.at}`;
        }
        judgedRun();

        // a row that changed meanwhile is judged for itself
        self.judge(mark, false);
        mark.came?.later(self.settle(mark));
      },

      /** The mark as the row shows it from now on. */
      settle: (mark: Mark): Marks => {
        mark.shown = shows.run({ input: mark });
        self.keep(mark);
        return { attention: mark.shown, ...(mark.told ? { told: mark.told } : {}) };
      },

      /** An agent at work tells its row many times a second, and its mark stays the same: no write then. */
      keep: (mark: Mark) => {
        const text = JSON.stringify(kept.parse(mark));
        if (text === mark.text) return;
        mark.text = text;
        self.save();
      },

      /** One end's read, in its server's line: its time runs from its start. One that waited too long is told. */
      timed: async (came: Came, from: () => Promise<Turns>, saw: Saw) => {
        const { server } = came;
        if (!(await self.place(server))) return false;

        // asked for only now, in the place: places are given in order, so an earlier read is never behind this one
        const turns = await from();

        const stop = { over: false };
        // no further page is asked for once the end was told, nor of an agent that may not be loaded
        const read: ReadPage = (limit, before) =>
          stop.over || !self.loaded(came)
            ? Promise.reject(new Error("Not read"))
            : came.read(limit, before);
        const reading = self.read({ ...came, read }, turns, saw).catch(() => false);
        // the place is free once the page asked for is answered, so no more than AT_ONCE are ever out
        const free = () => self.free(server);
        void Promise.race([reading, clock.sleep(stuckFor, closing)]).then(free, free);
        const late = clock.sleep(readFor, closing).then(() => {
          stop.over = true;
          return false;
        });
        return Promise.race([reading, late]);
      },

      /** Whether Paseo surely has the agent loaded, so that a page of it starts nothing. One that left has no mark. */
      loaded: ({ server, entry }: Came) => !!marks.get(`${server} ${entry.agent.id}`)?.worked,

      /** A place among a server's reads, now or when one is free; false after too long a wait. */
      place: (server: string) => {
        const queue = queues.get(server) ?? { out: 0, next: [] };
        queues.set(server, queue);
        if (queue.out < AT_ONCE) {
          queue.out += 1;
          return Promise.resolve(true);
        }

        const turn = Promise.withResolvers<boolean>();
        queue.next.push(turn.resolve);
        const long = clock.sleep(waitFor, closing).then(() => {
          const at = queue.next.indexOf(turn.resolve);
          if (at >= 0) queue.next.splice(at, 1);
          return false;
        });
        return Promise.race([turn.promise, long]);
      },

      /** A read is done: its place goes to the one that waited longest. */
      free: (server: string) => {
        const queue = queues.get(server);
        if (!queue) return;

        const next = queue.next.shift();
        if (next) next(true);
        else queue.out -= 1;
      },

      /** The run's lines, from its end back, until they say how it reads. */
      read: async (came: Came, turns: Turns, saw: Saw) => {
        const { entry, read } = came;
        const lines: Line[] = [];
        const at: { before?: TimelineCursor; epoch?: string } = {};
        /** Keeps, of the first page, the newest turn, if the page is of the row's own state: it ran no turn then. */
        const see = ({ agent, entries }: TimelinePage) => {
          if ("turn" in saw) return;

          const newest = entries.findLast((one) => one.turnId)?.turnId;
          saw.turn = agent?.updatedAt === saw.row ? newest : undefined;
        };

        /** Nothing more to read: a rewind came between two pages, which are not of one chat any more. */
        const done = (page: TimelinePage) => {
          see(page);
          // the page in hand is still judged; none is asked after it
          if (page.agent?.status === "closed" || page.agent?.archivedAt) {
            self.shut(came.server, entry.agent.id);
          }
          return page.epoch !== at.epoch;
        };
        for (let pages = 0; pages < PAGES; pages++) {
          const page = await read(pages ? PAGE : FIRST, at.before);
          at.epoch ??= page.epoch;
          if (done(page)) return false;

          lines.unshift(
            ...page.entries.map((one): Line => ({
              agent: entry.agent.id,
              id: String(one.seqStart),
              at: one.seqStart,
              item: one.item,
              phase: "complete",
              time: one.timestamp,
              turn: one.turnId,
            })),
          );
          const whole = !page.hasOlder || !page.startCursor;
          const how = run.run({ input: { all: lines, turns, whole } });
          if (how !== "more") return how === "quiet";
          at.before = page.startCursor ?? undefined;
        }
        return false;
      },

      /** No page of the agent is asked until it is seen at work again. */
      shut: (server: string, id: string) => {
        const mark = marks.get(`${server} ${id}`);
        if (mark) mark.worked = false;
      },

      /** A row of one that is nobody's lead or doer now: its mark stays as it was, and its closing stops the reads. */
      unkept: (server: string, agent: Entry["agent"]) => {
        if (agent.status === "closed" || agent.archivedAt) self.shut(server, agent.id);
      },

      /** The agents a server lists now: a mark of one that left goes. */
      only: (server: string, ids: ReadonlySet<string>) => {
        for (const [key, one] of marks) {
          if (one.server !== server) continue;
          // A whole list comes as a watch begins, so rows may have been missed before it: a read that is out
          // says nothing of quiet, no agent is known to be loaded, and none to be read up to its next run.
          if (ids.has(one.agent)) {
            one.lists += 1;
            one.worked = false;
            one.fresh = false;
          } else marks.delete(key);
        }
        self.save();
      },

      /** A linked host is not watched: none of its agents is known to be loaded until it is seen at work again. */
      away: (server: string) => {
        for (const one of marks.values()) if (one.server === server) one.worked = false;
      },

      forget: (server: string, agent: string) => {
        marks.delete(`${server} ${agent}`);
        self.save();
      },
    };

    await self.load();
    return self;
  },
});
