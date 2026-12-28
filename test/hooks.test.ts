// The lead hooks say what the bash hooks said: the cases of hook-cases.ts against test/golden-hooks.json, which
// scripts/golden-record-hooks.ts recorded from lead-budget.mjs, lead-ledger.sh and mission-guard.sh.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HIDDEN_LINES } from "../shared/hidden-lines.ts";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { ACTIVITY_REASON, ACTIVITY_TOOL, activityAsked, DOOR_REASON, DOOR_TOOL, doorAsked, guardHook, KEYS_REASON, KEYS_TOOL, keysAsked, makesLead, sendsKeys, startsAgent } from "../server/core/guard.ts";
import { agentRecords } from "../server/core/ctx.ts";
import { crewAgent, isLeadAgent, leadOf, roadNudge, sessionStartHook, stopHook } from "../server/core/hooks.ts";
import { fakePort } from "./fake-paseo.ts";
import { noAge, questioned, stopDelta } from "./golden-delta.ts";
import { hookCases, holdSays } from "./hook-cases.ts";
import { agents, buildWorld, fixtures, NOW, readGold, ROOT, STATE, worldConfig } from "./world.ts";

const GOLD: { name: string; stdout: string; code: number; log?: string }[] = readGold(join(import.meta.dir, "golden-hooks.json"));
const LOG = join(ROOT, "home", ".cache", "lead-budget", "road-nudge.log");
const cases = hookCases(fixtures());
// what the bash hooks said, with the changes the human said yes to (leg six, 12-08: the Stop block, the question rule)
const said = (s: string): string => noAge(questioned(stopDelta(s)));
// The goal loop (the human, 12-21: a mission runs on until its goal is met or it is retired): the Stop hook holds a lead
// that has a ready leg and no worker, before it looks at the report. In the world the first and the third mission of
// alpha have legs that are now or next, and no agent of the world is a worker. So these turn ends, which the bash hook
// let pass or sent back for their road, now end in the hold. The road nudge under the hold still says what bash said.
// The third mission has two asks too, and its ready legs wait on neither: its end on the human is held as well (the
// cross-review, 12-21: an ask beside a ready leg does not let the turn end). A turn that ends "WAITING: jobs" or the old
// "WAITING: workers" is not held (speed.1, 12-21: the hold text says a running job ends a turn): those cases end in the
// road nudge, as the bash hook did.
const FX = fixtures(), HOLD_0 = holdSays(`alpha/${FX.missions.alpha[0]}`, "n8, n0h, n0b, n0c and 3 more"), HOLD_2 = holdSays(`alpha/${FX.missions.alpha[2]}`, "wonago, cipo, civow, wokihoh and 1 more");
const HELD: Record<string, string> = Object.fromEntries([
  ...["a report with its road, to the human", "a report with no road", "a turn that is no report", "WAITING in the middle is no report",
    "signs before WAITING, small letters, empty lines after it", "an agent with two records", "no last message"].map((name) => ["stop: " + name, HOLD_0]),
  ...["to the human, while legs wait on the human"].map((name) => ["stop: " + name, HOLD_2]),
]);
// the ends the hold trusts: each is a lead with a ready leg and no worker, so only the word lets it pass
const TRUSTED = ["jobs, while legs wait on the human", "jobs and no road, while legs wait on the human", "jobs, with a road and no leg that waits", "the old word workers"].map((name) => "stop: " + name);
const block = (reason: string): string => JSON.stringify({ decision: "block", reason });
/** what the hook says at the end of a case: the hold where it holds, else what bash said */
const end = (name: string, gold: string): string => (name in HELD ? block(HELD[name]) : said(gold));

describe("the lead hooks say what the bash hooks said", () => {
  test("each case has its golden record, and some cases do say something", () => {
    expect(GOLD.map((g) => g.name)).toEqual(cases.map((c) => c.name));
    for (const name of [...Object.keys(HELD), ...TRUSTED]) expect(cases.map((c) => c.name)).toContain(name);
    for (const name of TRUSTED) expect(name in HELD).toBe(false);
    for (const hook of ["stop", "session-start", "guard"]) expect(GOLD.filter((g) => g.name.startsWith(hook) && g.stdout !== "").length).toBeGreaterThan(2);
  });
  let built = false;
  for (const [i, c] of cases.entries()) {
    test(c.name, async () => {
      if (!built) { buildWorld(); built = true; }
      const g = GOLD[i], cfg = worldConfig(), id = c.agent ?? "";
      rmSync(LOG, { force: true });
      // each case is a chat that showed no road yet
      rmSync(join(ROOT, "home", ".cache", "lead-budget", "road-shown"), { recursive: true, force: true });
      let stdout = "";
      if (c.hook === "guard") stdout = guardHook(c.stdin);
      else if (c.hook === "stop") stdout = stopHook(cfg, id, c.stdin, () => NOW);
      else stdout = await sessionStartHook(cfg, id, async (argv) => runCli(argv, { cfg, agentId: id, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }));
      if (c.name === "session-start: a reporter") expect(stdout).toContain(HIDDEN_LINES);
      if (c.name in HELD) {
        // the hold speaks first, and the road nudge wrote no line; then the road nudge alone, as the bash hook was
        expect({ name: c.name, stdout }).toEqual({ name: c.name, stdout: block(HELD[c.name]) });
        expect(existsSync(LOG)).toBe(false);
        const reason = roadNudge(cfg, leadOf(agentRecords(cfg, id)[0]?.labels)!, JSON.parse(c.stdin).last_assistant_message, id, () => NOW);
        stdout = reason === null ? "" : block(reason);
      }
      expect({ name: c.name, stdout: noAge(stdout) }).toEqual({ name: c.name, stdout: said(g.stdout) });
      // the new words of the Stop block, as they are (not only through stopDelta)
      if (c.name === "stop: a report with no road") expect(stdout).toContain("Then send only the output of mission road alpha/");
      if (c.name === "stop: jobs, while legs wait on the human") expect(stdout).toContain("Then send only the end line. Do not send the report again: the human has read the news.");
      expect(g.code).toBe(0);
      if (c.hook === "stop") {
        let log = "";
        try { log = readFileSync(LOG, "utf8").replace(/^\S+ /gm, ""); } catch { /* no nudge */ }
        expect({ name: c.name, log }).toEqual({ name: c.name, log: g.log ?? "" });
      }
    }, 60_000);
  }
});

describe("the hook bin, as Claude Code starts it", () => {
  const BIN = join(import.meta.dir, "..", "bin", "mission-hook");
  // no daemon of this machine is named here: a hook that needs Paseo and gets none says nothing, it reaches nothing real
  const env = (agent?: string): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off", MISSION_NOW: String(NOW / 1000), ...(agent ? { PASEO_AGENT_ID: agent } : {}) });
  const pick = (name: string) => { const i = cases.findIndex((c) => c.name === name); if (i === -1) throw new Error("no case: " + name); return { c: cases[i], g: GOLD[i] }; };
  // two ends in the hold, two in the road nudge (no ledger, a reporter), one that passes (each leg of its road is done)
  for (const name of ["guard: a lead made with paseo run", "guard: paseo run with no lead label", "stop: a report with no road", "stop: a report with its road, to the human", "stop: a lead of a mission with no ledger", "stop: a reporter with no board", "stop: jobs, with a road", "session-start: a lead that runs", "session-start: a chat that is no lead"]) {
    test(name, () => {
      buildWorld();
      const { c, g } = pick(name), r = spawnSync(BIN, [c.hook], { input: c.stdin, encoding: "utf8", cwd: ROOT, env: env(c.agent) });
      expect({ stdout: noAge(r.stdout), code: r.status }).toEqual({ stdout: end(name, g.stdout), code: 0 });
    }, 30_000);
  }
  // the starter takes node when a machine has no bun; node runs TypeScript from version 22.18 on
  const node = spawnSync("node", ["--version"], { encoding: "utf8" }), [major, minor] = (node.stdout ?? "").replace("v", "").split(".").map(Number);
  test.skipIf(node.status !== 0 || major < 22 || (major === 22 && minor < 18))("with node in place of bun, the hooks say the same", () => {
    buildWorld();
    for (const name of ["guard: a lead made with paseo run", "guard: paseo run with no lead label", "stop: a report with no road", "stop: a lead of a mission with no ledger", "session-start: a lead that runs"]) {
      const { c, g } = pick(name), r = spawnSync("node", [BIN + ".ts", c.hook], { input: c.stdin, encoding: "utf8", cwd: ROOT, env: { ...env(c.agent), NODE_NO_WARNINGS: "1" } });
      expect({ name, stdout: noAge(r.stdout), code: r.status }).toEqual({ name, stdout: end(name, g.stdout), code: 0 });
    }
  }, 60_000);
  test("a fault of the hook itself never stops a session: no output, exit 0", () => {
    buildWorld();
    const A = agents(fixtures());
    // a config file that is not JSON is a fault for each command; an event that no hook has a name for is one too
    writeFileSync(ROOT + "/bad.json", "{");
    for (const [event, more] of [["stop", { MISSION_CONFIG: ROOT + "/bad.json" }], ["session-start", { MISSION_CONFIG: ROOT + "/bad.json" }], ["no-such-event", {}], ["", {}]] as [string, Record<string, string>][]) {
      const r = spawnSync(BIN, event ? [event] : [], { input: '{"last_assistant_message":"WAITING: human - x"}', encoding: "utf8", cwd: ROOT, env: { ...env(A.l0.id), ...more } });
      expect({ event, stdout: r.stdout, code: r.status }).toEqual({ event, stdout: "", code: 0 });
    }
  }, 30_000);
});

describe("a command of the hook that takes too long", () => {
  const A = agents(fixtures()), fast = { ledger: 0.05, road: 0.05, board: 0.05, rules: 0.05 };
  const run = (slow: string) => async (argv: string[]) => (argv[0] === slow ? new Promise<never>(() => {}) : runCli(argv, { cfg: worldConfig(), agentId: A.l0.id, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }));
  test("the road hangs: the lead still gets its ledger and its rules; the ledger hangs: nothing, as in bash", async () => {
    buildWorld();
    const whole = said(GOLD[cases.findIndex((c) => c.name === "session-start: a lead that runs")].stdout), first = "Your context was just compacted. The ledger is the source of truth for open work and the road, not the summary.\n";
    const noRoad = await sessionStartHook(worldConfig(), A.l0.id, run("road"), fast);
    expect(noRoad.startsWith(first + "\n\n")).toBe(true);
    expect(whole.endsWith(noRoad.slice(first.length))).toBe(true);
    expect(noRoad.length).toBeGreaterThan(2000);
    expect(await sessionStartHook(worldConfig(), A.l0.id, run("ledger"), fast)).toBe("");
    const noRules = await sessionStartHook(worldConfig(), A.l0.id, run("rules"), fast);
    expect(noRules.endsWith("Your mission rules (the summary can drop them):\n\n")).toBe(true);
    // a command that fails by a fault counts as failed too
    expect(await sessionStartHook(worldConfig(), A.l0.id, async () => { throw new Error("broken"); }, fast)).toBe("");
  });
});

describe("who is a lead, and what makes one by hand", () => {
  test("a lead has the role, a project and a mission", () => {
    expect(leadOf({ role: "lead", project: "a", mission: "b" })).toEqual({ project: "a", mission: "b" });
    for (const L of [null, undefined, {}, { role: "lead" }, { role: "lead", project: "a" }, { role: "lead", project: "", mission: "b" }, { role: "retired", project: "a", mission: "b" }, { role: "lead", project: 1, mission: "b" }]) expect(leadOf(L as any)).toBeNull();
  });
  test("the guard reads the command line by line", () => {
    expect(makesLead("paseo run --label role=lead")).toBe(true);
    expect(makesLead("paseo\nrun --label role=lead")).toBe(false);
    expect(makesLead("xpaseo run role=lead")).toBe(true);
  });
  test("the guard sees a lead made by hand behind paseo's global options, and agent run", () => {
    for (const c of ["paseo --host h:1 run --label role=lead x", "paseo --host=h:1 run --label role=lead x", "paseo -o json run --label role=lead x",
      "paseo --format yaml --json -q --no-headers --no-color run --label role=lead x", "paseo --home /x/.paseo run --label role=lead x",
      "paseo --home /x agent update a1 --label role=lead", "paseo agent --host h:1 update a1 --label role=lead", "paseo agent run --label role=lead x",
      "paseo --host h:1 agent -q run --label role=lead x", "paseo -qo json run --label role=lead x", "paseo agent -qo yaml run --label role=lead x", 'paseo --home "/tmp/a b" run --label role=lead x',
      "paseo" + " -q".repeat(65) + " run --label role=lead x", "ls; paseo --host h:1 run --label role=lead x", "x=$(paseo --json run --label role=lead x)",
      "paseo --host h:1 'run' --label role=lead x", "paseo -q 2>/dev/null run --label role=lead x", "paseo -q >>log 2>&1 run --label role=lead x",
      'echo "$(paseo -q run --label role=lead x)"', 'echo "a `paseo --json run --label role=lead x`"', "paseo -q < in run --label role=lead x", "paseo -q &>/dev/null run --label role=lead x",
      'echo "$(pwd)" && paseo -q run --label role=lead x', 'paseo --home "$(pwd)/.paseo" run --label role=lead x', 'paseo -q run --label role="lead" x',
      "paseo -q run --label role='lead' x",
      "paseo --host $(hostname):6767 run --label role=lead x", "paseo --host `hostname`:6767 run --label role=lead x", 'echo "x $(paseo --host h run --label role=lead x) y"', "cd /w && paseo  --host h:1   run --label role=lead x"]) expect({ c, lead: makesLead(c) }).toEqual({ c, lead: true });
    for (const c of ["paseo --host h:1 ls role=lead", "paseo --host h:1 run --title x", "paseo --host\nrun --label role=lead", "paseo agent ls role=lead",
      "paseo --host h:1 runner role=lead", "paseo --host h:1 send a1 role=lead", "paseo agent --host h:1 inspect a1 role=lead", "paseo --host h:1; run --label role=lead", "paseo --host h:1 | run role=lead", "paseo -q > run --label role=lead", 'echo "paseo -q run role=lead"', "paseo -q run --label owner=lead x"]) expect({ c, lead: makesLead(c) }).toEqual({ c, lead: false });
    // A long run of options is read in one pass, so the guard never stalls a command.
    const t = performance.now();
    expect(makesLead("paseo" + " --host".repeat(5000) + " x role=lead")).toBe(false);
    expect(makesLead("paseo" + " --host h".repeat(30) + " run role=lead")).toBe(true);
    expect(makesLead("paseo" + " --paseo".repeat(20000) + " x role=lead")).toBe(false);
    expect(makesLead("paseo" + " --paseo".repeat(40000) + " x; paseo --host h run --label role=lead x")).toBe(true);
    expect(sendsKeys("paseo terminal" + " --host".repeat(40) + " x")).toBe(false);
    expect(makesLead(('echo "$(' .repeat(500) + "x".repeat(994990) + ')"').repeat(2) + " role=lead")).toBe(false);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("a lead types into a terminal only through mission terms (mission/terminal paseo-keys)", () => {
  const BIN = join(import.meta.dir, "..", "bin", "mission-hook");
  const env = (agent: string): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off", PASEO_AGENT_ID: agent });
  const tool = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: KEYS_TOOL, tool_input: { terminalId: "t1", keys: ["hunter2", "Enter"] } });
  const shell = (command: string) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
  const FAR = "dddddddd-4444-4444-8444-444444444444", NONE = "eeeeeeee-5555-4555-8555-555555555555";
  const farFile = join(ROOT, "home", ".local", "state", "mission", "leads", FAR + ".json");
  test("the paseo CLI's send-keys, with its options before, and Paseo's tool are keys; other terminal words are not", () => {
    for (const c of ["paseo terminal send-keys t1 ls", "paseo --host h:1 terminal send-keys t1 y", "cd /x && paseo -o json terminal  send-keys t1 'pw'", "paseo terminal --host h:1 send-keys t1 y", "paseo terminal -q --json send-keys t1 y", "FOO=1 paseo terminal send-keys t1 y", "/opt/bin/paseo terminal send-keys t1 y", "ls; paseo terminal send-keys t1 y", "x=$(paseo terminal send-keys t1 y)", "sudo paseo terminal send-keys t1 y", "sudo -u root paseo terminal send-keys t1 y", "env -i paseo terminal send-keys t1 y", "env -i A=1 paseo terminal send-keys t1 y"]) expect(sendsKeys(c)).toBe(true);
    for (const c of ["paseo terminal ls", "paseo terminal capture t1", "echo paseo terminal send-keysX", "paseox terminal send-keys t1", "paseo\nterminal send-keys t1", "paseo terminal capture t1", "paseo terminal -q capture send-keys", "mission send a/b \"use paseo terminal send-keys t1\"", "mission note a/b x 'found: paseo terminal send-keys t1 y'", "echo paseo terminal send-keys t1", "git commit -m \"guard: paseo terminal send-keys\"", "mission send a/b \"line one \\\nuse paseo terminal send-keys t1\""]) expect(sendsKeys(c)).toBe(false);
    expect(keysAsked(tool)).toBe(true);
    expect(keysAsked(shell("paseo terminal send-keys t1 y"))).toBe(true);
    expect(keysAsked(shell("ls"))).toBe(false);
    expect(keysAsked("not json")).toBe(false);
    // the guard of a lead made by hand does not change
    expect(guardHook(tool)).toBe("");
  });
  test("a lead is one by its token file on another host, or by its record at home", () => {
    buildWorld();
    const A = agents(fixtures()), cfg = worldConfig(), home = ROOT + "/home";
    expect(isLeadAgent(cfg, A.l0.id, home)).toBe(true);
    expect(isLeadAgent(cfg, NONE, home)).toBe(false);
    expect(isLeadAgent(cfg, "../x", home)).toBe(false);
    mkdirSync(join(farFile, ".."), { recursive: true });
    writeFileSync(farFile, "{}");
    try { expect(isLeadAgent(cfg, FAR, home)).toBe(true); } finally { rmSync(farFile, { force: true }); }
  });
  test("the hook bin refuses a lead's keys, by Paseo's tool and by the paseo CLI, and lets each other session's pass", () => {
    buildWorld();
    const A = agents(fixtures());
    const run = (agent: string, input: string) => spawnSync(BIN, ["guard"], { input, encoding: "utf8", cwd: ROOT, env: env(agent) });
    for (const input of [tool, shell("paseo terminal send-keys t1 y")]) {
      const r = run(A.l0.id, input);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: KEYS_REASON });
      expect(run(NONE, input)).toMatchObject({ stdout: "", status: 0 });
    }
    mkdirSync(join(farFile, ".."), { recursive: true });
    writeFileSync(farFile, "{}");
    try { expect(JSON.parse(run(FAR, tool).stdout).hookSpecificOutput.permissionDecision).toBe("deny"); } finally { rmSync(farFile, { force: true }); }
    // a lead's other shell commands pass, with nothing loaded for them
    expect(run(A.l0.id, shell("paseo terminal ls"))).toMatchObject({ stdout: "", status: 0 });
  }, 30_000);
});

describe("a lead does not read a whole chat with Paseo's get_agent_activity (mission/mediator-2 crew-door)", () => {
  const BIN = join(import.meta.dir, "..", "bin", "mission-hook"), id = "1".repeat(8) + "-0000-4000-8000-000000000000";
  const env = (agent: string): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off", PASEO_AGENT_ID: agent });
  const tool = (name: string, more: object = {}) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, tool_input: { agentId: id, ...more } });
  test("only that tool asks; its line names what to use instead", () => {
    for (const x of [tool(ACTIVITY_TOOL), tool(ACTIVITY_TOOL, { limit: 1 }), JSON.stringify({ tool_name: ACTIVITY_TOOL })]) expect(activityAsked(x)).toBe(true);
    for (const x of ["", "not json", "null", tool("mcp__paseo__get_agent_status"), tool("Bash", { command: "paseo logs x --tail 20 --json" }), tool("Bash", { command: "echo mcp__paseo__get_agent_activity" })]) expect({ x, asked: activityAsked(x) }).toEqual({ x, asked: false });
    expect(ACTIVITY_TOOL).toBe("mcp__paseo__get_agent_activity");
    expect(ACTIVITY_REASON).toContain("paseo logs <id> --tail 20 --json");
    expect(ACTIVITY_REASON).toContain("stream lines: mission ledger <project>/<slug>");
    // the daemon it asks without a word is not Mission's own, and following a chat reads all of it
    expect(ACTIVITY_REASON).toContain("--home ~/.local/share/mission-daemon/home"); expect(ACTIVITY_REASON).toContain("--follow");
  });
  test("the hook bin refuses it for a lead, a doer, a reviewer and the project's chat; each other session's pass", () => {
    buildWorld();
    const A = agents(fixtures()), dir = ROOT + "/home/.paseo/agents/activity", chat = "4".repeat(8) + "-0000-4000-8000-000000000000", reads = "3".repeat(8) + "-0000-4000-8000-000000000000", human = "6".repeat(8) + "-0000-4000-8000-000000000000";
    const run = (agent: string, input: string) => { const r = spawnSync(BIN, ["guard"], { input, encoding: "utf8", cwd: ROOT, env: env(agent) }); expect(r.status).toBe(0); return r.stdout; };
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/${id}.json`, JSON.stringify({ id, labels: { role: "doer", project: "alpha", mission: "x" } }));
    writeFileSync(`${dir}/${reads}.json`, JSON.stringify({ id: reads, labels: {}, metadata: { mission: { key: "alpha/x", role: "reviewer" } } }));
    writeFileSync(`${dir}/${human}.json`, JSON.stringify({ id: human, labels: { for: "human" } }));
    writeFileSync(`${dir}/${chat}.json`, JSON.stringify({ id: chat, labels: { role: "lead", project: "alpha", mission: "reporter" } }));
    try {
      for (const who of [A.l0.id, chat, id, reads]) expect(JSON.parse(run(who, tool(ACTIVITY_TOOL))).hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: ACTIVITY_REASON });
      for (const other of [human, ""]) expect(run(other, tool(ACTIVITY_TOOL))).toBe("");
      expect(run(A.l0.id, tool("mcp__paseo__get_agent_status"))).toBe("");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("an agent of a mission starts no agent past Mission (mission/mediator-2 crew-door)", () => {
  const BIN = join(import.meta.dir, "..", "bin", "mission-hook");
  const env = (agent: string): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off", PASEO_AGENT_ID: agent });
  const tool = (labels?: unknown) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: DOOR_TOOL, tool_input: { provider: "claude/x", initialPrompt: "do it", ...(labels === undefined ? {} : { labels }) } });
  const shell = (command: string, more: object = {}) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, ...more });
  test("crew: time can introduce a shell group or a conditional command", () => {
    for (const body of ["(paseo run x)", "{ paseo run x; }", "if paseo run x; then :; fi", "while paseo run x; do break; done"]) {
      for (const prefix of ["time ", "time -p "]) expect({ body, prefix, blocked: startsAgent(prefix + body) }).toEqual({ body, prefix, blocked: true });
      expect(startsAgent("echo 'time " + body + "'")).toBe(false);
    }
  });
  test("paseo run and paseo agent run are a start, with options and words before them", () => {
    for (const c of ["paseo run 'fix it'", "paseo run", "paseo agent run x", "paseo --host h:1 run x", "paseo -qo json agent --home /x run x", "/opt/bin/paseo run x", "cd /w && paseo run x", "ls; paseo run x", "FOO=1 paseo run x", "sudo -u me paseo run x",
      "env -i A=1 paseo run x", "nohup paseo run x &", "timeout 60 paseo run x", "timeout -k 5 1m paseo run x", "id=$(paseo run -q x)", 'echo "made $(paseo run -q x)"', "for i in 1 2; do paseo run $i; done", "if paseo run x; then ls; fi", "{ paseo run x; }", "! paseo run x",
      "ls | xargs -n 1 paseo run", "paseo \\\n  run x", "ls\npaseo run x", "paseo run --title 'for=human' x", "paseo run --label for=humans x", "paseo run --label role=doer --label for=human x", "paseo run --label=project=p --label=for=human x", "paseo 'run' x",
      "paseo run \"$(cat <<'EOF'\nthe brief\nEOF\n)\"", "cat <<EOF > brief\ntext\nEOF\npaseo run x", "# don't\npaseo run x",
      "cat <(paseo run x)", "ls | tee >(paseo run x) >log", "diff <(ls) <(paseo agent run x)", "ls 2> >(paseo run x)", "/usr/bin/env A=1 paseo run x", "/usr/bin/timeout -k 5 60 paseo run x", "sudo /usr/bin/env paseo run x",
      "paseo run -- --help", "paseo run x; paseo ls --help",
      // a here-document whose word stands without quotes is read by the shell: what is in $(...) runs. The word ends it only when it stands alone in its line
      "cat <<EOF\n$(paseo run x)\nEOF", "cat <<EOF\ntext `paseo run x`\nEOF", "cat <<-EOF > f\n\tit's $(paseo run -q x)\n\tEOF", "cat <<'A' <<B\n$(ls)\nA\n$(paseo run x)\nB", "cat <<'EOF'\n  EOF\nEOF\npaseo run x", "cat <<EOF\n1) one\nEOF\npaseo run x",
      "cat <<'END-NOTE'\ntext\nEND-NOTE\npaseo run x", "echo \"a <<X\"\npaseo run x\nX", "echo $((1<<2))\npaseo run x", "((i=1<<2)); paseo run x", "cat <<<EOF; paseo run x\nEOF",
      // after -- stand the words for the agent, not options
      "paseo run -- --label=for=human", "paseo run --title t -- --label for=human",
      "echo $'it\\'s'; paseo run x", 'x="${a:-"b"}"; paseo run x', "x=${a#*(}; paseo run x", "case $1 in a) paseo run x ;; esac", "x=$(case $1 in (a|b) ls ;; *) paseo run -q x;; esac)", "f() { paseo run x; }; f", "if (paseo run x); then ls; fi", "while ! paseo run x; do sleep 1; done",
      "a=($(paseo run -q x))", "env - A=1 paseo run x", "command -p paseo run x", "command -- paseo run x", "exec -a me paseo run x", "nice -n 5 paseo run x", "sudo -u me -- paseo run x", "sudo --user me paseo run x", "sudo -nu me paseo run x", "ls | xargs -I{} paseo run {}", "stdbuf -oL paseo run x", "paseo run x <<A"]) expect({ c, start: startsAgent(c) }).toEqual({ c, start: true });
  });
  test("other words of paseo, and a text that only names the words, are none; a chat for the human may start", () => {
    for (const c of ["paseo ls", "paseo agent ls", "paseo send a1 run", "paseo logs run", "paseo schedule run 1", "paseo runner x", "xpaseo run x", "paseo\nrun x", "paseo; run x", "paseo run --help", "paseo agent run -h", "paseo run x --help", "paseo run --provider codex --help", "paseo --help run", "paseo agent --help run", "paseo agent run --title t x -h", "cat <(ls) paseo run", "cat <in paseo run", "/usr/bin/find paseo run", "echo paseo run x", "man paseo run", "grep -rn 'paseo run' src", 'mission send a/b "do not use paseo run here"',
      "mission note a/b x 'found: paseo run x'", 'git commit -m "guard: refuse paseo run"', "git commit -F - <<'EOF'\nThe guard doesn't let\npaseo run x\npass\nEOF", 'git commit -m "$(cat <<\'EOF\'\npaseo run x\nEOF\n)"', "cat > note.md <<-EOF\n\tpaseo run x\n\tEOF\nls", "ls # paseo run x", "# paseo run x\nls", 'mission send a/b "line one\npaseo run x"',
      "paseo run --label for=human 'a chat'", "paseo run --label=for=human x", "paseo agent run --title t --label 'for=human' --label owner=me x",
      "git commit -m $'Don\\'t use this; paseo run x; update docs'", "cat > f <<'EOF'\n  EOF\npaseo run x\nEOF", "cat > f <<EOF\nEOF \npaseo run x\nEOF", "cat > f <<'END-NOTE'\npaseo run x\nEND-NOTE", "cat > f <<\\EOF\n$(paseo run x)\nEOF", "cat > f <<'EOF'\n$(paseo run x)\nEOF", "cat > f <<EOF\n\\$(paseo run x)\nEOF", "cat <<-'EOF'\n\t  EOF\npaseo run x\n\tEOF",
      'git commit -m "$(cat <<\'EOF\'\n1) don\'t: paseo run x\n2) "b\nEOF\n)"', 'git commit -m "$(cat <<EOF\n:( it\'s\npaseo run x\nEOF\n)"',
      "command -v paseo run", "command -V paseo run", "command -pv paseo run", "sudo -u paseo run x", "ls | xargs -n1 echo paseo run", "timeout 60 echo paseo run", "env A=1 echo paseo run", "a=(paseo run x)", "a=(\n paseo run\n)", "for c in paseo run; do echo $c; done", "case paseo in\n paseo) ls;; esac", "[[ $a =~ (x|paseo run) ]]", 'echo "${a:-paseo run x}"', "echo ${a:-; paseo run x}", "ls # it's\n# paseo run x",
      // no end to a quote or a bracket: nobody knows what it says, so it passes
      "echo 'a; paseo run x", 'echo "a; paseo run x', "echo $(ls; paseo run x", "ls ); paseo run x", "echo `paseo run x"]) expect({ c, start: startsAgent(c) }).toEqual({ c, start: false });
    const t = performance.now();
    startsAgent("paseo run <<A " .repeat(3000)); startsAgent(('echo "$('.repeat(500) + "paseo run ".repeat(50000) + ')"').repeat(2)); startsAgent("sudo " + "-x ".repeat(50000) + "paseo run");
    for (const x of ["(", "((", "$((", "$(", "${", "`", "\\`", "<<A\n", "case x in a) ", "a=(", '"$(', "<(", "'"]) startsAgent("paseo run " + x.repeat(50000));
    expect(performance.now() - t).toBeLessThan(2000);
  });
  test("Paseo's create_agent is a start, but for a chat for the human, which names no mission", () => {
    for (const l of [undefined, {}, { for: "me" }, { for: "human", role: "doer" }, { for: "human", project: "p", mission: "s" }, "for=human", null]) expect({ l, asked: doorAsked(tool(l)) }).toEqual({ l, asked: true });
    for (const l of [{ for: "human" }, { for: "human", purpose: "review" }, '{"for":"human"}']) expect({ l, asked: doorAsked(tool(l)) }).toEqual({ l, asked: false });
    expect(doorAsked(shell("paseo run x"))).toBe(true);
    for (const x of ["", "not json", "null", shell("ls"), JSON.stringify({ tool_name: "mcp__paseo__list_agents", tool_input: {} })]) expect(doorAsked(x)).toBe(false);
  });
  const file = (n: number): string => `${n}`.repeat(8) + "-0000-4000-8000-000000000000";
  const rows: [string, object, boolean][] = [
    [file(1), { labels: { role: "doer", project: "alpha", mission: "x" } }, true],
    [file(2), { labels: { role: "helper" }, metadata: { mission: { key: "alpha/x", role: "doer" } } }, true],
    [file(3), { labels: {}, metadata: { mission: { key: "alpha/x", role: "reviewer" } } }, true],
    [file(4), { labels: { role: "lead", project: "alpha", mission: "reporter" } }, false],
    [file(5), { labels: { role: "retired", project: "alpha", mission: "x" } }, false],
    [file(6), { labels: { for: "human" } }, false],
    [file(7), { labels: { role: "doer", project: "alpha", mission: "x" }, metadata: { mission: { key: "alpha/x", role: "retired" } } }, false],
    [file(8), {}, false],
  ];
  test("the hook bin refuses it for a lead, a doer and a reviewer, also from a helper of their session, with the right tool's name; the project's chat and each other session go on", () => {
    buildWorld();
    const A = agents(fixtures()), cfg = worldConfig(), dir = ROOT + "/home/.paseo/agents/door", FAR = file(9), farFile = join(ROOT, "home", ".local", "state", "mission", "leads", FAR + ".json");
    mkdirSync(dir, { recursive: true });
    for (const [id, r] of rows) writeFileSync(`${dir}/${id}.json`, JSON.stringify({ id, ...r }));
    const run = (agent: string, input: string) => { const r = spawnSync(BIN, ["guard"], { input, encoding: "utf8", cwd: ROOT, env: env(agent) }); expect(r.status).toBe(0); return r.stdout; };
    try {
      for (const [id, , is] of rows) expect({ id, is: crewAgent(cfg, id, ROOT + "/home") }).toEqual({ id, is });
      for (const bad of ["", "../x"]) expect(crewAgent(cfg, bad, ROOT + "/home")).toBe(false);
      for (const input of [tool(), shell("paseo run x"), shell("paseo run x", { agent_id: "sub-1" }), shell("paseo terminal ls; paseo run x")]) for (const id of [A.l0.id, file(1), file(3)])
        expect(JSON.parse(run(id, input)).hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: DOOR_REASON });
      // keys to a terminal and a start in one command: a lead's keys are refused first, and what is no matter for a doer does not hide its start
      const two = shell("paseo terminal send-keys t1 ls; paseo run x");
      expect([A.l0.id, file(1), file(3)].map((id) => JSON.parse(run(id, two)).hookSpecificOutput.permissionDecisionReason)).toEqual([KEYS_REASON, DOOR_REASON, DOOR_REASON]);
      expect(run(file(8), two)).toBe(""); expect(run(file(1), shell("paseo terminal send-keys t1 ls"))).toBe("");
      // a way for each place: the tool, at home and on another host; the human where the session has no such tool. No shell form for an agent
      for (const way of ["the doer tool of the mission server (mission_doer)", "an agent's shell cannot", "no such tool: put an ask leg for the human"]) expect(DOOR_REASON).toContain(way);
      for (const id of [file(4), file(6), file(8), ""]) expect(run(id, tool())).toBe("");
      for (const input of [tool({ for: "human" }), shell("paseo run --label for=human x"), shell("ls")]) expect(run(A.l0.id, input)).toBe("");
      mkdirSync(join(farFile, ".."), { recursive: true });
      writeFileSync(farFile, "{}");
      expect(JSON.parse(run(FAR, tool())).hookSpecificOutput.permissionDecision).toBe("deny");
    } finally { rmSync(farFile, { force: true }); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  test("an agent whose record is in the daemon home beside the config's own is known by it while that daemon runs", () => {
    buildWorld();
    const beside = ROOT + "/home/beside", dir = beside + "/agents/door", lead = file(5), doer = file(6);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/${lead}.json`, JSON.stringify({ id: lead, labels: { role: "lead", project: "alpha", mission: "x" }, metadata: { mission: { key: "alpha/x" } } }));
    writeFileSync(`${dir}/${doer}.json`, JSON.stringify({ id: doer, labels: { role: "doer", project: "alpha", mission: "x" } }));
    const said = (agent: string, input: string) => { const r = spawnSync(BIN, ["guard"], { input, encoding: "utf8", cwd: ROOT, env: { ...env(agent), MISSION_DAEMON_HOME: beside } }); expect(r.status).toBe(0); return r.stdout === "" ? "" : JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason; };
    const keys = JSON.stringify({ tool_name: KEYS_TOOL, tool_input: { terminalId: "t1", keys: "y" } }), chat = JSON.stringify({ tool_name: ACTIVITY_TOOL, tool_input: { agentId: "a1" } });
    try {
      expect([lead, doer].map((a) => said(a, tool()))).toEqual(["", ""]);
      writeFileSync(beside + "/paseo.pid", JSON.stringify({ pid: process.pid, listen: "127.0.0.1:1" }));
      expect([lead, doer].map((a) => [said(a, tool()), said(a, shell("paseo run x")), said(a, chat), said(a, keys)])).toEqual([[DOOR_REASON, DOOR_REASON, ACTIVITY_REASON, KEYS_REASON], [DOOR_REASON, DOOR_REASON, ACTIVITY_REASON, ""]]);
    } finally { rmSync(beside, { recursive: true, force: true }); }
  }, 30_000);
});
