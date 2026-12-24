import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../server/core/cli.ts";
import { runCheckProcess } from "../server/core/check.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, worldConfig } from "./world.ts";
import { projectChatPrompt } from "../shared/project-chat.ts";

const key = "gamma/solo", task = key + ".export.csv";
const ledger = join(ROOT, "ledgers/gamma/solo.jsonl");
const file = join(ROOT, "ledgers/_reporter/gamma/decisions/solo.export.csv.md");
function leg(leg: string, state: string, after?: string) {
  mkdirSync(join(ROOT, "ledgers/gamma"), { recursive: true });
  appendFileSync(ledger, JSON.stringify({ kind: "leg", t: "2026-12-01T00:00:00Z", leg, state, after, text: "Ship?", by: "lead" }) + "\n");
}

for (const core of ["app", "plugin"]) {
  const run = (...argv: string[]) => core === "app" ? runApp({ argv }, NOW)
    : runCli(argv, { cfg: worldConfig(), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  const card = (...args: string[]) => run("card", key, "export.csv", ...args);
  test(core + " numbers historical first asks once, independent of road order, closing and reopening", async () => {
    buildWorld();
    leg("export.csv", "next");
    leg("old", "ask");
    leg("old", "ask");
    leg("old", "done");
    leg("export.csv", "ask");
    leg("new", "ask", "old");
    leg("export.csv", "ask", "new");
    expect((await card()).stdout).toContain("Q2 · " + task);
    expect((await run("card", key, "new")).stdout).toContain("Q3 · gamma/solo.new");
    expect((await run("card", key, "old")).stdout).toContain("Q1 · gamma/solo.old");
    leg("export.csv", "cut");
    const closed = await card();
    expect(closed.stdout).toContain("Q2 · " + task);
    expect(closed.stdout).toContain("do not ask again");
    leg("export.csv", "ask");
    expect((await card("--new")).code).toBe(0);
    const frame = readFileSync(file, "utf8");
    expect(frame).toContain("### Q2 · " + task);
    expect(frame).toContain(task + " custom: your own answer");
    expect(frame).toContain(task + " A");
    expect(frame).toContain(task + " B");
    expect(frame).toContain("impact");
    expect((await run("card", key, "never")).stdout).not.toMatch(/Q\d+ · /);
  });
  test(core + " lints the keyed custom answer, index and context without breaking legacy cards", async () => {
    buildWorld();
    expect((await run("card", "alpha/levuh-r", "x", "--lint")).code).toBe(0);
    leg("export.csv", "ask");
    await card("--new");
    const frame = readFileSync(file, "utf8");
    const legacy = readFileSync(join(ROOT, "ledgers/_reporter/alpha/decisions/levuh-r.x.md"), "utf8");
    const filled = legacy.replace(/^### .+$/m, frame.split("\n")[0] ?? "")
      .replace("**Why now:**", "**Context:** One release is ready. Waiting delays both.\n**See:** run 123\n**Why now:**")
      .replace(/^\*\*Answer with:.+$/m, frame.split("\n").find(x => x.startsWith("**Answer with:")) ?? "");
    const lint = async (body: string) => { writeFileSync(file, body); return card("--lint"); };
    const ok = await lint(filled);
    expect(ok.code, ok.stdout).toBe(0);
    for (const bad of [filled.replace("Q1", "Q9"), filled.replace(task + " custom:", "other/task.x custom:"), filled.replace(/\*\*Context:.+/, ""), filled.replace(/\*\*See:.+/, ""), filled.replace(/custom:.+/, "")])
      expect((await lint(bad)).code).toBe(1);
  });
  test(core + " puts the same question protocol up front for leads and both Project chat starts", async () => {
    buildWorld();
    const lead = (await run("rules", key)).stdout, manager = (await run("rules", "gamma/reporter")).stdout;
    for (const rules of [lead, manager, ...[false,true].map(resume => projectChatPrompt({ p: "gamma", hd: ROOT }, resume, manager))]) {
      const first = rules.slice(0, 1500);
      for (const term of ["GenUI even for one", "topic-labeled buttons", "distinct empty variable per question", '$export = ""', "Blank", "never consent", "mission card", "Q1", "Send(", "Input(", "custom:", "plain text", "preselect", "tradeoff", "impact", "what waits", "stale", "ambiguous"])
        expect(first).toContain(term);
      expect(rules).not.toContain("Put the card in the report as it is");
    }
  });
}
