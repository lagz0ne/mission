// The bugs the runner plants (scripts/tla.ts): each in a copy of the shipped code, where its rule must catch it. A rule
// that no bug here can break proves nothing, so test/tla.test.ts wants one for each rule.

export interface Break {
  /** The model, tla/<model>.tla.ts, and its rule that must fail. */
  model: string;
  rule: string;
  /** The shipped file, and its text, there once, with the bug in its place. */
  file: string;
  old: string;
  next: string;
}

const PAIR = "server/core/pair.ts";

export const breaks: readonly Break[] = [
  { model: "doer-cap", rule: "oldestWrites", file: PAIR, old: "if (i <= 0) return \"\";", next: "if (i < 0) return \"\";" },
  { model: "doer-cap", rule: "secondNeedsName", file: PAIR, old: "return secondNamed(page, me) ?", next: "return i === 1 ?" },
  { model: "doer-cap", rule: "thirdNeverWrites", file: PAIR, old: "if (i >= 2) return `", next: "if (i >= 3) return `" },
  { model: "doer-cap-parity", rule: "coresAgree", file: PAIR, old: "Date.parse(x.created) || 0;", next: "Date.parse(x.created) || Infinity;" },
];
