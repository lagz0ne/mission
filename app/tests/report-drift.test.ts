import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, onTestFinished, test } from "vite-plus/test";

import { Fence } from "@/components/fence";
import { reportText, type Board, type Road } from "@/components/report-text";

import { crewRoads, reviewerRoad } from "./browser/crew-road";
import { shortRoads } from "./browser/short-road";
import { printed, type World } from "./report-print.mjs";
import { crews, reports, reviewers } from "./report-worlds";
import { shorts } from "./short-worlds";

// The printers of a report and its drawing in a chat are two programs: a change of one leaves the other behind without a
// word (the human, 12-25: "the render for mission hasn't got updated to the latest"). So this runs the real `mission
// road` and `mission board` over made-up missions, and draws what they print. Red: a line has a form the drawing does
// not know, or a word of it does not show. Then teach src/components/report-text.ts the new form.

/** Lines the drawing says without words: a branch's lanes, what the marks mean, the names of the columns. */
const silent =
  /^ {2}(?:├─[╮╯]|✔ = a run passed · .*|MISSION +LEAD +DOER +GEN +CTX +ROAD +PROVEN +LAST LINE)$/;

/** A sign that is drawn, not said: a bar, a mark, a lane, a dot, nothing there. */
const sign = /^[█░▶✔☺?○◎│·⊘◀…-]+$/;

/** A label's colon and a check's brackets are drawn as a column of their own: they part words, and are none. */
const plain = (text: string) => text.replace(/[:[\]]/g, " ");

/** The words of a printed line, as the drawing says them: a count `3/12` as "3 of 12", two contexts apart, an agent's id
 *  without the comma of one whose state is not known. */
const wordsOf = (line: string) =>
  plain(line)
    .replace(/ legs done\b/, "")
    .replace(/^(doers .* \w{7}), home$/, "$1 home")
    .replace(/(\dk!?)\//, "$1 ")
    .replace(/(\d+)\/(\d+)(?= )/g, "$1 of $2")
    .replace(/▶(\S)/, (_, first) => first)
    .replaceAll(",", ", ")
    .split(/\s+/)
    .filter((word) => word !== "" && !sign.test(word));

/** Draws a printed text as a reply's code block; its words, with the ones a pointer shows. */
const drawn = async (text: string) => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  onTestFinished(async () => {
    await scope.close();
  });

  const code = createElement("code", null, text);
  const children = createElement(Fence, null, code);
  const html = renderToStaticMarkup(createElement(ScopeProvider, { scope, children }));
  const titles = Array.from(html.matchAll(/ title="([^"]*)"/g), (one) => one[1]);
  const said = plain([html.replace(/<[^>]*>/g, " "), ...titles].join(" "))
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
  return { said, html, read: await scope.resolve(reportText) };
};

/** The printed lines with a word that does not show. */
const lost = (text: string, said: string) =>
  text
    .split("\n")
    .filter((line) => !silent.test(line) && wordsOf(line).some((word) => !said.includes(word)));

/** The lines of a road that have no form the drawing knows. */
const strangeRoad = ({ notes, legs, foot, count }: Road) => [
  ...(count ? [] : ["the second line has no count"]),
  ...notes.filter((one) => !one.startsWith("All accounts are out. ")),
  ...[...legs, ...legs.flatMap((one) => one.kids)].flatMap((one) => one.loose),
  ...foot.filter((one) => !one.startsWith("open, on no leg: ")),
];

/** The lines of a board that have no form the drawing knows. */
const strangeBoard = ({ loose, parts }: Board) => [
  ...loose,
  ...parts.filter((one) => one.loose).map((one) => one.title),
  ...parts.filter((one) => one.title.startsWith("Waits on you")).flatMap((one) => one.lines),
];

test.each([...reports, ...reviewers])(
  "the chat draws all that mission prints: $name",
  async ({ world, argv }) => {
    const text = await printed(world, ...argv);
    const { said, html, read } = await drawn(text);

    const road = read.road(text.trimEnd());
    const board = read.board(text.trimEnd());
    expect(html).toContain(road ? "data-road-fence" : "data-board-fence");
    expect(road ? strangeRoad(road) : board && strangeBoard(board)).toEqual([]);
    expect(lost(text, said)).toEqual([]);
  },
);

/** The worlds with a copy of what the command printed for them: the browser tests draw it, where no command runs. */
const sampled = [
  ...crews.map((one, at) => ({ ...one, sample: crewRoads[at] ?? "" })),
  ...shorts.map((one, at) => ({ ...one, sample: shortRoads[at] ?? "" })),
];

test.each(sampled)(
  "the chat draws all that mission road prints of its agents, and in short: $name",
  async ({ world, argv, sample }) => {
    // the copy; and what this command prints now
    for (const text of [sample, await printed(world, ...argv)]) {
      const { said, html, read } = await drawn(text);
      const road = read.road(text.trimEnd());
      expect(html).toContain("data-road-fence");
      expect(road && strangeRoad(road)).toEqual([]);
      expect(lost(text, said)).toEqual([]);
    }
  },
);

test("a mission's reviewer: how it is and where, its host lost, its place lost; a form of a later day stays a line", async () => {
  const texts = await Promise.all(reviewers.map(({ world, argv }) => printed(world, ...argv)));
  const { read } = await drawn("");
  const roads = texts.map((text) => read.road(text) ?? expect.fail("no road"));

  const hand = (said: string, lost = false) => [{ id: "2222222", said, lost }];
  expect(roads.map((one) => one.crew?.reviewers)).toEqual([
    hand("running, hosta"),
    hand("starting, home"),
    hand("host hostb lost", true),
    hand("running, hosta"),
    [],
  ]);
  expect(roads.map((one) => one.crew?.torn.slice(0, 52))).toEqual([
    ...["", "", ""],
    "the reviewer's place of acme/site is gone: no verdic",
    "the reviewer's place of acme/site does not read: no ",
  ]);
  expect(roads.flatMap((one) => one.notes)).toEqual([]);

  // the copy the browser draws is what the command prints
  expect(texts[3]?.trimEnd()).toBe(reviewerRoad);

  const later = "reviewer: none until the lead starts one\nreviewer 2 of 3: 2222222";
  const road = read.road(reviewerRoad.replace(/^reviewer: .*$/m, later));
  expect(road?.notes).toEqual(["reviewer 2 of 3: 2222222"]);
});

test("a mission's agents: how many doers, each with its place; who is not registered; a command as it is run", async () => {
  const { read } = await drawn("");
  const [many, crowd] = crewRoads.map((one) => read.road(one) ?? expect.fail("no road"));
  expect(many?.crew).toEqual({
    doers: {
      count: 4,
      all: 5,
      who: [
        { id: "bbbbbbb", said: "running, home", lost: false },
        { id: "ccccccc", said: "at rest, hosta on site-d2", lost: false },
        { id: "fffffff", said: "host hostb lost, on site-d3", lost: true },
        { id: "eeeeeee", said: "starting, home", lost: false },
      ],
    },
    ...{ reviewers: [], torn: "" },
    strays: [
      {
        id: "ddddddd",
        said: 'running, hosta, "builder tests, the second · half", made by ccccccc',
        lost: false,
      },
      {
        id: "9999999",
        said: "host hostb lost, made by aaaaaaa, to be closed when its host answers",
        lost: true,
      },
    ],
    ways: [
      { word: "adopt it", command: 'mission doer adopt acme/site "<why>" --id ddddddd' },
      { word: "or end it", command: 'mission doer close acme/site "<why>" --id ddddddd' },
    ],
    said: [
      "chats for the human: 2 (7777777, 8888888)",
      "agents as seen at 12-25 04:50 UTC: the controller has not looked since",
    ],
  });
  expect(many).toMatchObject({
    notes: ["All accounts are out. Waiting until 2026-12-25 11:30 UTC."],
  });
  const more = { id: "2 more", said: "abcdefq, abcdefr", lost: false };
  expect(crowd).toHaveProperty("crew.strays.10", more);

  // a doer the controller has not seen yet; a form of a later day stays a line as it was said
  const later = [
    "doers 2 of 5: bbbbbbb, home · ccccccc, srv on m-app-d2",
    "doers: 2, both busy",
    "not registered yet",
    "adopt it: ask the lead",
  ];
  const [first = ""] = crewRoads;
  const road = read.road(first.replace(/^doers .*$/m, later.join("\n")));
  expect(road).toMatchObject({
    crew: { doers: { who: [{ said: "home" }, { said: "srv on m-app-d2" }] } },
    notes: [...later.slice(1), "All accounts are out. Waiting until 2026-12-25 11:30 UTC."],
  });
});

test("a short road: its count, what a leg blocks, its newest streams and how many more, the counts, its end", async () => {
  const { read } = await drawn("");
  const [blocks, long, asks, next] = shortRoads.map((one) => read.road(one));

  const newest = ["build.5", "build.4", "build.3"].map((stream) => ({ stream }));
  const done = "3 more done legs, 1 open stream on them (mission road acme/site --all)";
  expect(blocks).toMatchObject({
    count: { round: "", done: 6, all: 9, said: "0 proven by a run · now: build, copy" },
    legs: [
      { name: "build", holds: "blocks: ship (next)", steps: newest, more: "2 more open streams" },
      { name: "copy", holds: "", more: "1 more open stream" },
      ...["old-3", "old-4", "old-5"].map((name) => ({ name, state: "done", more: "" })),
      { name: "…", state: "done", text: done },
      { name: "…", state: "next", text: "1 more next leg (mission road acme/site --all)" },
      { name: "end", state: "end", text: "Done when, in the mission page" },
    ],
  });

  const wrapped =
    "blocks: crew (next), ship-round-two (next), docs-round-two (next), bench-round-two (next)";
  const rounds = "Long run: round after round, in the mission page";
  expect(long).toMatchObject({ count: { round: "tx-root", done: 1, all: 3 } });
  expect(long).toHaveProperty("legs.1.holds", wrapped);
  expect(long).toHaveProperty("legs.1.more", "2 more open streams");
  expect(long?.legs.at(-1)).toMatchObject({ name: "rounds", state: "end", text: rounds });

  // an ask shows each of its streams
  const every = [5, 4, 3, 2, 1].map((at) => ({ stream: `ask-1.${at}` }));
  const asked = "Which logo for page 1? Pick: the round one.";
  expect(asks).toMatchObject({ shown: "acme/new-site", count: { round: "", done: 44, all: 51 } });
  expect(asks).toHaveProperty("count.said", expect.stringMatching(/ask-5 and 1 more$/));
  expect(asks?.legs[0]).toMatchObject({
    ...{ asked, holds: "shapes: ship (next)" },
    ...{ steps: every, more: "" },
  });
  expect(next).toMatchObject({ count: { done: 0, all: 2 }, legs: [{ name: "…" }, {}] });
});

test("the made-up missions print every form: a round, a branch, an ask's shapes, wrapped blocks, a new name, a wait, no row", async () => {
  const all = await Promise.all(reports.map(({ world, argv }) => printed(world, ...argv)));
  const text = all.join("\n");
  for (const form of [
    /^█░░ {2}tx-root: 1 of 3 legs done/m,
    /^ {2}├─╮$/m,
    /^ {2}│ +shapes: .*\n {2}│ +\(next\)$/m,
    /^ +blocks: .*\n +\(next\), /m,
    /^acme\/new-site \(acme\/site\) · road/m,
    /^All accounts are out\. Waiting/m,
    /^open, on no leg: stray$/m,
    /^ {2}✔ {2}… 3 more done legs/m,
    /^ {2}○ {2}… 6 more next legs, 1 open stream on them \(mission road acme\/zero-issues --all\)$/m,
    /^ +· … 2 more open streams$/m,
    /█… +0\/34/,
    /· 0 live leads$/m,
    /^Answered by you/m,
    /^Sent, no ledger line/m,
    /^Checks that passed before/m,
    /· card \(.*: .*\): Ship it\?/,
  ]) {
    expect(text).toMatch(form);
  }
});

test("what waits on the human: what the board says of its card is not in the question", async () => {
  const every = reports.find((one) => one.name === "a board with every list");
  const text = await printed(every?.world ?? { ledgers: {} }, "board", "acme");
  const { read } = await drawn(text);

  expect(read.board(text)?.parts[0]?.waits).toEqual([
    {
      at: "acme/a-mission-with-a-very-long-name ship",
      since: "90 min",
      card: "card (ledger lines after it: check with mission card)",
      text: "Ship it? Pick: yes",
    },
  ]);
});

/** A road, or a board, with this line in it. */
const roadWith = (line: string) =>
  `acme/site · road · now\n█  1 of 1 legs done\n  ▶  build  Build it\n${line}`;

const boardWith = (line: string) =>
  `acme · board · now · 1 live leads\n  MISSION LEAD DOER GEN CTX ROAD PROVEN LAST LINE\n${line}\n\nWaits on you: nothing\n${line}`;

test("a line made to be slow to read is read at once: a long one is text, a short one too", async () => {
  const { read } = await drawn("");
  const slow = (signs: number) => {
    const [gap, many] = [" ".repeat(signs), Math.floor(signs / 2)];
    return [
      `    · x${gap}y`,
      `    · x${gap}[`,
      `    · …${gap}2 more open stream${gap}`,
      `    · … ${"2".repeat(signs)} more open`,
      `  ▶  x${gap}y\r`,
      `doers 1 of 5: a${gap}\r`,
      "doers 1 of 5: " + "a b · ".repeat(signs / 6) + "·",
      `not registered: a${gap}\r`,
      `reviewer: a${gap}\r`,
      "reviewer: " + "a b · ".repeat(signs / 6) + "·",
      "adopt it: mission doer adopt " + " · or end it: ".repeat(signs / 14),
      "chats for the human: 1 (" + "a, ".repeat(signs / 3),
      "  ▶  x " + " · ⊘ waits on ".repeat(signs / 14) + "\r",
      "    " + "blocks: ".repeat(signs / 8),
      `  acme/site aaaaaaa - 1 1k/- ${gap}1/1 x`,
      "  a b · 1 h · " + "card (".repeat(signs / 6),
      "/".repeat(many) + " ".repeat(many) + "x",
    ];
  };

  const began = performance.now();
  for (const line of slow(5_000)) {
    expect(read.road(roadWith(line))?.legs[0]?.name).toBe("build");
    expect(read.board(boardWith(line))?.rows).toEqual([]);
  }
  // under the limit there can be many of them
  const many = slow(3_900).flatMap((line) => Array.from({ length: 50 }, () => line));
  read.road(roadWith(many.join("\n")));
  read.board(boardWith(many.join("\n")));

  const names = "/".repeat(20_000);
  const [road, board] = [read.road(names + " · road · now"), read.board(names + " · board · now")];
  expect(performance.now() - began).toBeLessThan(2_000);
  expect([road, board]).toEqual([null, null]);

  // a line too long to read shows as it was said
  const long = "word ".repeat(900).trim();
  const text = roadWith(`    · ${long} [todo]`);
  expect(read.road(text)?.legs[0]).toMatchObject({ steps: [], loose: [`· ${long} [todo]`] });
  expect(read.board(boardWith("  " + long))?.loose).toEqual([long]);
});

test("words with a line break in them, and lines of a form that is not known, still show", async () => {
  const world: World = {
    ledgers: {
      "acme/site": [
        { kind: "leg", min: 9, leg: "build", state: "now", text: "Build it\nthen look at it" },
        {
          kind: "leg",
          min: 8,
          leg: "ask-logo",
          state: "ask",
          text: "Which logo?\nPick: the round one",
        },
      ],
    },
  };
  const road = await printed(world, "road", "acme/site");
  const board = await printed(
    {
      ...world,
      agents: [{ id: "aaaaaaa1", key: "acme/site", role: "lead", status: "idle", k: 1 }],
    },
    "board",
    "acme",
  );
  for (const text of [road, board]) {
    // a strange line after each line, as a printer of a later day may have
    const strange = text
      .trimEnd()
      .split("\n")
      .flatMap((line, at) => [line, `  strange${at} in`, `strange${at} out`])
      .join("\n");
    for (const one of [text, strange]) expect(lost(one, (await drawn(one)).said)).toEqual([]);
  }
});
