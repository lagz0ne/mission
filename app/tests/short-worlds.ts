import type { World } from "./report-print.mjs";
import { reports } from "./report-worlds";

// The made-up missions of the short road: `mission road` with no --all prints what waits on the human, what is now, the
// last 3 done legs, and a count for the rest (the human, 12-25: "make it short"). A leg in work shows its 3 newest open
// streams and counts the others, after what it blocks.

type Line = World["ledgers"][string][number];

/** A leg's line. */
const leg = (min: number, name: string, state: string, text: string, more: object = {}): Line => ({
  ...{ kind: "leg", min, leg: name, state, text },
  ...more,
});

/** Open streams on a leg, one a minute. */
const streams = (on: string, count: number, min: number): Line[] =>
  Array.from({ length: count }, (_, at) => ({
    ...{ kind: "open", min: min - at, stream: `${on}.${at + 1}`, leg: on, text: `part ${at + 1}` },
    ...(at % 2 ? { check: "bun test" } : {}),
  }));

const done = (count: number, min: number) =>
  Array.from({ length: count }, (_, at) => leg(min - at, `old-${at}`, "done", `Old ${at} is in`));

/** The long run of the other reports, with open streams on its branch and on a leg that is next. */
const longRun = reports[0]?.world.ledgers["acme/zero-issues"] ?? [];

export const shorts: { name: string; world: World; argv: string[] }[] = [
  {
    name: "a leg in work that blocks another, with more open streams than it shows",
    world: {
      ledgers: {
        "acme/site": [
          ...done(6, 900),
          ...streams("old-0", 1, 850),
          leg(500, "build", "now", "Build the pages from the new data"),
          ...streams("build", 5, 490),
          leg(450, "copy", "now", "The words of each page"),
          ...streams("copy", 4, 440),
          leg(400, "ship", "next", "Ship it", { waits: "build" }),
        ],
      },
    },
    argv: ["road", "acme/site"],
  },
  {
    name: "a long run: a leg of its branch with more open streams, what it blocks over two lines",
    world: {
      ledgers: {
        "acme/zero-issues": [
          ...longRun,
          ...streams("tx-root", 5, 580),
          ...streams("tx-root-write-path", 5, 570),
          ...streams("crew", 1, 560),
        ],
      },
    },
    argv: ["road", "acme/zero-issues"],
  },
  {
    name: "more asks than its second line names, all the streams of an ask, a new name, a stream on no leg",
    world: {
      ledgers: {
        "acme/site": [
          ...done(44, 900),
          ...Array.from({ length: 6 }, (_, at) =>
            leg(
              300 - at,
              `ask-${at + 1}`,
              "ask",
              `Which logo for page ${at + 1}? Pick: the round one.`,
            ),
          ),
          ...streams("ask-1", 5, 200),
          leg(150, "ship", "next", "Ship it", { waits: "ask-1" }),
          { kind: "open", min: 100, stream: "stray", text: "on no leg" },
        ],
      },
      names: { "acme/new-site": { key: "acme/site", show: true } },
    },
    argv: ["road", "acme/site"],
  },
  {
    name: "only legs that are next",
    world: {
      ledgers: {
        "acme/site": [leg(60, "build", "next", "Build it"), leg(50, "ship", "next", "Ship it")],
      },
    },
    argv: ["road", "acme/site"],
  },
];
