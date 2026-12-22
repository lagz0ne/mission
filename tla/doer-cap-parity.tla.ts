// The two cores give one answer on who may write: src/mission/doer-cap.ts (the command) and server/core/pair.ts (the plugin).
// Bounds: 0 to 3 doers, 3 start times each (one is the epoch, two may be the same), 7 pages. One question a run.
// Leaves out: a start time that is no date: tla-ts does not read one.
import { doerCapSays } from "../server/core/pair.ts";
import { doerCap } from "../src/mission/doer-cap.ts";
import { wired } from "./op.ts";

type Id = "aaaaaaa1" | "bbbbbbb2" | "ccccccc3";
type When = "1970-01-01T00:00:00Z" | "2026-12-22T01:00:00Z" | "2026-12-22T02:00:00Z";
type Page =
  | ""
  | "Doer: aaaaaaa1"
  | "Doer: aaaaaaa1; second: bbbbbbb2 (12-22) tests"
  | "Doer: aaaaaaa1; second: bbbbbbb (2026-12-22 10:00) `x`"
  | "Doer: aaaaaaa1; second: bbbbbbb2 (<date>) <why>"
  | "Doer: bbbbbbb2; second: `aaaaaaa1` review"
  | "x\nDoer: a\nsecond: bbbbbbb2 tests";

const app = wired<Parameters<typeof doerCapSays>[0], string>(doerCap);

let asked = false;
let same = true;

export const ask = (count: 0 | 1 | 2 | 3, a: When, b: When, c: When, me: Id, page: Page): void => {
  if (asked) return; // no answer changes the next one, so one question a run covers them all
  asked = true;
  const doers = [{ id: "ccccccc3", created: c }, { id: "aaaaaaa1", created: a }, { id: "bbbbbbb2", created: b }].slice(0, count);
  const input = { key: "m/s", doers, me, page };
  same = app(input) === doerCapSays(input);
};

/** Rule: both cores give the same line for the same doers and page. */
export const coresAgree = (): boolean => same;
