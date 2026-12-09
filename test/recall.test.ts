// Recall (road-loop, the human's word 12-09): leads run on their own for hours, so a question to the human carries two or
// three short sentences to recall it by and the one thing that shows it (code, a diff, a design, a screenshot); the card has room for both.
import { describe, expect, test } from "bun:test";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { cardFrame } from "../server/core/texts.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, settle, STATE, worldConfig } from "./world.ts";

const K = "gamma/solo";
const RECALL = "  The human has been away and reads it cold. Start the question in your report with two or three short sentences they can recall it by: what you were doing, what you found, why it is theirs to decide. Show the one thing that makes it plain: the code (file:line, a diff), the design, a screenshot, a diagram. Note where it is on the ask leg: mission note " + K + " <ask leg> \"evidence: <path>\".\n";

describe("recall: a question to the human can be read cold", () => {
  test("the lead rules carry the recall line right after the --waits line, in the binary and in the plugin core", async () => {
    buildWorld();
    const r = await runApp({ argv: ["rules", K] }, NOW); settle();
    expect(r.stdout).toContain("it prints the question: ask it again in full.\n" + RECALL + "End a turn only with one line");
    const c = await runCli(["rules", K], { cfg: worldConfig(), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
    expect(c.stdout).toContain("it prints the question: ask it again in full.\n" + RECALL + "End a turn only with one line");
  });
  test("the card frame has Context and See right under Decision", () => {
    const f = cardFrame({ p: "gamma", s: "solo", id: "data" } as Parameters<typeof cardFrame>[0]);
    expect(f).toMatch(/\*\*Decision:\*\* [^\n]*\n\*\*Context:\*\* <2-3 short sentences[^\n]*\n\*\*See:\*\* <where to look, not the thing itself[^\n]*; or: none>\n\*\*Why now:\*\*/);
  });
  test("mission card shows the notes on the ask leg, where the reporter finds Context and See; the plugin core says the same", async () => {
    buildWorld();
    await runApp({ argv: ["leg", K, "data", "ask", "the rejection exports? pick: yes"] }, NOW); settle();
    await runApp({ argv: ["note", K, "data", "evidence: docs/exports.png (the export page as it is)"] }, NOW); settle();
    const r = await runApp({ argv: ["card", K, "data"] }, NOW); settle();
    expect(r.stdout).toContain("Notes on it (1 of 1, the oldest first; Context and See come from here):\n");
    expect(r.stdout).toContain(": evidence: docs/exports.png (the export page as it is)\n");
    const c = await runCli(["card", K, "data"], { cfg: worldConfig(), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
    expect(c.stdout).toBe(r.stdout);
  });
  test("the reporter rules say where Context and See come from", async () => {
    buildWorld();
    const r = await runApp({ argv: ["rules", "gamma/reporter"] }, NOW); settle();
    expect(r.stdout).toContain("Put the card in the report as it is in the file.\n     Context and See come from the lead's question and the notes on its leg");
  });
});
