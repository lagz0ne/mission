// Registered Mission doers build on all missions. The hold lets a lead turn end while a doer runs.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { type Config, loadConfig } from "../server/core/config.ts";
import { stopHook } from "../server/core/hooks.ts";
import { rulesLead } from "../server/core/texts.ts";
import { rulesLead as appRulesLead } from "../src/mission/texts.ts";
import { holdSays } from "./hook-cases.ts";

const roots: string[] = [];
const tmp = (name: string): string => { const d = mkdtempSync(join(tmpdir(), name)); roots.push(d); return d; };
afterAll(() => { for (const d of roots) rmSync(d, { recursive: true, force: true }); });
const put = (f: string, text: string): void => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };

describe("the rules of a mission name one doer", () => {
  const appRules = async (v: Parameters<typeof rulesLead>[0]): Promise<string> => {
    const live = createScope({});
    await live.ready;
    try { return await live.run(appRulesLead, { input: v }); } finally { await live.close(); }
  };
  test("path decision B and role: doer in both cores, the same text; no worker, no claim or hand-off per leg", async () => {
    const v = { p: "gamma", s: "busy", dir: "/p/gamma", hd: "/p/gamma", id: "", wt: "/w/busy", br: "m-busy" };
    for (const mail of [undefined, 15]) {
      const core = rulesLead({ ...v, mail }), app = await appRules({ ...v, mail });
      expect(app).toBe(core);
      expect(core).toContain("\nYour lead on another host: mission_doer starts your doers on this host, as at home: up to five.\nStart with one doer and write its id on the page. Each additional doer needs its own worktree and a reason: Doer: <id> (<date>); second: <id> (<date>) <why>.");
      expect(core).toContain("Only registered Mission doers own implementation, validation, fixes and shipping.");
      expect(core).not.toMatch(/solo|switch when|both modes/i);
      expect(core).not.toContain("Do a change yourself");
      expect(core).toContain("Never implement, investigate or fix it yourself, not even a small fix.");
      expect(core).toContain("Queue routine changes for the next checkpoint");
      expect(core).toContain("Only you mark a leg done");
      expect(core).toContain("Never substitute a session subagent");
      expect(core).toContain("Verify its live Mission doer role, mission key and id before you brief it or report a handoff.");
      expect(core).not.toContain("try an authorized alternative");
      expect(core).toContain("Never report a job as running without a live owner.");
      // round 3 (the human 12-21 13:15, from Claude Code Projects): the five-part brief, corrections on the page, reports only on ship or block
      expect(core).toContain("\nBrief it once, from the page, in five parts: what the mission is for and which \"Done when\" line this leg serves; where the work happens (worktree, branch, ship);\n");
      // the goal loop (Q157): the doer reports each 15 minutes, the lead asks for nothing and acts on a goal check
      expect(core).toContain("\nIt reports at least each 15 minutes of work. No answer means go on. Never ask it for progress: Mission wakes you when a report is missing.\nOn \"Mission goal check\" look at the goal line, the road and that doer. Act in that turn, or answer with a quiet turn.\n");
      expect(core).toContain("\nWrite each correction from the human on the page too, so a later doer starts with it.\n");
      expect(core).toContain("\nReport only when a leg ships, a thing is blocked or the human must decide. Outside the block say only what is new since the last report. Nothing new: only the end line.\n");
      expect(core).not.toContain("Batch routine news into one report per turn.");
      expect(core).toContain("\nOn resume read the Doer: line and mission ledger gamma/busy. Treat past workflow choices as history.\n");
      expect(core).toContain("\nEnsure verified work ships. On retirement stop each live doer, then log each open stream the stops did not log.\n");
      // slice 5 (roles-build): the doer's controls and grants, started by mission doer, on to the next ready leg in the same turn
      expect(core).toContain("\nRun it with the mission_doer tool; your shell may not.\n");
      expect(core).toContain("\nIn Claude auto or explicit auto-review, check each tool request against the brief and give a reason to allow or deny it. This includes paths outside the worktree, unresolved paths, symlinks and remote paths Mission cannot verify. Resolve profiles on the doer’s daemon. Codex auto means Default Permissions. Keep worktree safeguards for it, other modes and unknown or conflicting providers. Escalate unresolved and remote file paths in those cases.\n");
      expect(core).toContain("\nA step that cannot be undone is the human's: an ask leg, even when mission_doer would let it through. A step you can undo goes: a push to main, a deploy you can roll back. Cannot be undone: a delete with no copy, a message sent outside, a write outside the worktree with no way back.\n");
      expect(core).toContain("next independent assigned leg");
      expect(core).not.toContain("notifyOnFinish");
      expect(core).not.toContain("role: worker");
      expect(core).not.toContain("Leave the build to workers");
      expect(core).not.toContain("mission claim gamma/busy");
      expect(core).not.toContain("mission free gamma/busy");
    }
  });
});

describe("the hold lets a turn end while a doer of the mission runs", () => {
  const ROOT = tmp("doer-hold-"), HOME = join(ROOT, "home"), LIVE = join(HOME, ".paseo"), NOW_MS = Date.parse("2026-12-21T09:00:00Z");
  put(join(ROOT, "config.json"), JSON.stringify({ projects: { alpha: join(ROOT, "proj", "alpha") }, ledgerDir: join(ROOT, "ledgers") }));
  put(join(LIVE, "paseo.pid"), JSON.stringify({ pid: process.pid }));
  const cfg: Config = loadConfig({ HOME, MISSION_CONFIG: join(ROOT, "config.json") });
  let n = 0;
  const agent = (labels: Record<string, string>, lastStatus: string, more: Record<string, unknown> = {}): string => {
    const id = `${String(++n).padStart(8, "0")}-0000-4000-8000-000000000000`;
    put(join(LIVE, "agents", "d1", id + ".json"), JSON.stringify({ id, labels, lastStatus, ...more }));
    return id;
  };
  const mission = (slug: string): string => {
    put(join(ROOT, "ledgers", "alpha", slug + ".jsonl"), [["a", "now"], ["b", "next"]].map(([leg, state]) =>
      JSON.stringify({ t: "2026-12-21T08:00:00Z", by: "human", kind: "leg", leg, state, text: "what " + leg })).join("\n") + "\n");
    return agent({ project: "alpha", mission: slug, role: "lead" }, "running");
  };
  const stop = (lead: string, last: string): string => stopHook(cfg, lead, JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: last }), () => NOW_MS);
  const why = (out: string): string => (out === "" ? "" : JSON.parse(out).reason);

  test("no doer runs: held, and the text names the doer; a running doer of this mission: the turn ends", () => {
    const lead = mission("solo");
    expect(why(stop(lead, "I fixed the test."))).toBe(holdSays("alpha/solo", "a, b"));
    expect(holdSays("alpha/solo", "a, b")).toContain("No doer of alpha/solo runs.");
    // a doer that is idle, archived, or of another mission does not count
    agent({ project: "alpha", mission: "solo", role: "doer", leg: "a" }, "idle");
    agent({ project: "alpha", mission: "solo", role: "doer", leg: "a" }, "running", { archivedAt: "2026-12-21T08:30:00Z" });
    agent({ project: "alpha", mission: "other", role: "doer", leg: "a" }, "running");
    expect(why(stop(lead, "I fixed the test."))).toBe(holdSays("alpha/solo", "a, b"));
    agent({ project: "alpha", mission: "solo", role: "doer", leg: "a" }, "running");
    expect(stop(lead, "I fixed the test.")).toBe("");
  });
  test("a running worker still lets the turn end, as before", () => {
    const lead = mission("old");
    agent({ project: "alpha", mission: "old", role: "worker", leg: "a", stream: "a.1" }, "initializing");
    expect(stop(lead, "I started the worker.")).toBe("");
  });
});
