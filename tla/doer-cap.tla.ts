// Who may write among a mission's doers, as they start, close and get named on the page (shared/doer-slots.ts).
// Bounds: 4 agents, 4 starts, independent page entries for second and third.
// Leaves out: the read of the page and of Paseo's agents; doers started at the same time (doer-cap-parity has them).
import { doerCapSays } from "../shared/doer-slots.ts";

type Id = "aaaaaaa1" | "bbbbbbb2" | "ccccccc3" | "ddddddd4";

let doers: { id: Id; created: string }[] = [];
let starts = 0;
let second: Id | "" = "";
let third: Id | "" = "";

export const start = (id: Id): void => {
  if (starts >= 4 || doers.some((d) => d.id === id)) return;
  starts += 1;
  doers = [...doers, { id, created: `2026-12-22T00:00:0${starts}Z` }];
};
export const close = (id: Id): void => { doers = doers.filter((d) => d.id !== id); };
export const nameSecond = (id: Id): void => { second = id; };
export const nameThird = (id: Id): void => { third = id; };

const page = (): string => "Doer: aaaaaaa1" + (second ? `; second: ${second} (12-22) tests` : "") + (third ? `; third: ${third} (12-22) docs` : "");
const writes = (me: Id): boolean => doerCapSays({ key: "m/s", doers, me, page: page() }) === "";

/** Rule: the oldest doer always writes. */
export const oldestWrites = (): boolean => doers.slice(0, 1).every((d) => writes(d.id));

/** Rule: the second doer writes only when the page names it. */
export const secondNeedsName = (): boolean => doers.slice(1, 2).every((d) => writes(d.id) === (second === d.id));

/** Rule: the third doer needs both reasons and its own name. */
export const thirdNeedsName = (): boolean => doers.slice(2, 3).every((d) => writes(d.id) === (second !== "" && third === d.id));

/** Rule: a fourth doer never writes. */
export const fourthNeverWrites = (): boolean => doers.slice(3).every((d) => !writes(d.id));
