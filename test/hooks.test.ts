// The lead hooks say what the bash hooks said: the cases of hook-cases.ts against test/golden-hooks.json, which
// scripts/golden-record-hooks.ts recorded from lead-budget.mjs, lead-ledger.sh and mission-guard.sh.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { guardHook, KEYS_REASON, KEYS_TOOL, keysAsked, makesLead, sendsKeys } from "../server/core/guard.ts";
import { agentRecords } from "../server/core/ctx.ts";
import { isLeadAgent, leadOf, roadNudge, sessionStartHook, stopHook } from "../server/core/hooks.ts";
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
