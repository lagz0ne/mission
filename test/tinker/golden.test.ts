// Golden tests of the Tinker app: each case runs through a real scope (run-app.ts). The output and the writes must be
// those of the bash CLI, with the changes the human said yes to (golden-delta.ts).
import { describe, test } from "bun:test";

import { allCases } from "../all-cases.ts";
import { delta, lifecycleFix } from "../golden-delta.ts";
import { checkCase } from "../golden-run.ts";
import { fixtures } from "../world.ts";
import { runApp } from "./run-app.ts";

const only = process.env.GOLDEN_ONLY;
describe("the Tinker app gives the output of the bash CLI", () => {
  for (const c of allCases(fixtures())) {
    if (only && !c.name.includes(only)) continue;
    test(c.name, () => checkCase(c, runApp, { delta, fix: lifecycleFix }), 60_000);
  }
});
