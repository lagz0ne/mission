// Who may write among a mission's doers, as they start, close and get named on the page (shared/doer-slots.ts).
// Bounds: 6 agents, started in the order of their ids, each once; the page names the first, and for each further place its own doer or nobody, for the second and third the next one too.
// Leaves out: the read of the page and of Paseo's agents; doers started at the same time (doer-cap-parity has them); reasons that repeat (test/tinker/doer-cap.test.ts has them).
import { doerCapSays } from "../shared/doer-slots.ts";

type Id = "aaaaaaa1" | "bbbbbbb2" | "ccccccc3" | "ddddddd4" | "eeeeeee5" | "fffffff6";
const IDS: Id[] = ["aaaaaaa1", "bbbbbbb2", "ccccccc3", "ddddddd4", "eeeeeee5", "fffffff6"];

let doers: { id: Id; created: string }[] = [];
let starts = 0;
let second: "" | "bbbbbbb2" | "ccccccc3" = "";
let third: "" | "ccccccc3" | "ddddddd4" = "";
let fourth: "" | "ddddddd4" = "";
let fifth: "" | "eeeeeee5" = "";

export const start = (): void => {
  const id = IDS[starts];
  if (id === undefined) return;
  starts += 1;
  doers = [...doers, { id, created: `2026-12-22T00:00:0${starts}Z` }];
};
export const close = (id: Id): void => { doers = doers.filter((d) => d.id !== id); };
export const nameSecond = (id: "bbbbbbb2" | "ccccccc3"): void => { second = id; };
export const nameThird = (id: "ccccccc3" | "ddddddd4"): void => { third = id; };
export const nameFourth = (): void => { fourth = "ddddddd4"; };
export const nameFifth = (): void => { fifth = "eeeeeee5"; };

const page = (): string => "Doer: aaaaaaa1" + (second ? `; second: ${second} (12-22) tests` : "") + (third ? `; third: ${third} (12-22) docs` : "")
  + (fourth ? `; fourth: ${fourth} (12-22) app` : "") + (fifth ? `; fifth: ${fifth} (12-22) bench` : "");
const writes = (me: Id): boolean => doerCapSays({ key: "m/s", doers, me, page: page() }) === "";

/** Rule: the oldest doer always writes. */
export const oldestWrites = (): boolean => doers.slice(0, 1).every((d) => writes(d.id));

/** Rule: the second doer writes only when the page names it. */
export const secondNeedsName = (): boolean => doers.slice(1, 2).every((d) => writes(d.id) === (second === d.id));

/** Rule: the third doer needs both reasons and its own name. */
export const thirdNeedsName = (): boolean => doers.slice(2, 3).every((d) => writes(d.id) === (second !== "" && third === d.id));

/** Rule: the fourth doer needs the reasons before it and its own name. */
export const fourthNeedsName = (): boolean => doers.slice(3, 4).every((d) => writes(d.id) === (second !== "" && third !== "" && fourth === d.id));

/** Rule: the fifth doer needs the reasons before it and its own name. */
export const fifthNeedsName = (): boolean => doers.slice(4, 5).every((d) => writes(d.id) === (second !== "" && third !== "" && fourth !== "" && fifth === d.id));

/** Rule: a sixth doer never writes. */
export const sixthNeverWrites = (): boolean => doers.slice(5).every((d) => !writes(d.id));
