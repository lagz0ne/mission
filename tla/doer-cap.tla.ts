// Who may write among a mission's doers, as they start, close and get named on the page (server/core/pair.ts).
// Bounds: 3 agents, 4 starts, a page that names one second or none.
// Leaves out: the read of the page and of Paseo's agents; doers started at the same time (doer-cap-parity has them).
import { doerCapSays } from "../server/core/pair.ts";

type Id = "aaaaaaa1" | "bbbbbbb2" | "ccccccc3";

let doers: { id: Id; created: string }[] = [];
let starts = 0;
let named: Id | "" = "";

export const start = (id: Id): void => {
  if (starts >= 4 || doers.some((d) => d.id === id)) return;
  starts += 1;
  doers = [...doers, { id, created: `2026-12-22T00:00:0${starts}Z` }];
};
export const close = (id: Id): void => { doers = doers.filter((d) => d.id !== id); };
export const name = (id: Id): void => { named = id; };

const page = (): string => (named === "" ? "Doer: x (12-22)" : `Doer: x (12-22); second: ${named} (12-22) tests`);
const writes = (me: Id): boolean => doerCapSays({ key: "m/s", doers, me, page: page() }) === "";

/** Rule: the oldest doer always writes. */
export const oldestWrites = (): boolean => doers.slice(0, 1).every((d) => writes(d.id));

/** Rule: the second doer writes only when the page names it. */
export const secondNeedsName = (): boolean => doers.slice(1, 2).every((d) => writes(d.id) === (named === d.id));

/** Rule: a third doer never writes, named or not, so at most 2 do. */
export const thirdNeverWrites = (): boolean => doers.slice(2).every((d) => !writes(d.id));
