// The plugin as Paseo starts it, with a made-up Paseo around it: the hook that gives the tools, and the socket with
// the plugin's own way to run a command for the bin.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { startPlugin } from "../server/plugin.ts";
import { socketPort } from "../server/socket.ts";
import { TOOLS } from "../server/tools.ts";
import { lastText } from "../server/lead-hooks.ts";
import { SKILL_TEXT } from "../bin/setup-lib.ts";
import { stopDelta } from "./golden-delta.ts";
import { agents, buildWorld, fixtures, readGold, ROOT, worldConfig } from "./world.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-plugin-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the plugin", () => {
  const handlers: Record<string, any> = {};
  const sock = join(dir, "p.sock"), hooks: Record<string, (payload: any, ctx: any) => Promise<any>> = {};
  let stop = (): void => {};
  beforeAll(async () => {
    buildWorld();
    // no daemon of this machine is named here: a command that needs Paseo fails, it reaches nothing real
    const env = { HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: sock };
    stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => { delete hooks[name]; }; }) as any, handle: ((c: { name: string }, f: any) => { handlers[c.name] = f; }) as any }, env);
    for (let i = 0; i < 100 && !existsSync(sock); i++) await new Promise((ok) => setTimeout(ok, 20));
  });
  test("Claude native tools stay for adopted agents, skip saved servers on every open", async () => {
    for (const reason of ["create", "resume"]) for (const role of ["lead", "doer", "reviewer"]) {
      const request = { agentId: "x", workspaceId: null, provider: "claude", cwd: join(ROOT, "proj", "alpha"), reason,
        purpose: "interactive", labels: { role }, metadata: {}, tools: [{ name: "other" }], env: {}, mcpServers: {} };
      const open = async (labels: object) => (await hooks["agent.open.before"]({ request: { ...request, labels } }, {})).tools.map((t: any) => t.name);
      expect(await open(request.labels)).toContain("mission_road");
      expect(await open({ role, missionTools: "mcp" })).toEqual(["other"]);
    }
  });
  test("an agent in a folder of a project gets the tools; another agent, and an open for the history, pass unchanged", async () => {
    const request = { agentId: "x", workspaceId: null, provider: "claude", cwd: join(ROOT, "proj", "alpha"), reason: "create", purpose: "interactive", title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {} };
    const got = await hooks["agent.open.before"]({ request }, {});
    expect(got.tools.map((t: any) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(await hooks["agent.open.before"]({ request: { ...request, cwd: tmpdir() } }, {})).toBeUndefined();
    expect(await hooks["agent.open.before"]({ request: { ...request, purpose: "history" } }, {})).toBeUndefined();
  });
  test("the linked lead skill survives a resume and is available on mission_rules without a system prompt", async () => {
    const request = { agentId: "remote", cwd: join(dir, "remote"), reason: "resume", purpose: "interactive",
      labels: { role: "lead", missionLink: "home", project: "ops", mission: "probe" },
      appendSystemPrompt: ["existing instructions"], tools: [] };
    const got = await hooks["agent.open.before"]({ request }, {});
    expect(got.appendSystemPrompt).toHaveLength(2);
    expect(got.appendSystemPrompt[0]).toBe("existing instructions");
    const skill = got.appendSystemPrompt[1];
    expect(skill).toContain(SKILL_TEXT.split("\n\n")[2]);
    expect(skill).toContain("mission_rules");
    expect(skill).toContain("mission_road");
    expect(skill).not.toContain("name: mission");
    expect(got.tools.find((t: any) => t.name === "mission_rules").description).toContain(skill);
    const again = await hooks["agent.open.before"]({ request: { ...request, appendSystemPrompt: got.appendSystemPrompt } }, {});
    expect(again.appendSystemPrompt).toEqual(got.appendSystemPrompt);
    await hooks["agent.archive.after"]({ agent: { id: "remote" } }, {});
  });
  test("a linked lead without home gets an error even in a configured local project", async () => {
    const agent = { id: "linked", cwd: join(ROOT, "proj", "alpha") };
    const request = { agentId: agent.id, cwd: agent.cwd, purpose: "interactive", labels: { role: "lead", missionLink: "home" }, tools: [] };
    const got = await hooks["agent.open.before"]({ request }, {});
    const tool = got.tools.find((t: any) => t.name === "mission_log");
    const result = await tool.execute({ mission: "alpha/test", stream: "-", text: "never local" }, { agent });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("home disconnected");
  });
  test("only a linked workspace gets the command in new terminals, until archive", async () => {
    const abort = new AbortController();
    const agent = { id: "lead-1" };
    const request = { workspaceId: "ws-1", agentId: agent.id, purpose: "interactive", labels: { role: "lead", missionLink: "home" }, tools: [], env: { PATH: "/bin" } };
    const lead = await hooks["agent.open.before"]({ request }, {});
    const path = lead.env.PATH.split(":")[0];
    expect(existsSync(join(path, "mission"))).toBe(true);
    const terminal = (workspaceId: string) => hooks["terminal.create.before"]({ request: { workspaceId, env: { PATH: "/usr/bin", OTHER: "keep" } } }, {});
    expect(await terminal("ws-1")).toBeUndefined();
    await handlers["mission.link"]({ agent: agent.id }, { signal: abort.signal, push: async () => {} });
    expect((await terminal("ws-1")).env).toEqual({ PATH: path + ":/usr/bin", OTHER: "keep" });
    expect(await terminal("other")).toBeUndefined();
    await hooks["agent.archive.after"]({ agent }, {});
    expect(existsSync(path)).toBe(false);
    expect(await terminal("ws-1")).toBeUndefined();
    abort.abort();
  });
  test("the bin's command runs in the plugin with the same output as the core alone; a check does not run there", async () => {
    const cfg = worldConfig(), key = "alpha/" + fixtures().missions.alpha[0], s = await socketPort(sock);
    expect(s.sameCode).toBe(true);
    for (const argv of [["road", key], ["ledger", key], ["rules", key], ["road", "nope/x"]]) {
      const want = await runCli(argv, { cfg, check: runCheckProcess, paseo: async () => { throw new Error("no Paseo here"); } });
      let stdout = "", stderr = "";
      const code = await s.run({ argv, cfg, agentId: "", taskActor: "" }, (t) => { stdout += t; }, (t) => { stderr += t; });
      expect({ argv, stdout, stderr, code }).toEqual({ argv, stdout: want.stdout, stderr: want.stderr, code: want.code });
    }
    await expect(s.run({ argv: ["ledger", key, "--verify"], cfg, agentId: "", taskActor: "" }, () => {}, () => {})).rejects.toThrow("does not run in the plugin");
    await s.close();
  });
  test("a lead gets its rules in its system prompt when its session opens; what was there stays there", async () => {
    const A = agents(fixtures()), cfg = worldConfig();
    const open = (a: { id: string; cwd: string; labels: Record<string, string> }, more: Record<string, unknown> = {}) => hooks["agent.open.before"]({ request: {
      agentId: a.id, workspaceId: null, provider: "claude", cwd: a.cwd, reason: "resume", purpose: "interactive", title: null, background: false, labels: a.labels, metadata: {}, tools: [], env: {}, mcpServers: {}, ...more } }, {});
    const key = `alpha/${A.l0.labels.mission}`, rules = (await runCli(["rules", key], { cfg, check: runCheckProcess, paseo: async () => { throw new Error("no Paseo here"); } })).stdout.trimEnd();
    const got = await open(A.l0, { appendSystemPrompt: ["what another plugin said"] });
    expect(got.appendSystemPrompt).toEqual(["what another plugin said", `You are the lead of the mission ${key}. The ledger is the source of truth for open work and the road, not your memory and not a summary of it: mission road ${key}, mission ledger ${key}.\nYour mission rules:\n${rules}`]);
    expect(rules.length).toBeGreaterThan(500);
    const rep = await open(A.rep), repRules = (await runCli(["rules", "alpha/reporter"], { cfg, check: runCheckProcess, paseo: async () => { throw new Error("no Paseo here"); } })).stdout.trimEnd();
    expect(rep.appendSystemPrompt).toEqual([`You are the reporter of the project alpha. The ledgers are the source of truth for the work of its leads, not your memory and not a summary of it: mission board alpha.\nYour rules:\n${repRules}`]);
    // a chat in the project gets the tools and no rules; so does an agent with the labels of a lead of another project than its folder
    for (const a of [{ ...A.chat, cwd: A.l0.cwd }, { ...A.child, cwd: A.l0.cwd }, { ...A.lb, cwd: A.l0.cwd }]) { const r = await open(a); expect({ id: a.id, has: "appendSystemPrompt" in r, tools: r.tools.length }).toEqual({ id: a.id, has: false, tools: TOOLS.length }); }
  });
  test("a lead's shell names its mission (MISSION_KEY); another agent's shell does not", async () => {
    const A = agents(fixtures());
    const open = (a: { id: string; cwd: string; labels: Record<string, string> }, more: Record<string, unknown> = {}) => hooks["agent.open.before"]({ request: {
      agentId: a.id, workspaceId: null, provider: "claude", cwd: a.cwd, reason: "resume", purpose: "interactive", title: null, background: false, labels: a.labels, metadata: {}, tools: [], env: { KEEP: "1" }, mcpServers: {}, ...more } }, {});
    const key = `alpha/${A.l0.labels.mission}`;
    expect((await open(A.l0)).env).toEqual({ KEEP: "1", MISSION_KEY: key });
    // a chat in the project, and a lead's labels in another project's folder: no mission in the shell
    for (const a of [{ ...A.chat, cwd: A.l0.cwd }, { ...A.lb, cwd: A.l0.cwd }]) expect((await open(a)).env).toEqual({ KEEP: "1" });
    // a lead linked to home has its mission on its labels
    const linked = await hooks["agent.open.before"]({ request: { agentId: "linked-env", workspaceId: "ws-env", cwd: join(dir, "remote"), purpose: "interactive",
      labels: { role: "lead", missionLink: "home", project: "ops", mission: "probe" }, tools: [], env: { PATH: "/bin" } } }, {});
    expect(linked.env.MISSION_KEY).toBe("ops/probe");
    expect(linked.env.PATH.endsWith(":/bin")).toBe(true);
    await hooks["agent.archive.after"]({ agent: { id: "linked-env" } }, {});
  });
  test("the road nudge: a lead whose turn ends with a report that has no road gets the words of the Stop hook as one message", async () => {
    const A = agents(fixtures()), gold: { name: string; stdout: string }[] = readGold(join(import.meta.dir, "golden-hooks.json"));
    const reason = (name: string): string => JSON.parse(stopDelta(gold.find((g) => g.name === name)!.stdout)).reason;
    // Count Paseo agent.refresh (live labels) and agent.timeline.refetch (a projected turn) separately.
    const sent: [string, string][] = [], how: unknown[] = []; let refreshes = 0, reads = 0, failSend = false;
    const paseo = (labels: Record<string, string>, text: string, turnId = "t1", agent: { labels?: Record<string, string> } | null = { labels }) => ({ agents: { ref: (id: string) => ({
      timeline: { refetch: async (o: unknown) => { reads++; how.push(o); return { agent, hasOlder: false, entries: [{ turnId, item: { type: "user_message", text: "go on" } }, { turnId, item: { type: "assistant_message", text } }] }; } },
      refresh: async () => { refreshes++; return { agent: { labels } }; },
      send: async (t: string, o: unknown) => { if (failSend) throw new Error("the agent is gone"); how.push(o); sent.push([id, t]); },
    }) } });
    const end = (a: { id: string; cwd: string; labels: Record<string, string> }, text: string, more: Record<string, unknown> = {}) =>
      hooks["agent.turn.after"]({ agent: { id: a.id, workspaceId: null, parentAgentId: null, provider: "claude", cwd: a.cwd, title: null, background: false, metadata: {} }, turnId: "t1", outcome: { kind: "completed" }, ...more }, { paseo: paseo(a.labels, text) });
    // the plugin has the clock of this machine: a road printed now, in a world whose lines are older
    const roadOf = (a: { labels: Record<string, string> }): string => `alpha/${a.labels.mission} \u{b7} road \u{b7} ${new Date().toISOString().slice(5, 16).replace("T", " ")} UTC\n  \u{25ce}  end\n`;
    await end({ ...A.chat, cwd: A.l0.cwd }, "WAITING: human - a chat");
    await end({ ...A.lb, cwd: A.l0.cwd }, "WAITING: human - a lead of beta in the folder of alpha");
    expect({ refreshes, reads, sent }).toEqual({ refreshes: 2, reads: 0, sent: [] });
    // the third mission of alpha has two legs that wait on the human
    const leadTurn = { agent: { id: A.l2.id, cwd: A.l2.cwd, background: false }, turnId: "t1", outcome: { kind: "completed" } };
    // A page without an agent needs no second refresh. A page with a newly unlabelled agent must stop the nudge.
    await hooks["agent.turn.after"](leadTurn, { paseo: paseo(A.l2.labels, "WAITING: jobs - the build runs", "t1", null) });
    expect({ refreshes, reads }).toEqual({ refreshes: 3, reads: 1 });
    expect(sent).toEqual([[A.l2.id, reason("stop: jobs and no road, while legs wait on the human")]]);
    // the end of the chat is read as a reader sees it, once; the words never cut a running turn off
    expect(how).toEqual([{ direction: "tail", limit: 20, wholeTurns: false, projection: "projected" }, { activeTurnBehavior: "steer" }]);
    // the turn that the nudge started is not judged; the one after it is
    await end(A.l2, "WAITING: jobs - the build runs");
    expect(sent.length).toBe(1);
    await hooks["agent.turn.after"](leadTurn, { paseo: paseo(A.l2.labels, "WAITING: jobs - the build runs", "t1", {}) });
    expect(sent.length).toBe(1);
    await end(A.l2, "All is done.\nWAITING: human - which one?");
    expect(sent[1]).toEqual([A.l2.id, reason("stop: a report with no road").replaceAll("alpha/" + A.l0.labels.mission, "alpha/" + A.l2.labels.mission)]);
    // that turn shows the road: with nothing new after it, the end line alone is enough
    await end(A.l2, roadOf(A.l2) + "WAITING: human - which one?");
    await end(A.l2, "WAITING: human - which one?");
    expect(sent.length).toBe(2);
    // good reports, turns that are no report, and turns that did not end well: no message
    sent.length = 0;
    await end(A.l0, roadOf(A.l0) + "WAITING: human - which one?");
    await end(A.l0, "I go on with the build.");
    await end(A.l0, "WAITING: human - x", { outcome: { kind: "failed", error: { message: "x" } } });
    await end(A.l0, "WAITING: human - x", { outcome: { kind: "canceled", reason: "the human" } });
    await end(A.l0, "WAITING: human - x", { turnId: null });
    expect(sent).toEqual([]);
    // an agent outside the projects of the config file: Paseo is not even asked
    reads = refreshes = 0;
    await end({ ...A.l0, cwd: tmpdir() }, "WAITING: human - x");
    expect({ refreshes, reads, sent }).toEqual({ refreshes: 0, reads: 0, sent: [] });
    // a newer turn started before the read: nothing to judge
    await hooks["agent.turn.after"]({ agent: { id: A.l0.id, cwd: A.l0.cwd, background: false }, turnId: "t0", outcome: { kind: "completed" } }, { paseo: paseo(A.l0.labels, "WAITING: human - x", "t1") });
    expect(sent).toEqual([]);
    // a message that Paseo does not take is no fault of the hook, and the next turn is judged again
    failSend = true;
    appendFileSync(join(worldConfig().ledgerDir, "alpha", A.l0.labels.mission + ".jsonl"), JSON.stringify({ t: "2026-12-08T10:00:00Z", by: "lead", kind: "leg", leg: "newer", state: "next", text: "a new leg" }) + "\n");
    await end(A.l0, "WAITING: human - x");
    failSend = false;
    await end(A.l0, "WAITING: human - x");
    expect(sent.length).toBe(1);
  });
  test("the text a turn ended with is what came after its last tool call", () => {
    const e = (type: string, text: string, turnId = "t") => ({ turnId, item: { type, text } });
    expect(lastText([e("assistant_message", "a road"), e("tool_call", ""), e("assistant_message", "the news"), e("reasoning", "hm"), e("assistant_message", "WAITING: human - x")], "t")).toBe("the news\nWAITING: human - x");
    expect(lastText([e("assistant_message", "old", "s"), e("assistant_message", "new")], "t")).toBe("new");
    expect(lastText([e("user_message", "go"), e("tool_call", "")], "t")).toBe("");
    expect(lastText([e("assistant_message", "x", "s")], "t")).toBeNull();
  });
  test("when the plugin stops, its socket and its hooks are gone", () => {
    stop();
    expect(existsSync(sock)).toBe(false);
    expect(Object.keys(hooks)).toEqual([]);
  });
});
