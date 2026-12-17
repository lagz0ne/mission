// b-rules: on a daemon Mission owns, a lead starts with the lead rules as its system prompt and the mission tools as an
// MCP server told its id, its daemon home and its config; on any other daemon the run is as the bash CLI's (the golden
// tests hold that too).
import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { rulesLead } from "../server/core/texts.ts";
import { loadState } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, settle } from "./world.ts";

const SELF = "/opt/mission/bin/mission";
const MARK = join(ROOT, "home", ".paseo", ".mission-daemon");
const run = async (argv: string[], env: Record<string, string> = { MISSION_SELF: SELF }) => { const r = await runApp({ argv, env }, NOW); settle(); return r; };
const lastRun = () => loadState(STATE).calls.filter((c) => c.op === "run").at(-1);
const setState = (f: (st: ReturnType<typeof loadState>) => void) => { const st = loadState(STATE); f(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const POINTER = 'Your lead rules are in your system prompt; the mission tools are on the MCP server "mission".';
const owned = () => { buildWorld(); writeFileSync(MARK, ""); };

describe("a lead's session on Mission's daemon", () => {
  test("start: its id chosen here, the rules of its mission as the system prompt, the mission tools told the id, home and config", async () => {
    owned();
    const r = await run(["start", "gamma/solo"]);
    expect(r.code).toBe(0);
    const c = lastRun(), id = r.stdout.trim().split("\n").pop() ?? "";
    expect(c?.session?.agentId).toMatch(UUID);
    expect(id).toBe(c?.session?.agentId);
    const rules = (await run(["rules", "gamma/solo"])).stdout.replace(/\n$/, "");
    expect(c?.session?.systemPrompt).toBe(rules);
    expect(rules).toStartWith("These are your lead rules");
    expect(c?.session?.mcpServers).toEqual({ mission: { type: "stdio", command: SELF, args: ["mcp"], env: { PASEO_AGENT_ID: id, PASEO_HOME: join(ROOT, "home", ".paseo"), MISSION_CONFIG: join(ROOT, "config.json") } } });
    // the first prompt points to the rules instead of carrying them twice; the rest of the run is as before
    expect(c?.prompt).not.toContain("These are your lead rules");
    expect(c?.prompt).toEndWith(POINTER);
    expect(c?.labels).toEqual({ project: "gamma", mission: "solo", role: "lead", gen: "1" });
    expect(r.stderr).not.toContain("mission:");
  });
  test("new: the same, with a new id for each lead and the rules of its own mission", async () => {
    owned();
    expect((await run(["new", "gamma/fresh", "a new goal"])).code).toBe(0);
    const a = lastRun();
    expect((await run(["new", "gamma/other", "another goal"])).code).toBe(0);
    const b = lastRun();
    expect(a?.session?.agentId).not.toBe(b?.session?.agentId);
    expect(a?.session?.systemPrompt).toContain("mission claim gamma/fresh");
    expect(b?.session?.systemPrompt).toContain("mission claim gamma/other");
    expect(a?.prompt).toStartWith("fresh: a new goal.");
    expect(a?.prompt).toEndWith(POINTER);
  });
  test("orchestration keeps the lead available during long or high-traffic missions in both cores", async () => {
    owned();
    expect((await run(["new", "gamma/busy", "keep watch", "--long"])).code).toBe(0);
    const system = lastRun()?.session?.systemPrompt;
    const mission = { p: "gamma", s: "busy", dir: ROOT, hd: ROOT, id: "" };
    const main = rulesLead(mission);
    const branch = rulesLead({ ...mission, wt: ROOT, br: "m-busy" });
    expect(main).toContain("share one checkout");
    expect(branch).toContain("on branch m-busy");
    for (const rules of [system, main, branch]) {
      expect(rules).toContain("For long-running or high-traffic missions");
      expect(rules).toContain("orchestration mode");
      expect(rules).toContain("project manager");
      expect(rules).toContain("Delegate implementation to workers");
      expect(rules).toContain("available to the human");
      expect(rules).toContain("owner, scope, progress, evidence, blockers and next step");
    }
    expect((await run(["rules", "gamma/reporter"])).stdout).not.toContain("orchestration mode");
  });
  test("a reporter gets the reporter's rules", async () => {
    owned();
    expect((await run(["reporter", "gamma"])).code).toBe(0);
    const c = lastRun();
    expect(c?.session?.systemPrompt).toBe((await run(["rules", "gamma/reporter"])).stdout.replace(/\n$/, ""));
    expect(c?.session?.systemPrompt).not.toBe((await run(["rules", "gamma/solo"])).stdout.replace(/\n$/, ""));
  });
  test("another daemon (no mark in its home): no session, the prompt and run of the bash CLI", async () => {
    buildWorld();
    rmSync(MARK, { force: true });
    expect((await run(["start", "gamma/solo"])).code).toBe(0);
    const c = lastRun();
    expect("session" in (c ?? {})).toBe(false);
    expect(c?.prompt).toContain("These are your lead rules");
  });
  test("Mission's daemon but a program that cannot be named: one line, no session", async () => {
    owned();
    const r = await run(["start", "gamma/solo"], {});
    expect(r.code).toBe(0);
    expect("session" in (lastRun() ?? {})).toBe(false);
    expect(r.stderr).toContain("cannot be named for the lead's MCP server");
  });
  test("with PASEO_HOST the daemon is another's: no session, nothing said", async () => {
    owned();
    const r = await run(["start", "gamma/solo"], { SELF_WHY: "remote" });
    expect("session" in (lastRun() ?? {})).toBe(false);
    expect(r.stderr).not.toContain("mission:");
  });
  test("a harness with no system prompt (ACP) keeps the rules in its first prompt, and gets the tools", async () => {
    owned();
    expect((await run(["start", "gamma/solo"], { MISSION_SELF: SELF, MISSION_LEAD: "copilot/gpt-5" })).code).toBe(0);
    const c = lastRun();
    expect(c?.session?.mcpServers?.mission?.command).toBe(SELF);
    expect(c?.prompt).toContain("These are your lead rules");
    expect(c?.prompt).not.toContain(POINTER);
  });
  test("an old daemon: its error, then what to do", async () => {
    owned();
    setState((st) => { st.fail = { run: "Failed to create agent: Update the host to use caller-selected creation IDs." }; });
    const r = await run(["start", "gamma/solo"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Error: Failed to create agent: Update the host to use caller-selected creation IDs.\nmission: the daemon is older than this command line: mission daemon stop, then mission daemon start\n");
  });
  test("a daemon that gives another id: said, the id it gave is the one used", async () => {
    owned();
    setState((st) => { st.ignoreId = true; });
    const r = await run(["start", "gamma/solo"]);
    const id = r.stdout.trim().split("\n").pop() ?? "";
    expect(id).not.toBe(lastRun()?.session?.agentId);
    expect(r.stderr).toContain(`the daemon gave the lead id ${id}, not ${lastRun()?.session?.agentId}`);
  });
});
