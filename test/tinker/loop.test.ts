// Golden tests of the commands of road-loop (note, leg show, the done gate): recorded from the Tinker app by
// scripts/golden-record-loop.ts and read by hand; the read steps were checked against the bash CLI when recorded.
import { describe, test } from "bun:test";
import { join } from "node:path";

import { checkCase } from "../golden-run.ts";
import { loopCases } from "../loop-cases.ts";
import { fixtures } from "../world.ts";
import { runApp } from "./run-app.ts";

const DIR = join(import.meta.dir, "..", "golden-loop");
describe("the commands of road-loop", () => {
  for (const c of loopCases(fixtures())) test(c.name, () => checkCase(c, runApp, { dir: DIR }), 60_000);
});
