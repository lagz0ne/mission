// One word of the human counts once (leg trust-chain): the four roles get the same words, and each its own part.
import { createScope } from "@tinkered/core";
import { expect, test } from "bun:test";
import { rulesLead, rulesReporter } from "../server/core/texts.ts";
import { DECISION_DOER, DECISION_LEAD, DECISION_REPORTER, DECISION_REVIEWER, DECISION_RULES } from "../shared/decisions.ts";
import { DOER_ROLE, REVIEWER_ROLE } from "../shared/doer-brief.ts";
import { rulesLead as appLead, rulesReporter as appReporter } from "../src/mission/texts.ts";

const v = { p: "p", s: "m", dir: "/w", hd: "/w", id: "" };
const parts = [DECISION_LEAD, DECISION_DOER, DECISION_REVIEWER, DECISION_REPORTER];

test("lead, doer, reviewer and reporter get the same words on a decision, and only their own part", async () => {
  const app = createScope({});
  await app.ready;
  try {
    const roles: [string, string][] = [
      [rulesLead(v), DECISION_LEAD], [await app.run(appLead, { input: v }), DECISION_LEAD],
      [DOER_ROLE, DECISION_DOER], [REVIEWER_ROLE, DECISION_REVIEWER],
      [rulesReporter(v), DECISION_REPORTER], [await app.run(appReporter, { input: v }), DECISION_REPORTER],
    ];
    for (const [text, own] of roles) {
      expect(text.split(DECISION_RULES)).toHaveLength(2);
      expect(parts.filter((x) => text.includes(x))).toEqual([own]);
    }
  } finally { await app.close(); }
});
