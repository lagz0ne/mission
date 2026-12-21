// Golden tests of the commands of road-loop (note, leg show, the done gate): recorded from the Tinker app by
// scripts/golden-record-loop.ts and read by hand; the read steps were checked against the bash CLI when recorded.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { capsule, createScope, operation } from "@tinkered/core";

import { CARD_MAX } from "../../src/mission/ledger-cmds.ts";
import { text } from "../../src/mission/text.ts";

/** The token count of the app itself (text.tokens), through a scope. */
const count = operation({ label: "test.tokens", depends: { text }, run: ({ text: t }, { input }: { input: string }): number => t.tokens(input) });
const probe = capsule({ label: "probe.tokens", exports: { count } });

import { paired } from "../golden-delta.ts";
import { checkCase } from "../golden-run.ts";
import { loopCases } from "../loop-cases.ts";
import { fixtures } from "../world.ts";
import { runApp } from "./run-app.ts";

const DIR = join(import.meta.dir, "..", "golden-loop");
describe("the commands of road-loop", () => {
  for (const c of loopCases(fixtures())) test(c.name, () => checkCase(c, runApp, { dir: DIR, delta: paired }), 60_000);
  test("a leg card is at most 2k tokens (rough count), unless --all", async () => {
    const p = probe({}), live = await createScope({ capsules: [p] }).ready;
    expect(await live.run(p.count, { input: "abcd中文" })).toBe(3);
    const cards = ["leg_show.json", "leg_show_review.json"].flatMap((f) => {
      const g: { steps: { argv: string[]; stdout: string }[] } = JSON.parse(readFileSync(join(DIR, f), "utf8"));
      return g.steps.filter((s) => s.argv[0] === "leg" && s.argv[1] === "show" && !s.argv.includes("--all") && s.stdout !== "");
    });
    expect(cards.length).toBeGreaterThan(10);
    for (const s of cards) expect({ argv: s.argv.join(" "), ok: (await live.run(p.count, { input: s.stdout })) <= CARD_MAX }).toEqual({ argv: s.argv.join(" "), ok: true });
    await live.close();
  });
});
