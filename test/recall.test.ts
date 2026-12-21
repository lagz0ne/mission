// Recall (road-loop, the human's word 12-09): leads run on their own for hours, so a question to the human carries two or
// three short sentences to recall it by and the one thing that shows it (code, a diff, a design, a screenshot); the card has room for both.
// The agreed lead rules (mediator-2, docs/research/mediator-2/prompt-next.md) say it shorter: the task, the finding and the reason
// to decide in two or three sentences, one piece of proof, saved as evidence on the ask leg.
import { describe, expect, test } from "bun:test";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { cardFrame } from "../server/core/texts.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, settle, STATE, worldConfig } from "./world.ts";

const K = "gamma/solo";
const WAITS = "  mission leg " + K + " <leg> next \"<what>\" --waits <ask leg>\nIf now prints an unanswered question, repeat it in full.\n";
const RECALL = "In the report give the task, finding and reason to decide in two or three sentences.\nShow one piece of proof. Save it with mission note " + K + " <ask leg> \"evidence: <path>\".\n";

describe("recall: a question to the human can be read cold", () => {
  test("the lead rules carry the recall line right after the --waits and repeat lines, in the binary and in the plugin core", async () => {
    buildWorld();
    const r = await runApp({ argv: ["rules", K] }, NOW); settle();
    expect(r.stdout).toContain(WAITS + RECALL);
    const c = await runCli(["rules", K], { cfg: worldConfig(), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
    expect(c.stdout).toContain(WAITS + RECALL);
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
