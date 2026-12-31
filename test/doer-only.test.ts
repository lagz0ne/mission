import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INSTRUCTIONS } from "../cmds/mcp.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { compactText, holdReason } from "../server/core/hooks.ts";
import { fakePort, loadState } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const old = /\bsolo\b|both modes|mediator mode|start as mediator|mode: <|switch when|build yourself|verify it yourself/i;
for (const core of ["app", "plugin"]) {
  const run = (argv: string[]) => core === "app" ? runApp({ argv }, NOW) :
    runCli(argv, { cfg: worldConfig(), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  for (const cmd of ["new", "long", "start"]) {
    test(`doer only: ${core} ${cmd} delegates without changing historical data or creating a doer`, async () => {
      buildWorld();
      const page = join(ROOT, "proj/gamma/docs/handoff/delegate.md"), prior = "# Handoff\nMode: solo (2026-12-21)\n";
      if (cmd === "start") writeFileSync(page, prior);
      const key = "gamma/delegate";
      const r = await run(cmd === "start" ? ["start", key] : ["new", key, "deliver", ...(cmd === "long" ? ["--long"] : [])]);
      expect(r.code, r.stderr).toBe(0);
      const runs = loadState(STATE).calls.filter(x => x.op === "run");
      expect(runs).toHaveLength(1);
      expect(runs[0]?.labels.role).toBe("lead");
      const prompt = runs[0]?.prompt;
      expect(prompt).not.toMatch(old);
      expect(prompt).toContain("registered Mission doers");
      expect(prompt).toContain("validation");
      expect(prompt).toContain("Never substitute a session subagent");
      expect(prompt).toContain("leave new implementation unassigned");
      expect(prompt).toContain("open one ask leg for a builder");
      expect(prompt).toContain("Only you mark a leg done");
      expect(prompt).toContain("Claude auto or explicit auto-review");
      expect(prompt).toContain("Codex auto means Default Permissions");
      if (cmd === "long") expect(prompt).toContain("Repeat until stopped.");
      if (cmd === "start") expect(readFileSync(page, "utf8")).toBe(prior);
      const rules = await run(["rules", key]);
      expect(prompt).toContain(rules.stdout.trim());
    });
  }
}

test("doer only: local and remote hold and compact reminders have no self-build fallback", async () => {
  buildWorld();
  const cfg = worldConfig(), lead = { project: "gamma", mission: "delegate" };
  mkdirSync(join(cfg.ledgerDir, "gamma"), { recursive: true });
  writeFileSync(join(cfg.ledgerDir, "gamma/delegate.jsonl"), '{"kind":"leg","leg":"build","state":"next"}\n');
  const facts = { end: null, road: true, board: false, worker: false };
  const hold = holdReason(cfg, lead, facts, "lead", { holdOnly: true }) ?? "";
  expect(hold).not.toMatch(old);
  expect(hold).toContain("registered Mission doer");
  expect(hold).toContain("access");
  expect(holdReason(cfg, lead, { ...facts, worker: true }, "lead", { holdOnly: true })).toBeNull();
  expect(holdReason(cfg, { ...lead, mission: "reporter" }, facts, "lead", { holdOnly: true })).toBeNull();
  const compact = await compactText("gamma", "delegate", async () => ({ code: 0, stdout: "" }));
  for (const message of [compact, linkedLeadSkill, INSTRUCTIONS]) {
    expect(message).not.toMatch(old);
    expect(message).toContain("registered Mission doer");
  }
});
