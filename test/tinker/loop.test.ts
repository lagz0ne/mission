// Golden tests of the commands of road-loop (note, leg show, the done gate): recorded from the Tinker app by
// scripts/golden-record-loop.ts and read by hand; the read steps were checked against the bash CLI when recorded.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CARD_MAX } from "../../src/mission/ledger-cmds.ts";

/** The rough count of text.tokens: 4 ASCII signs make one token, each other sign is one. */
function tokens(s: string): number { let a = 0, o = 0; for (const c of s) { if (c.charCodeAt(0) < 128) a++; else o++; } return Math.ceil(a / 4) + o; }

import { checkCase } from "../golden-run.ts";
import { loopCases } from "../loop-cases.ts";
import { fixtures } from "../world.ts";
import { runApp } from "./run-app.ts";

const DIR = join(import.meta.dir, "..", "golden-loop");
describe("the commands of road-loop", () => {
  for (const c of loopCases(fixtures())) test(c.name, () => checkCase(c, runApp, { dir: DIR }), 60_000);
  test("a leg card is at most 2k tokens (rough count), unless --all", () => {
    const g: { steps: { argv: string[]; stdout: string }[] } = JSON.parse(readFileSync(join(DIR, "leg_show.json"), "utf8"));
    const cards = g.steps.filter((s) => s.argv[0] === "leg" && s.argv[1] === "show" && !s.argv.includes("--all") && s.stdout !== "");
    expect(cards.length).toBeGreaterThan(5);
    for (const s of cards) expect(tokens(s.stdout)).toBeLessThanOrEqual(CARD_MAX);
  });
});
