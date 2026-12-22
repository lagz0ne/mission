// The road's legs, as its ledger grows (src/mission/ledger.ts legs, and the plugin's server/core/ledger.ts).
// Bounds: 3 legs, 3 lines; one word (--after, --under or --waits) a line, for the pairs of legs below; only leg a is cut.
// Leaves out: the leg's text and times; how the road is drawn. The plugin knows no --under, so its order is not compared then.
import { legs as pluginLegs } from "../server/core/ledger.ts";
import { type Leg, legs } from "../src/mission/ledger.ts";
import type { Line } from "../src/mission/types.ts";
import { wired } from "./op.ts";

type Id = "a" | "b" | "c";

const appLegs = wired<readonly Line[], Leg[]>(legs);

let lines: Line[] = [];

const add = (line: Line): void => { if (lines.length < 3) lines = [...lines, { kind: "leg", text: "x", t: "2026-12-22T00:00:00Z", ...line }]; };
export const goes = (leg: Id): void => add({ leg, state: "next" });
export const cut = (): void => add({ leg: "a", state: "cut" });
export const after = (pair: "a c" | "c a"): void => add({ leg: pair[0], state: "next", after: pair[2] });
export const under = (pair: "b a" | "c a" | "c b" | "a b" | "a a"): void => add({ leg: pair[0], state: "next", under: pair[2] });
export const waits = (): void => add({ leg: "a", state: "next", waits: "b" });

/** Rule: each leg of the ledger is on the road once. */
export const eachLegOnce = (): boolean => appLegs(lines).map((l) => l.leg).sort().join() === [...new Set(lines.map((l) => String(l.leg)))].sort().join();

/** Rule: a leg under a live leg of the trunk comes after it, with only its other legs between. */
export const childFollowsParent = (): boolean => {
  const road = appLegs(lines), live = (id: string | null) => road.find((l) => l.leg === id && l.state !== "cut");
  return road.every((l, i) => {
    const parent = live(l.under);
    if (parent === undefined || parent.leg === l.leg || live(parent.under) !== undefined) return true;
    const at = road.indexOf(parent);
    return at < i && road.slice(at + 1, i).every((x) => x.under === parent.leg);
  });
};

/** Rule: a leg used again after a cut waits on nothing until it is told to. */
export const newLifeWaitsOnNothing = (): boolean => {
  const mine = lines.filter((l) => l.leg === "a"), life = mine.slice(mine.findLastIndex((l) => l.state === "cut") + 1);
  return life.length === 0 || life.some((l) => l.waits !== undefined) || (appLegs(lines).find((l) => l.leg === "a")?.waits.length ?? 0) === 0;
};

/** Rule: the plugin and the command have the same legs in the same order, when no leg is under another. */
export const coresAgree = (): boolean => lines.some((l) => l.under !== undefined)
  || pluginLegs(lines).map((l) => l.leg + l.state).join() === appLegs(lines).map((l) => l.leg + l.state).join();
