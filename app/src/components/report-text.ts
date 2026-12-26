import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { LegState } from "@/board/contract";

// Mission prints its reports itself: `mission road` (src/mission/ledger-cmds.ts, roadLines) and `mission board`
// (src/mission/board.ts, cmdBoard). So the form of each line is known, and a reply that holds one draws as a road or a
// board (road-fence.tsx, board-fence.tsx). This file reads the text into its parts and draws nothing. A line whose form
// it does not know is kept as text at its place (`loose`), so nothing a report says is lost; and
// tests/report-drift.test.ts runs the real printers through it, so a new form of a line shows there first.

/** A line under a leg for each open stream: its name, its last word, its check. */
export type Step = { stream: string; last: string; tag: string };

/** One leg as printed. holds: what it blocks, or what the answer to an ask shapes; more: how many open streams are not
 *  among its steps, as said; loose: lines of no known form. */
export type RoadLeg = {
  name: string;
  state: LegState | "end";
  proof?: string;
  now: boolean;
  text: string;
  tally: string;
  waits: string;
  asked: string;
  holds: string;
  steps: Step[];
  more: string;
  loose: string[];
  kids: RoadLeg[];
};

/** An agent as the road says it: its short id (or "2 more"), then the rest as said. lost: its host did not answer. */
export type Hand = { id: string; said: string; lost: boolean };

/** What a road says of the mission's agents. torn: the reviewer's place is lost, and what the lead runs; ways: the
 *  commands for the ones with no place, as they are run. */
export type Crew = {
  doers: { count: number; all: number; who: Hand[] } | null;
  reviewers: Hand[];
  torn: string;
  strays: Hand[];
  ways: { word: string; command: string }[];
  said: string[];
};

/** A road. crew: null when it says nothing of the agents. shown: the name people see, when it is not the key; count: of the whole road, or of its round. */
export type Road = {
  key: string;
  shown: string;
  when: string;
  count: { round: string; done: number; all: number; said: string } | null;
  crew: Crew | null;
  notes: string[];
  legs: RoadLeg[];
  foot: string[];
};

/** One mission on a board. all: null when the printer cut the bar, so how many legs there are is not said. */
export type BoardRow = {
  name: string;
  lead: string;
  doer: string;
  gen: string;
  leadRoom: string;
  doerRoom: string;
  road: { done: number; all: number | null; now: string } | null;
  proven: number;
  last: string;
};

/** What waits on the human: the mission and its leg, since when, its card, the question. */
export type Waits = { at: string; since: string; card: string; text: string };

/** A list under the board: its title, its lines; loose: a line that is no title the board has. */
export type BoardPart = { title: string; waits: Waits[]; lines: string[]; loose: boolean };

export type Board = {
  project: string;
  when: string;
  live: number;
  rows: BoardRow[];
  loose: string[];
  parts: BoardPart[];
};

/** The first line of a report says which one it is. Any other code block is not read at all. */
export const reportHead = /^.* · (?:road|board) · /;

/** A part of a line that may be missing. */
const some = z._default(z.string(), "");

/** A longer line is not read: it shows as text. The printer's own go up to about 900 signs today. */
const longest = 4_000;

/**
 * A line's parts by its form; undefined when it has another one. A chat holds any text, so a form reads a line in one
 * pass: no two parts of it can share the same spaces, or a line made for it would hang the tab.
 */
const partsOf = operation({
  label: "report.parts",
  input: z.object({ form: z.instanceof(RegExp), line: z.string() }),
  run: (_, { input: { form, line } }) =>
    line.length > longest ? undefined : form.exec(line)?.groups,
});

/** The first line of a road: `<project>/<slug> · road · <when>`, a renamed one as `<its name> (<project>/<slug>)`. */
const roadHead = /^(?:(?<shown>[^\s/]+\/\S+) \()?(?<key>[^\s/]+\/[^\s)]+)\)? · road · (?<when>.+)$/;

const roadHeadParts = z.object({ shown: some, key: z.string(), when: z.string() });

/** The second: the bar, the round of a long run, how many of how many legs are done, then the rest as said. */
const tally =
  /^[█░]*\s+(?:(?<round>\S+): )?(?<done>\d+) of (?<all>\d+) legs done(?: · (?<said>.*))?$/;

const tallyParts = z.object({
  round: some,
  done: z.coerce.number(),
  all: z.coerce.number(),
  said: some,
});

/** A leg: its mark (two columns), its name, its text; on a branch, after the rail. */
const legLine = /^ {2}(?:│ )?(?<mark>✔☺|✔\?|✔ |▶ |○ |\? |◎ ) (?<name>\S+)(?<said>[^]*)$/;
const legParts = z.object({ mark: z.string(), name: z.string(), said: some });

/** What stands before a leg's text when it is now, and what it waits on, after it. */
const [nowMark, waitsMark] = ["◀ now", " · ⊘ waits on "];

/** What the drawing says without words: a branch's fork and merge, and what the marks mean. */
const silent =
  /^ {2}(?:├─╮|├─╯|✔ = a run passed · ✔\? = done, no run proves it · ✔☺ = the human's word)$/;

/** A stream under a leg; its check as the road says it. */
const stepLine = /^· (?<stream>\S+)\s(?<last>.*)\[(?<tag>no check|todo|\w+ \w+|\w+, not run)\]$/;

const stepParts = z.object({ stream: z.string(), last: z.string(), tag: z.string() });

/** The streams a short road only counts: it stands last, after the newest ones. */
const moreLine = /^· … (?<more>\d+ more open streams?)$/;

const moreParts = z.object({ more: some });

/** What a leg holds, its wrapped lines joined. */
const holdsLine = /^(?:blocks|shapes): \S+ \(\w+\)(?:, \S+ \(\w+\))*$/;

/** What each mark says: the leg's state, and for a done one what proves it. */
const marks = new Map<string, { state: LegState | "end"; proof?: string }>([
  ["✔ ", { state: "done", proof: "a run passed" }],
  ["✔☺", { state: "done", proof: "the human's word" }],
  ["✔?", { state: "done", proof: "done, no run proves it" }],
  ["▶ ", { state: "now" }],
  ["○ ", { state: "next" }],
  ["? ", { state: "ask" }],
  ["◎ ", { state: "end" }],
]);

/** A leg's text, without what the printer puts after it: a parent's tally (`· 1 of 3`), what it waits on, and now. */
const readSaid = operation({
  label: "report.road.said",
  input: z.string(),
  run: (_, { input }): Pick<RoadLeg, "text" | "tally" | "waits" | "now"> => {
    const now = input.trim().endsWith(nowMark);
    const all = now ? input.trim().slice(0, -nowMark.length).trim() : input.trim();
    const [before = "", ...waits] = all.split(waitsMark);
    const [legs = "", tally = ""] = / · (\d+ of \d+)$/.exec(before) ?? [];
    return {
      text: before.slice(0, before.length - legs.length).replace(/^◀ /, ""),
      tally,
      waits: waits.length > 0 ? "waits on " + waits.join(waitsMark) : "",
      now,
    };
  },
});

/** A leg's own line. */
const readLeg = operation({
  label: "report.road.leg",
  input: z.string(),
  depends: { partsOf, readSaid },
  run: ({ partsOf, readSaid }, { input }): RoadLeg | null => {
    const parts = partsOf.run({ input: { form: legLine, line: input } });
    const { data: leg } = legParts.safeParse(parts);
    if (!leg) return null;

    return {
      name: leg.name,
      state: "next",
      ...marks.get(leg.mark),
      ...readSaid.run({ input: leg.said }),
      asked: "",
      holds: "",
      steps: [],
      more: "",
      loose: [],
      kids: [],
    };
  },
});

/** The streams under a leg, how many more it has, and the lines that are neither. */
const readStreams = operation({
  label: "report.road.streams",
  input: z.array(z.string()),
  depends: { partsOf },
  run: ({ partsOf }, { input }): Pick<RoadLeg, "steps" | "more"> & { words: string[] } => {
    const steps: Step[] = [];
    const more: string[] = [];
    const words: string[] = [];
    for (const line of input) {
      const said = line.replace(/^ {2}│/, "").trim();
      const parts = partsOf.run({ input: { form: stepLine, line: said } });
      const { data: step } = stepParts.safeParse(parts);
      const counted = partsOf.run({ input: { form: moreLine, line: said } });

      if (step) steps.push({ ...step, last: step.last.trim() });
      else if (counted) more.push(moreParts.parse(counted).more);
      else words.push(said);
    }
    return { steps, more: more.join(" · "), words };
  },
});

/** The lines under a leg: its streams; what it holds, over as many lines as it takes; an ask's question. */
const readUnder = operation({
  label: "report.road.under",
  input: z.object({ lines: z.array(z.string()), ask: z.boolean() }),
  depends: { readStreams },
  run: (
    { readStreams },
    { input },
  ): Pick<RoadLeg, "asked" | "holds" | "steps" | "more" | "loose"> => {
    const { words, ...streams } = readStreams.run({ input: input.lines });

    // what it holds stands last, from the last line that starts so
    const from = words.findLastIndex((one) => /^(?:blocks|shapes): /.test(one));
    const holds = from < 0 ? "" : words.slice(from).join(" ");
    const held = holdsLine.test(holds);
    const rest = held ? words.slice(0, from) : words;
    return {
      ...streams,
      holds: held ? holds : "",
      asked: input.ask ? rest.join(" ") : "",
      loose: input.ask ? [] : rest,
    };
  },
});

/** How many doers of the most a mission can have, then each one after a dot. */
const doersLine = /^doers (?<count>\d+) of (?<all>\d+): (?<who>.+)$/;

const doersParts = z.object({ count: z.coerce.number(), all: z.coerce.number(), who: z.string() });

/** One agent: its short id, how it is and where; its host's name can hold spaces. */
const handForm = /^(?<id>[\w-]+),? (?<said>.+)$/;

/** The mission's reviewer, as a doer is said but with no branch. */
const reviewerLine = /^reviewer: (?<who>.+)$/;

const reviewerParts = z.object({ who: z.string() });

/** The reviewer's place is lost: no verdict counts until the lead has run its command. */
const tornLine =
  /^the reviewer's place of \S+ (?:is gone|does not read): no verdict until the lead runs mission doer start .+$/;

/** An agent that Mission gave no place; the ones over ten stand in one line. */
const strayLine = /^not registered: (?<id>\d+ more|[\w-]+):? (?<said>.+)$/;

const handParts = z.object({ id: z.string(), said: z.string() });

/** The two commands for an agent with no place. */
const waysLine =
  /^adopt it: (?<adopt>mission doer adopt .+) · or end it: (?<close>mission doer close .+)$/;

const waysParts = z.object({ adopt: z.string(), close: z.string() });

/** What needs no form of its own: it is said as it stands, under the agents. */
const crewWords =
  /^(?:chats for the human: \d+ \([\w, -]+\)|agents as seen at .+ UTC: the controller has not looked since)$/;

/** One agent of a line, by its form. */
const readHand = operation({
  label: "report.road.hand",
  input: z.object({ form: z.instanceof(RegExp), line: z.string() }),
  depends: { partsOf },
  run: ({ partsOf }, { input }): Hand | undefined => {
    const { data: one } = handParts.safeParse(partsOf.run({ input }));
    return one && { ...one, lost: /^host .+ lost/.test(one.said) };
  },
});

/** The agents of one line, a dot between them; none when one of them has another form. */
const readHands = operation({
  label: "report.road.hands",
  input: z.string(),
  depends: { readHand },
  run: ({ readHand }, { input }): Hand[] => {
    const each = input.split(" · ");
    const who = each.flatMap((line) => readHand.run({ input: { form: handForm, line } }) ?? []);
    return who.length === each.length ? who : [];
  },
});

/** The line that counts the doers; null when it has another form, or one of its agents has. */
const readDoers = operation({
  label: "report.road.doers",
  input: z.string(),
  depends: { partsOf, readHands },
  run: ({ partsOf, readHands }, { input }): Crew["doers"] => {
    const parts = partsOf.run({ input: { form: doersLine, line: input } });
    const { data: doers } = doersParts.safeParse(parts);
    if (!doers) return null;

    const who = readHands.run({ input: doers.who });
    return who.length > 0 ? { ...doers, who } : null;
  },
});

/** The line that names the reviewer; none when it has another form. */
const readReviewer = operation({
  label: "report.road.reviewer",
  input: z.string(),
  depends: { partsOf, readHands },
  run: ({ partsOf, readHands }, { input }): Hand[] => {
    const parts = partsOf.run({ input: { form: reviewerLine, line: input } });
    const { data: reviewer } = reviewerParts.safeParse(parts);
    return reviewer ? readHands.run({ input: reviewer.who }) : [];
  },
});

/** One line on the mission's agents, put in its place; false when it is none of today's forms. */
const readCrewLine = operation({
  label: "report.road.crew.line",
  input: z.object({ crew: z.custom<Crew>(), line: z.string() }),
  depends: { partsOf, readHand, readDoers, readReviewer },
  run: ({ partsOf, readHand, readDoers, readReviewer }, { input: { crew, line } }): boolean => {
    const doers = readDoers.run({ input: line });
    if (doers) crew.doers = doers;

    const reviewers = readReviewer.run({ input: line });
    crew.reviewers.push(...reviewers);

    const torn = tornLine.test(line);
    if (torn) crew.torn = line;

    const stray = readHand.run({ input: { form: strayLine, line } });
    if (stray) crew.strays.push(stray);

    const parts = partsOf.run({ input: { form: waysLine, line } });
    const { data: ways } = waysParts.safeParse(parts);
    if (ways) {
      crew.ways.push({ word: "adopt it", command: ways.adopt });
      crew.ways.push({ word: "or end it", command: ways.close });
    }

    const words = crewWords.test(line);
    if (words) crew.said.push(line);
    return [doers, reviewers.length, torn, stray, ways, words].some(Boolean);
  },
});

/** The lines before the legs: what they say of the agents, and the rest, as said. */
const readCrew = operation({
  label: "report.road.crew",
  input: z.array(z.string()),
  depends: { readCrewLine },
  run: ({ readCrewLine }, { input }): Pick<Road, "crew" | "notes"> => {
    const crew: Crew = {
      ...{ doers: null, reviewers: [], torn: "" },
      ...{ strays: [], ways: [], said: [] },
    };
    const notes = input.filter((line) => !readCrewLine.run({ input: { crew, line } }));
    return { crew: notes.length < input.length ? crew : null, notes };
  },
});

/** The legs, each with the lines under it and the legs of its branch; what stands before the first and after the end. */
const readLegs = operation({
  label: "report.road.legs",
  input: z.array(z.string()),
  depends: { readLeg, readUnder, readCrew },
  run: (
    { readLeg, readUnder, readCrew },
    { input },
  ): Pick<Road, "crew" | "notes" | "legs" | "foot"> => {
    const notes: string[] = [];
    const foot: string[] = [];
    const flat: { leg: RoadLeg; kid: boolean; under: string[] }[] = [];
    for (const line of input.filter((one) => one.trim() !== "" && !silent.test(one))) {
      const leg = readLeg.run({ input: line });
      const last = flat.at(-1);
      if (leg) flat.push({ leg, kid: line.startsWith("  │"), under: [] });
      else if (!last) notes.push(line.trim());
      else if (last.leg.state === "end") foot.push(line.trim());
      else last.under.push(line);
    }

    const legs: RoadLeg[] = [];
    for (const { leg, kid, under } of flat) {
      const ask = leg.state === "ask";
      const whole = { ...leg, ...readUnder.run({ input: { lines: under, ask } }) };
      const parent = legs.at(-1);
      if (kid && parent) parent.kids.push(whole);
      else legs.push(whole);
    }
    return { ...readCrew.run({ input: notes }), legs, foot };
  },
});

/** A road's text, or null when its first line is none. */
const readRoad = operation({
  label: "report.road",
  input: z.string(),
  depends: { partsOf, readLegs },
  run: ({ partsOf, readLegs }, { input }): Road | null => {
    const [first = "", second = "", ...lines] = input.split("\n");
    const parts = partsOf.run({ input: { form: roadHead, line: first } });
    const { data: head } = roadHeadParts.safeParse(parts);
    if (!head) return null;

    const counted = partsOf.run({ input: { form: tally, line: second } });
    const { data: count = null } = tallyParts.safeParse(counted);
    return {
      ...head,
      count,
      ...readLegs.run({ input: count ? lines : [second, ...lines] }),
    };
  },
});

/** The first line of a board, and the names of its columns. */
const boardHead = /^(?<project>\S+|all projects) · board · (?<when>.+) · (?<live>\d+) live leads$/;

const boardHeadParts = z.object({
  project: z.string(),
  when: z.string(),
  live: z.coerce.number(),
});

const columns = /^ {2}MISSION +LEAD +DOER +GEN +CTX +ROAD +PROVEN +LAST LINE$/;

/** One mission: its name, lead, doer (its id and how it is), generation, contexts, road, proven of done, last line. */
const boardRow =
  /^ {2}(?<name>\S+) +(?<lead>\S+) +(?:-|(?<doer>\S+ \S+)) +(?<gen>\S+) +(?<leadRoom>\d+k!?)\/(?:-|(?<doerRoom>\d+k!?)) (?<road>.*) (?<proven>\d+)\/(?<done>\d+) +(?:-|(?<last>\d+ (?:min|h)))$/;

const boardRowParts = z.object({
  name: z.string(),
  lead: z.string(),
  doer: some,
  gen: z.string(),
  leadRoom: z.string(),
  doerRoom: some,
  road: z.string(),
  proven: z.coerce.number(),
  done: z.coerce.number(),
  last: some,
});

/** A mission's road: a bar of a sign a leg, the count, the legs that are now. The printer cuts a long one. */
const bar = /^(?<legs>[█░]*)(?<cut>…$)?(?:.* ▶(?:-$|(?<now>.*)))?/;
const barParts = z.object({ legs: some, cut: some, now: some });

/** Every title a list under the board can have; some say it all in their one line. */
const titles = [
  /^Waits on you \(\d+, the oldest first\):$/,
  /^Waits on you: nothing$/,
  /^Answered by you, but the lead has not moved the leg yet \(\d+\)\. /,
  /^Sent, no ledger line from the lead after it \(\d+\):$/,
  /^Checks that passed before and fail now, or time out \(\d+\):$/,
  /^Open streams whose check does not pass yet: /,
  /^No road yet: /,
  /^Ledger lines in 48 h, no live lead: /,
  /^! = context at 80% of the window$/,
  /^PROVEN = /,
];

/** What waits on the human. What it says of its card can hold a `: ` of its own, in brackets. */
const waitsLine =
  /^ {2}(?<at>\S+ \S+) · (?<since>-|\d+ (?:min|h)) · (?<card>card \(.*?\)|.*?): (?<text>.*)$/;

const waitsParts = z.object({
  at: z.string(),
  since: z.string(),
  card: z.string(),
  text: z.string(),
});

/** One mission's line. */
const readRow = operation({
  label: "report.board.row",
  input: z.string(),
  depends: { partsOf },
  run: ({ partsOf }, { input }): BoardRow | null => {
    const parts = partsOf.run({ input: { form: boardRow, line: input } });
    const { data: read } = boardRowParts.safeParse(parts);
    if (!read) return null;

    const { done, ...row } = read;
    const road = read.road.trim();
    if (road === "no road") return { ...row, road: null };

    const { legs, cut, now } = barParts.parse(bar.exec(road)?.groups);
    return { ...row, road: { done, all: cut ? null : legs.length, now } };
  },
});

/** The lists under the board: a title, and the indented lines under it. */
const readParts = operation({
  label: "report.board.parts",
  input: z.array(z.string()),
  depends: { partsOf },
  run: ({ partsOf }, { input }): BoardPart[] => {
    const parts: BoardPart[] = [];
    for (const line of input.filter((one) => one.trim() !== "")) {
      const part = parts.at(-1);
      if (!line.startsWith("  ") || !part) {
        const loose = !titles.some((one) => one.test(line));
        parts.push({ title: line.trim(), waits: [], lines: [], loose });
        continue;
      }

      const asked = partsOf.run({ input: { form: waitsLine, line } });
      const { data: waits } = waitsParts.safeParse(asked);
      if (waits && part.title.startsWith("Waits on you")) part.waits.push(waits);
      else part.lines.push(line.trim());
    }
    return parts;
  },
});

/** A board's text, or null when its first line is none, or its columns are not today's: an old one stands in line as
 *  code, and would lose that drawn. */
const readBoard = operation({
  label: "report.board",
  input: z.string(),
  depends: { partsOf, readRow, readParts },
  run: ({ partsOf, readRow, readParts }, { input }): Board | null => {
    const [first = "", second = "", ...lines] = input.split("\n");
    const parts = partsOf.run({ input: { form: boardHead, line: first } });
    const { data: head } = boardHeadParts.safeParse(parts);
    if (!head || !columns.test(second)) return null;

    // the missions stand up to the first empty line, or up to a list when a chat dropped that line
    const end = lines.findIndex((one) => !one.startsWith("  "));
    const table = end < 0 ? lines : lines.slice(0, end);
    const read = table.map((line) => ({ line, row: readRow.run({ input: line }) }));
    return {
      ...head,
      rows: read.flatMap(({ row }) => (row ? [row] : [])),
      loose: read.flatMap(({ line, row }) => (row ? [] : [line.trim()])),
      parts: readParts.run({ input: end < 0 ? [] : lines.slice(end) }),
    };
  },
});

/** Reads what a code block of a reply holds: a road, a board, or null for any other code. */
export const reportText = resource({
  label: "report.text",
  depends: { readRoad, readBoard },
  factory: ({ readRoad, readBoard }) => ({
    road: (text: string) => readRoad.run({ input: text }),
    board: (text: string) => readBoard.run({ input: text }),
  }),
});
