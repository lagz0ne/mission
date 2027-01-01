import { isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";
import { resource } from "@tinkered/core";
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

/** What the end of a run decides on its agent's row. */
type Marks = Pick<Agent, "attention" | "told">;

/** Reads a page of an agent's lines, as the link does: the newest, or those before a cursor. */
type ReadPage = (limit: number, before?: TimelineCursor) => Promise<TimelinePage>;

/** A row as it came: whose it is, and how to read its chat and to change the row later. */
type Came = { server: string; entry: Entry; read: ReadPage; later: (marks: Marks) => void };

/** What the daemon says of an agent's unread mark. `at`: when it was raised. */
type Raw = { busy: boolean; due: boolean; finished: boolean; at: string };

/** The turns of a run, by id: the first and the last. Turns that wait in line start with no rest between them. */
type Run = { first: string; last: string };

const kept = z.object({
  server: z.string(),
  agent: z.string(),
  /** it works now, or did when this was written */
  busy: z.boolean(),
  /** the mark the row shows */
  shown: z.boolean(),
  /** the mark it showed before the run that is now, or the last one */
  before: z.boolean(),
  /** the time of a mark that a quiet end raised; "": none */
  quiet: z.string(),
});

const keptAll = z.array(kept);

/** An agent's mark. `reads`: the ends that are read now. `told`: as its row has it; 0: none. `text`: as last kept. */
type Mark = z.infer<typeof kept> & {
  raw?: Raw;
  run?: Run;
  reads: number;
  told: number;
  text: string;
};

/** The lines a first page and each older one ask for, how many pages at most, and how long a read may take (ms). */
const FIRST = 40;
const PAGE = 100;
const PAGES = 6;
export const readFor = 10_000;

/** The file the marks are kept in, so a restart of the app raises none that a quiet end left down. */
const FILE = "turn-ends.json";

/** Does a run read as quiet? `more`: the lines so far do not say. */
export const quietRun = resource({
  label: "paseo.turnEnds.run",
  depends: { rules: quietRules },
  factory: ({ rules }) => {
    const self = {
      line: (agent: string, entry: TimelinePage["entries"][number]): Line => ({
        agent,
        id: String(entry.seqStart),
        at: entry.seqStart,
        item: entry.item,
        phase: "complete",
        time: entry.timestamp,
        turn: entry.turnId,
      }),

      /** Where the run's first line is, its prompt with it: a prompt can come without its turn's id. */
      start: (all: readonly Line[], first: string) => {
        const at = all.findIndex((line) => line.turn === first);
        const prompt = all[at - 1];
        return prompt && !prompt.turn && isTimelineTurnTrigger(prompt.item) ? at - 1 : at;
      },

      /** Is the turn before the run here from its start? A wait that stands is told from a new one by that turn. */
      prior: (all: readonly Line[], from: number) => {
        const turn = all[from - 1]?.turn;
        return turn !== undefined && all.slice(0, from).some((line) => line.turn !== turn);
      },

      /** The chat up to the run's end; empty: the end is not in it. */
      upTo: (all: readonly Line[], last: string): Line[] => {
        const at = all.findLastIndex((line) => line.turn === last);
        const end = all[at];
        return end ? [...all.slice(0, at), { ...end, ended: true }] : [];
      },

      /** Is the last reply alone for the human? Most ends are, and nothing older has to be read then. */
      open: (lines: readonly Line[]) => {
        const said = lines.findLast((line) => line.item.type === "assistant_message");
        if (!said) return false;

        const fact = rules.fact(said);
        return !fact.safe && !fact.soft;
      },

      /** Do the lines go back far enough? With a wait in the run, the turn before it too. */
      enough: (lines: readonly Line[], from: number) => {
        if (from < 1) return false;
        const waits = lines.slice(from).some((line) => rules.fact(line).waits?.length);
        return !waits || self.prior(lines, from);
      },

      /** What the lines up to the run's end say. `whole`: the chat has no older ones. */
      read: (all: readonly Line[], run: Run, whole: boolean): "quiet" | "told" | "more" => {
        const lines = self.upTo(all, run.last);
        if (lines.length === 0 || self.open(lines)) return "told";

        const from = self.start(lines, run.first);
        if (!whole && !self.enough(lines, from)) return "more";
        if (from < 0) return "told";

        const folds = rules.turns(lines);
        const folded = ({ at }: Line) => folds.some(([a, b]) => a <= at && at <= b);
        return lines.slice(from).every(folded) ? "quiet" : "told";
      },
    };
    return self;
  },
});

/**
 * The mark of each agent here and of each lead and doer on a linked host. A quiet end leaves the mark as it was before
 * the run: one the human had not read stays, and none comes. While the end is read, the mark stays as it was too.
 */
export const turnEnds = resource({
  label: "paseo.turnEnds",
  depends: { run: quietRun, stateFile, stateWrite, textOf, jsonOf },
  factory: async ({ run, stateFile, stateWrite, textOf, jsonOf }, { closing, clock }) => {
    const marks = new Map<string, Mark>();
    const disk = { text: "", writes: Promise.resolve() };
    // one count for all agents: one that left and came back never counts down
    const count = { told: 0 };
    const self = {
      load: async () => {
        const file = stateFile.run({ input: FILE });
        if (!file) return;

        disk.text = await textOf.run({ input: file });
        const read = keptAll.safeParse(jsonOf.run({ input: disk.text }));
        for (const one of read.success ? read.data : []) {
          marks.set(`${one.server} ${one.agent}`, { ...one, reads: 0, told: 0, text: "" });
        }
      },

      /** The marks as they are now, in the file; the same again writes nothing. */
      save: () => {
        const all = [...marks.values()]
          .filter((one) => one.busy || one.shown || one.before || one.quiet)
          .map((one) => kept.parse(one));
        const text = JSON.stringify(all);
        if (text === disk.text) return;

        disk.text = text;
        disk.writes = disk.writes
          .then(() =>
            closing.aborted ? undefined : stateWrite.run({ input: { name: FILE, text } }),
          )
          .catch(() => undefined);
      },

      raw: ({ agent }: Entry): Raw => ({
        busy: agent.status === "running",
        due: agent.requiresAttention ?? false,
        finished: agent.attentionReason === "finished",
        at: agent.attentionTimestamp ?? "",
      }),

      /** The mark to show: what Paseo says, but for an end that is quiet or still read. */
      shown: (mark: Mark, raw: Raw) => {
        if (!raw.due || !raw.finished) return raw.due;
        const held = mark.reads > 0 || (raw.at !== "" && raw.at === mark.quiet);
        return held ? mark.before : true;
      },

      /** The run's turns with the one that is now; a run that starts has one. */
      grown: (run: Run | undefined, { agent }: Entry): Run | undefined => {
        const now = agent.activeTurn?.turnId;
        return now ? { first: run?.first ?? now, last: now } : run;
      },

      /** A row came: its marks now. The end of a run is read, and `later` gets what it says. */
      take: (came: Came): Marks => {
        const { server, entry } = came;
        const { agent } = entry;
        const key = `${server} ${agent.id}`;
        const raw = self.raw(entry);
        const fresh = { server, agent: agent.id, quiet: "", reads: 0, told: 0, text: "" };
        const mark: Mark = marks.get(key) ?? {
          ...fresh,
          busy: raw.busy,
          shown: raw.due,
          before: raw.due,
        };
        marks.set(key, mark);

        const was = { ...mark };
        if (raw.busy && !was.busy) Object.assign(mark, { before: mark.shown, run: undefined });
        if (self.cleared(was, raw)) mark.before = false;
        if (raw.busy) mark.run = self.grown(mark.run, entry);
        Object.assign(mark, { busy: raw.busy, raw });
        if (was.busy && !raw.busy) self.ended(came, mark, raw, was.raw !== undefined);

        self.settle(mark);
        return self.marks(mark);
      },

      /** Did the human read it elsewhere, at rest or in the middle of a run? A run that starts clears the mark too. */
      cleared: (was: Mark, raw: Raw) => {
        if (raw.due || was.busy !== raw.busy) return false;
        return !raw.busy || was.raw?.due === true;
      },

      /** The mark as the row shows it from now on, kept in the file. */
      settle: (mark: Mark) => {
        if (mark.raw) mark.shown = self.shown(mark, mark.raw);

        // an agent at work tells its row many times a second, and its mark stays the same
        const text = JSON.stringify(kept.parse(mark));
        if (text === mark.text) return;
        mark.text = text;
        self.save();
      },

      marks: (mark: Mark): Marks => ({
        attention: mark.shown,
        ...(mark.told ? { told: mark.told } : {}),
      }),

      /** A run ended. One that failed, closed, or waits on a permission is for the human as it is: nothing to read. */
      ended: (came: Came, mark: Mark, raw: Raw, live: boolean) => {
        const { agent } = came.entry;
        // a failure has its own word
        if (agent.status === "error") return;

        const plain =
          agent.status !== "idle" ||
          agent.pendingPermissions.length > 0 ||
          (raw.due && !raw.finished);
        if (plain || !mark.run) return self.tell(mark, live);

        mark.reads += 1;
        void self.judge(came, mark, mark.run, raw.at, live);
      },

      /** An end that is for the human. One that came while the app was down counts for the mark alone, as it was. */
      tell: (mark: Mark, live: boolean) => {
        mark.quiet = "";
        if (live) mark.told = count.told += 1;
      },

      judge: async (came: Came, mark: Mark, turns: Run, at: string, live: boolean) => {
        const told = mark.told;
        const late = clock.sleep(readFor, closing).then(() => false);
        const quiet = await Promise.race([self.read(came, turns), late]).catch(() => false);
        if (closing.aborted) return;

        mark.reads -= 1;
        if (!quiet) self.tell(mark, live);
        // a later end that was told meanwhile can have the same mark: that one stays up
        else if (mark.told === told) mark.quiet = at;
        // the next run began meanwhile: this end is what stood before it
        if (!quiet && mark.busy && at) mark.before = true;
        self.settle(mark);
        came.later(self.marks(mark));
      },

      /** The run's lines, from its end back, until they say how it reads. */
      read: async ({ entry, read }: Came, turns: Run) => {
        const lines: Line[] = [];
        const at: { before?: TimelineCursor; epoch?: string } = {};
        for (let pages = 0; pages < PAGES; pages++) {
          const page = await read(pages ? PAGE : FIRST, at.before);
          at.epoch ??= page.epoch;
          // a rewind between two pages: they are not of one chat any more
          if (page.epoch !== at.epoch) return false;

          lines.unshift(...page.entries.map((one) => run.line(entry.agent.id, one)));
          const whole = !page.hasOlder || !page.startCursor;
          const how = run.read(lines, turns, whole);
          if (how !== "more") return how === "quiet";
          at.before = page.startCursor ?? undefined;
        }
        return false;
      },

      /** The agents a server lists now: a mark of one that left goes. */
      only: (server: string, ids: ReadonlySet<string>) => {
        for (const [key, one] of marks) {
          if (one.server === server && !ids.has(one.agent)) marks.delete(key);
        }
        self.save();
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
