import { resource, data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

/** The states of a leg on the road, in the ledger's words. */
export const legStates = ["done", "now", "next", "ask", "cut"] as const;
export const legState = z.enum(legStates);

export type LegState = z.infer<typeof legState>;

/**
 * One leg: its name, its state, its text, and when it got that state. A leg under a leg (`--under`, one level) names its
 * parent; a leg that waits on legs (`--waits`) names them. Both are left out when there are none.
 */
export const leg = z.object({
  leg: z.string(),
  state: legState,
  text: z.string(),
  /** Last leg entry, including edits that kept the state. */
  textAt: z.optional(z.string()),
  since: z.string(),
  under: z.optional(z.string()),
  waits: z.optional(z.array(z.string())),
  /** An ask whose answer is on its leg (a human: note after since): when it came. Left out when none. */
  answered: z.optional(z.string()),
});

export type Leg = z.infer<typeof leg>;

/**
 * The leg that matters on a mission's row and its line: the ask (and how many more wait), else the
 * now leg and what its lead wrote last on it, else the last leg.
 */
export const focus = z.object({ leg: z.string(), text: z.string(), more: z.number() });

/**
 * Something that landed on a mission, for the home's journal: a stream its lead closed (what it was for, what the
 * close says, the check's result and proof at close) or a leg it marked done (its name and text).
 */
export const landed = z.object({
  at: z.string(),
  kind: z.enum(["ship", "leg", "retire"]),
  leg: z.string(),
  title: z.string(),
  text: z.string(),
  result: z.string(),
  proof: z.string(),
});

export type Landed = z.infer<typeof landed>;

/** How many landed entries each mission keeps, the newest. */
export const landedMax = 8;

/**
 * One mission of a project: its road, the state its row shows, its last ledger time, its focus, and what landed on it
 * last (none for a board that does not read it).
 */
export const mission = z.object({
  project: z.string(),
  slug: z.string(),
  legs: z.array(leg),
  accountWait: z.optional(z.string()),
  state: legState,
  last: z.string(),
  focus,
  landed: z.optional(z.array(landed)),
  /** When it was retired, while it is (no lead has written since); "" when not. */
  retired: z.optional(z.string()),
  /** A long run: its ledger says "run: long" (mission new --long, new-new). Left out for one until done. */
  long: z.optional(z.boolean()),
  /** Works in the main checkout: its ledger says "checkout: main" last (mission new --main, new-new). Left out for a
   *  worktree, and for a mission from before that says neither. */
  main: z.optional(z.boolean()),
  /** The linked host its lead runs on, by name: its ledger's last "host: <name>" step (mission start --host). Left out
   *  for one here, and for a mission whose ledger names none. */
  host: z.optional(z.string()),
  /** Its open streams: each one's leg, who opened it (the ledger's `by`, `paseo-<first 7 of the agent id>`) and when.
   *  A doer's row names the leg it holds by them (pair-phone). Left out when none is open. */
  open: z.optional(
    z.array(z.object({ stream: z.string(), leg: z.string(), by: z.string(), at: z.string() })),
  ),
});

export type Mission = z.infer<typeof mission>;

/** What waits on the human: a leg in state ask. */
export const ask = z.object({
  project: z.string(),
  slug: z.string(),
  leg: z.string(),
  text: z.string(),
  since: z.string(),
  /** When its answer came (the leg's answered), left out when none. */
  answered: z.optional(z.string()),
});

export type Ask = z.infer<typeof ask>;

export const project = z.object({ name: z.string(), missions: z.array(mission) });

export type Project = z.infer<typeof project>;

export const board = z.object({ projects: z.array(project), asks: z.array(ask) });

export type Board = z.infer<typeof board>;

/** Every mission, by its project and slug. The server writes it as a ledger changes; a tab reads it live. */
export const missions = data({
  label: "board.missions",
  mode: "keyed",
  parse: mission,
  key: (one: Mission) => ({ project: one.project, slug: one.slug }),
});

/** The live board: `missions`, served to each tab that reads it. */
export const firstStarts = data({
  label: "board.firstStarts",
  mode: "keyed",
  key: (one: { project: string; slug: string }) => ({ project: one.project, slug: one.slug }),
});

/**
 * A pin that stands over the message box of a mission's chat, or of a project's chat (slug "reporter"): its name, its
 * line, its card (chat text, "" for none), the leg it is about ("" for none), and who wrote it last and when.
 */
export const pin = z.object({
  pin: z.string(),
  text: z.string(),
  card: z.string(),
  /** It has a card, but its file is gone. Left out when not. */
  gone: z.optional(z.boolean()),
  leg: z.string(),
  by: z.string(),
  at: z.string(),
});

export type Pin = z.infer<typeof pin>;

/** The pins of one chat, the newest first. */
const chatPins = z.object({ project: z.string(), slug: z.string(), pins: z.array(pin) });

export type ChatPins = z.infer<typeof chatPins>;

/** The chats with a pin: a member of its own for each, so a card goes only to a tab that shows its chat. */
export const pins = data({
  label: "board.pins",
  mode: "keyed",
  parse: chatPins,
  key: (one: ChatPins) => ({ project: one.project, slug: one.slug }),
});

/** A mission by its key. */
const place = z.object({ project: z.string(), slug: z.string() });

/**
 * An old name of a mission (names.json, `shared/names.ts`): where it leads. `own`: it has its own old ledger, as a
 * mission merged into another; its road stays there to read.
 */
export const formerName = z.extend(place, { to: place, own: z.boolean() });

export type FormerName = z.infer<typeof formerName>;

/** The old names of the missions, each by its own project and slug. */
export const formerNames = data({
  label: "board.formerNames",
  mode: "keyed",
  parse: formerName,
  key: (one: FormerName) => ({ project: one.project, slug: one.slug }),
});

/**
 * A place in a chat: its agent, that agent's server ("" for this one), its number in the timeline (which counts only in
 * its epoch: Paseo can number a chat anew), and when.
 */
const chatPlace = z.object({
  agent: z.string(),
  server: z.string(),
  epoch: z.string(),
  seq: z.number(),
  at: z.string(),
});

/**
 * A question of the human in a chat that another message came after. `text`: its start, for its row (`cut`: there is
 * more; the whole one is at its place). `pinned`: it stands over the message box, so it has no answer and the human did
 * not unpin it. `answer`: the place of its answer. `missed`: a reply that may be its answer, but nothing says so.
 * `fresh`: its answer was not opened yet.
 */
export const question = z.extend(chatPlace, {
  id: z.string(),
  text: z.string(),
  cut: z.boolean(),
  pinned: z.boolean(),
  answer: z.optional(chatPlace),
  missed: z.optional(chatPlace),
  fresh: z.boolean(),
});

export type Question = z.infer<typeof question>;

/** A chat's key, as the questions name it: "<project>/<slug>", or a doer's "<server> <id>". */
export const chatKey = z.string().check(z.regex(/^[^/ ]*[/ ][^/ ]+$/));

const chatQuestions = z.object({ chat: chatKey, questions: z.array(question) });

export type ChatQuestions = z.infer<typeof chatQuestions>;

/**
 * The human's questions, a member for each chat that has one, the newest question first: a mission's chat
 * ("<project>/<slug>", a new lead has the same one), Project chat ("<project>/reporter"), and a doer's ("<server> <id>").
 */
export const questions = data({
  label: "board.questions",
  mode: "keyed",
  parse: chatQuestions,
  key: (one: ChatQuestions) => ({ chat: one.chat }),
});

export const boardLive = remoteData({ missions, firstStarts, pins, formerNames, questions });

/** A note on a leg: when, and what. */
export const note = z.object({ at: z.string(), text: z.string() });

/** A stream on a leg: open or closed, its last line, its check and the check's last result. */
export const stream = z.object({
  stream: z.string(),
  open: z.boolean(),
  at: z.string(),
  last: z.string(),
  check: z.string(),
  proof: z.string(),
  result: z.string(),
  resultAt: z.string(),
});

/** A leg in full: its goal (its first text), its last word, its notes (newest first), its streams. */
export const legDetail = z.object({
  leg: z.string(),
  state: legState,
  goal: z.string(),
  text: z.string(),
  since: z.string(),
  under: z.optional(z.string()),
  waits: z.optional(z.array(z.string())),
  notes: z.array(note),
  streams: z.array(stream),
});

export type LegDetail = z.infer<typeof legDetail>;

/** One mission in full, as `mission leg show` reads each of its legs; `missing` for no such ledger. */
export const detail = z.union([
  z.object({
    kind: z.literal("found"),
    project: z.string(),
    slug: z.string(),
    legs: z.array(legDetail),
    host: z.optional(z.string()),
  }),
  z.object({ kind: z.literal("missing") }),
]);

export type Detail = z.infer<typeof detail>;

/** What an answer comes to: kept on the leg, or refused (no such leg on the road, or a cut one). */
export const answered = z.union([
  z.object({ kind: z.literal("noted") }),
  z.object({ kind: z.literal("refused"), why: z.string() }),
]);

/** An answer is a note: `mission note` keeps at most 1000 signs, and "human: " takes 7 of them. */
export const answerMax = 993;

/** A mission's lifecycle, as the command line runs it: a new mission with its goal, a new lead from its handoff, a
 *  retire, a worktree. */
export const lifecycle = ["new", "start", "retire", "worktree"] as const;

export type Lifecycle = (typeof lifecycle)[number];

/** A mission's doer, as the command line runs it (mission doer): start one with a brief, stop (end) it, set its model,
 *  effort or mode. */

/** A project or a slug as the command line takes it: no slash, and no dash first (it would read as an option). */
export const word = z.string().check(z.regex(/^[a-z0-9][a-z0-9._-]{0,63}$/));

export const doerCommands = ["start", "stop", "set"] as const;

export type DoerCommand = (typeof doerCommands)[number];

/** A doer's brief: needed to start one; long enough for a goal and a first word, short enough for one command line. */
export const briefMax = 4000;

/** An agent's id, as Paseo makes it (a doer named with --id). */
const agentWord = z.string().check(z.regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/));

/** A model, an effort or a mode as the command line takes it: one word, no dash first (it would read as an option). */
const choiceWord = z.string().check(z.regex(/^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/));

/** What a doer command takes (doer.run): its words go to mission doer as they are, so each is checked here. */
export const doerRun = z.object({
  command: z.enum(doerCommands),
  project: word,
  slug: word,
  // a second live doer named (stop, set); none: the CLI's one
  id: z.optional(agentWord),
  // start only: needed there
  brief: z.optional(
    z.string().check(
      z.trim(),
      z.minLength(1),
      z.maxLength(briefMax),
      // mission doer reads each word that starts with -- as an option: such a brief would not start the doer
      z.refine((text) => !text.startsWith("--"), "A brief cannot start with --."),
    ),
  ),
  // start: provider/model; set: the model alone, of the doer's own provider
  model: z.optional(choiceWord),
  effort: z.optional(choiceWord),
  mode: z.optional(choiceWord),
});

/**
 * The projects of the mission config file, each with its folder, and the folder most of them sit in: where a new one
 * goes unless you say otherwise.
 */
export const projectList = z.object({
  least: z.optional(z.boolean()),
  farDoer: z.optional(z.boolean()),
  projects: z.array(z.object({ name: z.string(), dir: z.string() })),
  parent: z.string(),
});

/** A project put in the mission config file, or why not. */
export const projectAdded = z.union([
  z.object({ kind: z.literal("added"), name: z.string(), dir: z.string() }),
  z.object({ kind: z.literal("failed"), why: z.string() }),
]);

/** A goal: `mission new` takes one line of words. */
export const goalMax = 400;

/**
 * How long the server lets a lifecycle command run in all, however much it says: a net under the item time (a
 * command that goes quiet for its item time is stopped first). The app waits this long, and a margin, for an answer.
 */
export const runCapSeconds = 900;

/** What a command came to: it ran, with its exit code and what it said; or it could not run, or ran out of time. */
const completed = z.object({
  kind: z.literal("ran"),
  code: z.number(),
  out: z.string(),
  err: z.string(),
});

const failure = z.object({ kind: z.literal("failed"), why: z.string() });

const notice = z.object({
  lead: z.string(),
  messageId: z.string(),
  id: z.string(),
  sent: z.boolean(),
});

export type Notice = z.infer<typeof notice>;

export const firstWords = resource({
  label: "board.firstWords",
  factory: () => ({
    brief: (key: string, goal: string) =>
      `The goal of ${key}: "${goal}". Your lead writes the mission page first, at the top of docs/handoff/${key.split("/")[1]}.md. Do not change files until your lead sends you the first leg.`,
    tell: (id: string) =>
      `The human started a doer for this mission: ${id}. Work as mediator: write Mode and Doer on the page, and send the doer its first leg when the page is ready.`,
  }),
});

export const ran = z.union([
  z.extend(completed, {
    /** Mission itself starts the first doer and tells the lead (contract v1): the app starts none for this request. */
    owner: z.optional(z.literal("mission")),
    notice: z.optional(notice),
    first: z.optional(z.union([completed, failure])),
  }),
  z.extend(failure, { notReady: z.optional(z.array(z.string())) }),
]);

export type Ran = z.infer<typeof ran>;

/** A new mission the server did not make, as the command could not say who starts its doer. */
export const ownerUnknown =
  "Mission could not say who starts the doer. Nothing was made. Start again.";

/** A start the server did not run: Mission's own request for the first doer may still make one. */
export const firstHeld =
  "Mission starts the first doer of this mission itself. No second start was sent.";

/** The first doer that Mission starts itself, as `mission doer status --json` says it (contract v1). */
export const firstStatus = z.object({
  /** pending, blocked, confirmed or cancelled; a later command may say another */
  state: z.string(),
  reason: z.nullable(z.object({ code: z.string(), message: z.string() })),
  requestId: z.nullable(z.string()),
  revision: z.nullable(z.number()),
  canRetry: z.boolean(),
  canCancel: z.boolean(),
  canRelease: z.boolean(),
  since: z.nullable(z.string()),
  /** the last that is known: its controller or a server does not answer now */
  stale: z.boolean(),
});

export type FirstStatus = z.infer<typeof firstStatus>;

/** What the human may do with it: each only when the status allows it. */
export const firstMoves = ["retry", "cancel", "release"] as const;

export type FirstMove = (typeof firstMoves)[number];

/**
 * A mission's first doer: no request of Mission's own; its status; or a request that the command here cannot show (an
 * older one is pinned). open: it may still make a doer.
 */
export const firstView = z.union([
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("read"), status: firstStatus }),
  z.object({ kind: z.literal("unread"), open: z.boolean(), why: z.string() }),
]);

export type FirstView = z.infer<typeof firstView>;

/**
 * Where a mission works, for the worktree row of its brief: its project has no worktrees in the config ("off"), it
 * has none ("none"), one waits for its next lead ("made"), or it works in one ("in").
 */
export const worktreeStates = ["off", "none", "made", "in"] as const;

/**
 * A mission's page, `docs/missions/<slug>.md` where it works ("" for none, cut at its start when long), and its
 * worktree with the branch ("" for none).
 */
export const page = z.object({
  page: z.string(),
  path: z.string(),
  worktree: z.enum(worktreeStates),
  branch: z.string(),
});

export type Page = z.infer<typeof page>;

export const missionRun = z.object({
  command: z.enum([...lifecycle, "reporter"]),
  project: word,
  slug: word,
  goal: z.string().check(z.trim(), z.maxLength(goalMax)),
  // new only (new-new): a long run (--long), in the main checkout (--main)
  long: z.optional(z.boolean()),
  main: z.optional(z.boolean()),
  least: z.optional(z.boolean()),
  doer: z.optional(
    z.union([
      z.literal(false),
      z.object({
        model: z.optional(choiceWord),
        effort: z.optional(choiceWord),
        mode: z.optional(choiceWord),
      }),
    ]),
  ),
  host: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/))),
});

/** What an unpin comes to: written, or not, and why (it changed since, or it is off already). */
export const unpinned = z.union([
  z.object({ kind: z.literal("off") }),
  z.object({ kind: z.literal("changed") }),
  z.object({ kind: z.literal("refused"), why: z.string() }),
]);

/** What a change to the human's questions comes to: kept on the server, or not, and why. */
const questionKept = z.union([
  z.object({ kind: z.literal("kept") }),
  z.object({ kind: z.literal("refused"), why: z.string() }),
]);

/**
 * The human takes a pin off, as they saw it: `at` is when it was written. One written since stays. And the human's own
 * questions: `question.move` moves some to Unpinned by hand, or back (Undo); `question.seen`: the answer at `seq` was opened.
 */
export const pinsApi = rpc({
  "pin.off": {
    input: z.object({ project: word, slug: word, pin: word, at: z.string() }),
    output: unpinned,
  },
  "question.move": {
    input: z.object({ chat: chatKey, ids: z.array(z.string()), off: z.boolean() }),
    output: questionKept,
  },
  "question.seen": {
    input: z.object({ chat: chatKey, id: z.string(), agent: z.string(), seq: z.number() }),
    output: questionKept,
  },
});

/**
 * The board's calls: the whole board, one mission in full, the human's answer to an ask, a lifecycle command, and a
 * mission's page with its worktree.
 */
export const boardApi = rpc({
  "board.read": { input: z.object({}), output: board },
  "mission.read": {
    input: z.object({ project: z.string(), slug: z.string() }),
    output: detail,
  },
  "question.stands": {
    input: z.object({ ask: z.optional(z.string()), pin: z.optional(z.string()) }),
    output: z.union([
      z.object({ kind: z.literal("stands") }),
      z.object({ kind: z.literal("changed"), newer: z.boolean() }),
    ]),
  },
  "ask.answer": {
    input: z.object({
      project: z.string(),
      slug: z.string(),
      leg: z.string(),
      /** Time of the question shown. Older tabs omit it. */
      since: z.optional(z.string()),
      /** Answer time seen on submission. Empty means none, absent means an older tab. */
      answered: z.optional(z.string()),
      text: z.string().check(z.trim(), z.minLength(1), z.maxLength(answerMax)),
    }),
    output: answered,
  },
  "mission.run": {
    input: missionRun,
    output: ran,
  },
  /** mission doer start|stop|set, as the human (lifecycle.doer): a click of the signed-in human, never a test's. */
  "doer.run": {
    input: doerRun,
    output: ran,
  },
  /** The first doer that Mission starts itself: how far it is (mission doer status). */
  "first.read": { input: z.object({ project: word, slug: word }), output: firstView },
  /** The human's move on it, for the request and the revision they saw: "" when it is done, else why not. */
  "first.move": {
    input: z.object({
      project: word,
      slug: word,
      move: z.enum(firstMoves),
      request: agentWord,
      revision: z.number().check(z.int(), z.nonnegative()),
    }),
    output: z.object({ why: z.string() }),
  },
  "mission.page": { input: z.object({ project: word, slug: word }), output: page },
  "projects.read": { input: z.object({}), output: projectList },
  "project.add": {
    input: z.object({ name: word, dir: z.string().check(z.minLength(1)) }),
    output: projectAdded,
  },
});
