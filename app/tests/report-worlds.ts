import type { Agent, World } from "./report-print.mjs";

// The made-up missions whose reports the drift test prints (report-drift.test.ts): one for each form the printers have.

/** A leg's line. */
const leg = (min: number, name: string, state: string, text: string, more: object = {}) => ({
  kind: "leg",
  min,
  leg: name,
  state,
  text,
  ...more,
});

const run = { kind: "result", res: "ok", proof: "behavior", ran: "bun test" };

/** A long run on its round, with a branch, an ask that holds legs, wrapped lists and long names. */
const longRun = [
  { kind: "step", min: 900, stream: "-", text: "run: long" },
  leg(800, "one-root", "done", "The first round: one list for all"),
  leg(790, "one-root-list", "done", "a1b2c3d: the list reads once", { under: "one-root" }),
  { kind: "open", min: 780, stream: "one-root-list", leg: "one-root-list", check: "bun test" },
  { ...run, min: 779, stream: "one-root-list" },
  { kind: "close", min: 778, stream: "one-root-list", text: "it passes" },
  leg(700, "tx-root", "now", "The second round: every write goes through one place"),
  leg(690, "tx-root-read-all", "done", "The human, 12-24: read all first", { under: "tx-root" }),
  leg(680, "tx-root-write-path", "now", "One write path for the ledger and the cards of it", {
    under: "tx-root",
  }),
  {
    kind: "open",
    min: 670,
    stream: "tx-root-write.1",
    leg: "tx-root-write-path",
    check: "bun test write",
    text: "opened",
  },
  {
    kind: "step",
    min: 660,
    stream: "tx-root-write.1",
    leg: "tx-root-write-path",
    text: "the first test fails before",
  },
  leg(
    650,
    "ask-top-bar",
    "ask",
    "The top bar holds the name and the way back. Where does the round's count go? Pick: beside the name. Reason: it is read first. A: beside the name. B: under it, on a line of its own.",
    { under: "tx-root" },
  ),
  leg(640, "top-bar-count", "next", "The count of the round in the top bar", {
    waits: "ask-top-bar",
  }),
  leg(630, "top-bar-phone", "next", "The top bar on a phone", { waits: "ask-top-bar" }),
  leg(620, "crew", "next", "The crew page", { waits: "ask-top-bar,tx-root" }),
  leg(610, "ship-round-two", "next", "Ship the second round", { waits: "tx-root,crew" }),
  leg(600, "docs-round-two", "next", "Write it down", { waits: "tx-root" }),
  leg(590, "bench-round-two", "next", "Measure it again", { waits: "tx-root" }),
];

/** A plain road, its first legs old enough to fold. */
const plain = [
  ...["a", "b", "c", "d", "e", "f"].map((name, at) =>
    leg(900 - at, `step-${name}`, "done", `Step ${name} is in`),
  ),
  leg(500, "build", "now", "Build the pages from the new data"),
  leg(400, "docs", "next", "The docs page"),
];

/** A road of one mission, with a branch that waits on the human. */
const branch = [
  leg(900, "groups", "done", "c3d4e5f: Blockers, In progress, Finished"),
  leg(890, "brief", "now", "The brief as a git tree"),
  leg(880, "tint", "done", "Each icon in its own hue", { under: "brief" }),
  leg(
    870,
    "look",
    "ask",
    "Rails or an indented tree? Pick: rails. Reason: the eye follows a line.",
    { under: "brief" },
  ),
  leg(860, "rails", "next", "Draw the lanes", { under: "brief", waits: "look" }),
  leg(850, "fence", "next", "The chat draws them too", { waits: "brief" }),
];

const agents: Agent[] = [
  {
    id: "aaaaaaa1-0000-4000-8000-000000000001",
    key: "acme/zero-issues",
    role: "lead",
    status: "running",
    k: 45,
  },
  {
    id: "bbbbbbb2-0000-4000-8000-000000000002",
    key: "acme/zero-issues",
    role: "doer",
    status: "initializing",
    k: 390,
  },
  {
    id: "ccccccc3-0000-4000-8000-000000000003",
    key: "acme/site",
    role: "lead",
    status: "idle",
    k: 12,
  },
  {
    id: "ddddddd4-0000-4000-8000-000000000004",
    key: "acme/no-road-yet",
    role: "lead",
    status: "idle",
    k: 3,
  },
  {
    id: "eeeeeee5-0000-4000-8000-000000000005",
    key: "acme/a-mission-with-a-very-long-name",
    role: "lead",
    status: "idle",
    k: 99,
  },
];

const old = Array.from({ length: 34 }, (_, at) => leg(3000 - at, `old-${at}`, "done", `Old ${at}`));

/** Every line `mission board` can print, but for an empty board. */
const team: World["ledgers"] = {
  "acme/zero-issues": longRun,
  "acme/site": plain,
  "acme/no-road-yet": [{ kind: "open", min: 20, stream: "look", text: "looks around" }],
  "acme/a-mission-with-a-very-long-name": [
    ...old,
    leg(90, "ship", "ask", "Ship it? Pick: yes"),
    {
      kind: "open",
      min: 80,
      stream: "ship.1",
      leg: "ship",
      check: "bun test ship",
      text: "the test",
    },
    { ...run, min: 79, stream: "ship.1", ran: "bun test ship" },
    { ...run, min: 78, stream: "ship.1", ran: "bun test ship", res: "fail" },
  ],
  "acme/quiet-one": [leg(60, "rest", "next", "Rest")],
  "acme/reporter": [
    leg(900, "site", "now", "The site first"),
    { kind: "open", min: 500, stream: "ask.zero-issues.ask-top-bar", text: "asked" },
    { kind: "close", min: 30, stream: "ask.zero-issues.ask-top-bar", text: "beside the name" },
    { kind: "sent", min: 5, to: "acme/site", text: "Please hold the docs until the count is in" },
  ],
};

/** An agent's id from one sign. */
const idOf = (sign: string) =>
  `${sign.repeat(8)}-${sign.repeat(4)}-4${sign.repeat(3)}-8${sign.repeat(3)}-${sign.repeat(12)}`;

/** A doer's place, as Mission writes it. */
const place = (sign: string, serverId = "", branch = "", state = "live") => ({
  ...{ request: "r" + sign, agentId: idOf(sign), state, serverId, workspaceId: "w", dir: "/w" },
  ...{ branch, reason: "", how: "start", by: "lead", at: "2026-12-25T04:00:00.000Z" },
});

/** An agent with no place, as the controller saw it. */
const stray = (id: string, host = "", more: object = {}) => ({
  ...{ id, host, state: "running", title: "", by: idOf("a"), told: true },
  ...more,
});

/** What the controller saw last: `hosta` answers, `hostb` does not. */
const seen = (at: string, more: object) => ({
  ...{ at, hosts: { "srv-a": "hosta", "srv-b": "hostb" }, lost: ["srv-b"] },
  ...{ doers: [], strays: [], chats: [], note: null },
  ...more,
});

const crewDoers = [
  { id: idOf("b"), host: "", state: "running" },
  { id: idOf("c"), host: "srv-a", state: "closed" },
];

/**
 * A road with every line on the mission's agents: more than one doer, agents with no place, the commands for them, the
 * human's chats, an old look. The browser tests draw the copies of tests/browser/crew-road.ts.
 */
export const crews: { name: string; world: World; argv: string[] }[] = [
  {
    name: "three doers, two agents with no place, a chat for the human, seen a while ago",
    world: {
      ledgers: { "acme/site": plain },
      crews: {
        "acme/site": {
          places: [
            place("b"),
            place("c", "srv-a", "site-d2"),
            place("f", "srv-b", "site-d3"),
            place("e", "", "", "making"),
          ],
          seen: seen("2026-12-25T04:50:00.000Z", {
            doers: crewDoers,
            strays: [
              stray(idOf("d"), "srv-a", {
                title: "builder tests, the second · half",
                by: idOf("c"),
              }),
              stray(idOf("9"), "srv-b", { end: { by: "human", why: "done", at: "" } }),
            ],
            chats: [
              { id: idOf("7"), host: "" },
              { id: idOf("8"), host: "srv-a" },
            ],
          }),
        },
      },
      waits: { "acme/site": Date.parse("2026-12-25T11:30:00Z") },
    },
    argv: ["road", "acme/site"],
  },
  {
    name: "one doer, more agents with no place than the command lists",
    world: {
      ledgers: { "acme/site": plain },
      crews: {
        "acme/site": {
          places: [place("b")],
          seen: seen("2026-12-25T04:59:00.000Z", {
            doers: crewDoers.slice(0, 1),
            strays: Array.from({ length: 12 }, (_, at) =>
              stray("abcdef" + "ghijklmnopqr".charAt(at)),
            ),
          }),
        },
      },
    },
    argv: ["road", "acme/site"],
  },
];

/** What the controller saw with a reviewer at work on `hosta`. */
const seenReviewer = (host = "srv-a") =>
  seen("2026-12-25T04:59:00.000Z", {
    doers: crewDoers.slice(0, 1),
    reviewer: [{ id: idOf("2"), host, state: "running" }],
  });

/** A mission's reviewer (12-25: a place for one agent that can only give a verdict): how its place and its host can stand. */
export const reviewers: { name: string; world: World; argv: string[] }[] = [
  {
    name: "a reviewer at work on a linked host",
    crew: { reviewer: [place("2", "srv-a", "site-r")], seen: seenReviewer() },
  },
  {
    name: "a reviewer that starts",
    crew: { reviewer: [place("2", "", "site-r", "making")], seen: seenReviewer() },
  },
  {
    name: "a reviewer whose host does not answer",
    crew: { reviewer: [place("2", "srv-b", "site-r")], seen: seenReviewer("srv-b") },
  },
  { name: "a reviewer whose place is gone", crew: { seen: seenReviewer() } },
  {
    name: "a reviewer's place that does not read, and no reviewer seen",
    crew: { reviewer: "torn", seen: seen("2026-12-25T04:59:00.000Z", {}) },
  },
].map(({ name, crew }) => ({
  name,
  world: {
    ledgers: { "acme/site": plain },
    crews: { "acme/site": { places: [place("b")], ...crew } },
  },
  argv: ["road", "acme/site"],
}));

/** Each report a chat can hold: a name, the world, and the command. */
export const reports: { name: string; world: World; argv: string[] }[] = [
  {
    name: "a long run: its round, a branch, an ask that shapes legs, wrapped blocks",
    world: { ledgers: { "acme/zero-issues": longRun } },
    argv: ["road", "acme/zero-issues", "--all"],
  },
  {
    name: "a long run in short: flat legs, more streams than it shows, counts with open streams",
    world: {
      ledgers: {
        "acme/zero-issues": [
          ...longRun,
          ...["a", "b", "c", "d"].map((name, at) => ({
            ...{ kind: "open", min: 500 - at, stream: `write.${name}`, text: "one more" },
            leg: "tx-root-write-path",
          })),
          { kind: "open", min: 400, stream: "crew.1", leg: "crew", text: "the first look" },
        ],
      },
    },
    argv: ["road", "acme/zero-issues"],
  },
  {
    name: "a branch with an ask",
    world: { ledgers: { "acme/brief": branch } },
    argv: ["road", "acme/brief"],
  },
  {
    name: "a plain road, its old legs folded",
    world: { ledgers: { "acme/site": plain } },
    argv: ["road", "acme/site"],
  },
  {
    name: "a renamed mission, its accounts out, a stream on no leg",
    world: {
      ledgers: {
        "acme/site": [
          ...plain.filter((one) => one.state === "done"),
          { kind: "open", min: 300, stream: "stray", text: "on no leg" },
        ],
      },
      names: { "acme/new-site": { key: "acme/site", show: true } },
      waits: { "acme/site": Date.parse("2026-12-25T11:30:00Z") },
    },
    argv: ["road", "acme/site", "--all"],
  },
  {
    name: "a board with every list",
    // the card is older than the mission's last ledger line, and the board says so
    world: { ledgers: team, agents, cards: { "acme/a-mission-with-a-very-long-name.ship": 85 } },
    argv: ["board", "acme"],
  },
  {
    name: "a board of all projects",
    world: { ledgers: team, agents: agents.slice(0, 1) },
    argv: ["board"],
  },
  { name: "an empty board", world: { ledgers: { "acme/site": plain } }, argv: ["board", "acme"] },
];
