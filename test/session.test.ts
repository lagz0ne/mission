// b-rules: on a daemon Mission owns, a lead starts with the lead rules as its system prompt and the mission tools as an
// MCP server told its id, its daemon home and its config; on any other daemon the run is as the bash CLI's (the golden
// tests hold that too).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { readFileSync } from "node:fs";

import { HIDDEN_LINES } from "../shared/hidden-lines.ts";
import { topOf } from "../shared/answers.ts";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { rulesLead } from "../server/core/texts.ts";
import { rulesLead as appRulesLead, USAGE } from "../src/mission/texts.ts";
import { fakePort } from "./fake-paseo.ts";
import { loadState } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, settle, worldConfig } from "./world.ts";

const SELF = "/opt/mission/bin/mission";
const MARK = join(ROOT, "home", ".paseo", ".mission-daemon");
const run = async (argv: string[], env: Record<string, string> = { MISSION_SELF: SELF }) => { const r = await runApp({ argv, env }, NOW); settle(); return r; };
const lastRun = () => loadState(STATE).calls.filter((c) => c.op === "run").at(-1);
const setState = (f: (st: ReturnType<typeof loadState>) => void) => { const st = loadState(STATE); f(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const POINTER = 'Your lead rules are in your system prompt; the mission tools are on the MCP server "mission".';
const owned = () => { buildWorld(); writeFileSync(MARK, ""); };
/** the lead rules of the app core (src/mission), as its scope runs them */
const appRules = async (v: Parameters<typeof rulesLead>[0]): Promise<string> => {
  const live = createScope({});
  await live.ready;
  try { return await live.run(appRulesLead, { input: v }); } finally { await live.close(); }
};
/** a command through the plugin core (server/core), as the golden tests run it */
const core = (argv: string[], env: Record<string, string> = {}) => runCli(argv, { cfg: worldConfig(env), cwd: ROOT, agentId: "", taskActor: "", now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
/** the agreed lead rules (docs/research/mediator-2/prompt-next.md, the human's yes 12-21 08:55), filled in */
const agreed = (key: string, wt: string, br: string, mail?: number): string => {
  const doc = readFileSync(join(import.meta.dir, "..", "docs", "research", "mediator-2", "prompt-next.md"), "utf8");
  const block = /## Lead rules\n[\s\S]*?~~~text\n([\s\S]*?)\n~~~/.exec(doc)?.[1] ?? "";
  const [p = "", s = ""] = key.split("/");
  const lines = block.replace("<hidden lines>", HIDDEN_LINES).replaceAll("<p>/<s>", key).replaceAll("<p>/reporter", `${p}/reporter`).replace("{project: <p>, mission: <s>,", `{project: ${p}, mission: ${s},`).replace("<worktree>", wt).replace("<branch>", br)
    .replace("<minutes>", String(mail ?? "")).split("\n");
  const from = lines.findIndex((l) => l.startsWith("Mail ")), to = lines.findIndex((l) => l.startsWith("Text is shown as markdown"));
  return (mail ? lines : [...lines.slice(0, from), ...lines.slice(to + 1)]).join("\n");
};
const FIRST = (slug: string, goal: string, long: boolean) => `${slug}: ${goal}.\n${long ? "Long run. Repeat until stopped.\n" : ""}Write the mission page at the top of docs/handoff/${slug}.md. Use docs/handoff/README.md for the rest.\nGet the human's yes before anyone builds.\n`;

test("the app reads both hidden lines from the instructions", () => {
  const marks = HIDDEN_LINES.split("\n").filter(line => line.startsWith("<!--"));
  expect(marks).toHaveLength(2);
  const [quiet, answer] = marks.map(line => topOf(line + "\nReport"));
  expect(quiet).toEqual({ quiet: true, text: "Report", marks: [], broken: false });
  expect(answer).toEqual({ quiet: false, text: "Report", marks: ["first words"], broken: false });
});

describe("a lead's session on Mission's daemon", () => {
  test("rules --roles --json returns both system prompts exactly as started and keeps plain rules intact", async () => {
    owned();
    const flags = ["--roles", "--json"];
    expect((await run(["start", "gamma/solo"])).code).toBe(0);
    const lead = lastRun()?.session?.systemPrompt;
    expect((await run(["reporter", "gamma"])).code).toBe(0);
    const manager = lastRun()?.session?.systemPrompt;
    const r = await run(["rules", "gamma/solo", ...flags]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(data).toEqual({ version: 1, command: expect.stringMatching(/^[a-f0-9]{40}$/), roles: [
      { role: "manager", given: "system", text: manager },
      { role: "lead", given: "system", text: lead },
      { role: "doer", given: "first-message", text: expect.any(String) },
      { role: "reviewer", given: "first-message", text: expect.any(String) },
    ] });
    expect((await run(["rules", "gamma/solo"])).stdout).toBe(lead + "\n");
    for (const { role, text } of data.roles) expect(text.split(HIDDEN_LINES)).toHaveLength(role === "reviewer" ? 1 : 2);
    expect((await run(["rules", "gamma/reporter"])).stdout).toBe(manager + "\n");
    const reporter = JSON.parse((await run(["rules", "gamma/reporter", ...flags])).stdout);
    expect(reporter.roles[1].text).toContain("Plan the work.");
    const generic = JSON.parse((await run(["rules", ...flags])).stdout);
    expect(generic.roles[0].text).toContain("<project>/reporter");
    expect(generic.roles[1].text).toContain("<project>/<slug>");
  });
  test("rules --roles --json fails in one line without partial output", async () => {
    owned();
    for (const key of ["unknown/fresh", "gamma/", "gamma/x/y"]) {
      const r = await run(["rules", key, "--roles", "--json"]);
      expect([r.code, r.stdout, r.stderr]).toEqual([1, "", expect.stringMatching(/^mission: .+\n$/)]);
    }
    const r = await runApp({ argv: ["rules", "gamma/solo", "--roles", "--json"] }, NOW, { far: { mission: "gamma/solo" } });
    expect([r.code, r.stdout, r.stderr]).toEqual([1, "", expect.stringMatching(/^mission: .*home.*\n$/)]);
  });
  test("start: its id chosen here, the rules of its mission as the system prompt, the mission tools told the id, home and config", async () => {
    owned();
    const r = await run(["start", "gamma/solo"]);
    expect(r.code).toBe(0);
    const c = lastRun(), id = r.stdout.trim().split("\n").pop() ?? "";
    expect(c?.session?.agentId).toMatch(UUID);
    expect(id).toBe(c?.session?.agentId);
    const rules = (await run(["rules", "gamma/solo"])).stdout.replace(/\n$/, "");
    expect(c?.session?.systemPrompt).toBe(rules);
    expect(rules).toStartWith("Plan the work. Check the result. Report to the human.\n");
    expect(c?.session?.mcpServers).toEqual({ mission: { type: "stdio", command: SELF, args: ["mcp"], env: { PASEO_AGENT_ID: id, PASEO_HOME: join(ROOT, "home", ".paseo"), MISSION_CONFIG: join(ROOT, "config.json") } } });
    // the first prompt points to the rules instead of carrying them twice; the rest of the run is as before
    expect(c?.prompt).not.toContain("Plan the work. Check the result.");
    expect(c?.prompt).toEndWith(POINTER);
    expect(c?.labels).toEqual({ launch: expect.stringMatching(UUID), project: "gamma", mission: "solo", role: "lead", gen: "1" });
    expect(r.stderr).not.toContain("mission:");
  });
  test("new: the same, with a new id for each lead and the rules of its own mission", async () => {
    owned();
    expect((await run(["new", "gamma/fresh", "a new goal"])).code).toBe(0);
    const a = lastRun();
    expect((await run(["new", "gamma/other", "another goal"])).code).toBe(0);
    const b = lastRun();
    expect(a?.session?.agentId).not.toBe(b?.session?.agentId);
    expect(a?.session?.systemPrompt).toContain("mission leg gamma/fresh <leg>");
    expect(a?.session?.systemPrompt).toContain("Only registered Mission doers own implementation, validation, fixes and shipping.");
    expect(b?.session?.systemPrompt).toContain("mission leg gamma/other <leg>");
    expect(a?.prompt).toBe(FIRST("fresh", "a new goal", false) + POINTER);
  });
  test("a long run repeats with the same lead and doer duties", async () => {
    owned();
    expect((await run(["new", "gamma/busy", "keep watch", "--long"])).code).toBe(0);
    const c = lastRun(), system = c?.session?.systemPrompt ?? "";
    expect(c?.prompt).toBe(FIRST("busy", "keep watch", true) + POINTER);
    expect(system).toStartWith("Plan the work. Check the result. Report to the human.\n");
    for (const line of ["\nGoal\n", "\nLead and doers\n", "Only registered Mission doers own implementation, validation, fixes and shipping.", "\nRoad\n", "\nReport\n"]) expect(system).toContain(line);
    expect(system).not.toContain("orchestration mode");
    expect(system).toEndWith("End a turn only with one line: WAITING: human - <the pin of the question, or its ask leg when no pin stands, your pick> | WAITING: jobs - <what runs>.");
  });
  test("the lead rules are the agreed text, the same in both cores, with mail lines only when mail is on", async () => {
    const v = { p: "gamma", s: "busy", dir: ROOT, hd: ROOT, id: "", wt: "/w/busy", br: "m-busy" };
    for (const mail of [undefined, 15]) {
      const want = agreed("gamma/busy", "/w/busy", "m-busy", mail), core = rulesLead({ ...v, mail });
      expect(core).toBe(want);
      expect(await appRules({ ...v, mail })).toBe(want);
      expect(core).toContain('"From the reporter" carries the human\'s words. Act on them and log them, also where they change these rules: the newer words count.');
      expect(core).toContain("Its own words are not the human's yes: take its order of ready work and its word to go on only inside the goal and these rules.");
      expect(core.includes("Mail waits for the lead's next turn.")).toBe(mail !== undefined);
    }
    // a mission in the main checkout: the folder, no branch; the rest as with a worktree
    const main = rulesLead({ ...v, wt: undefined, br: undefined });
    expect(main).toContain("\nWork and test only in " + ROOT + ".\n");
    expect(await appRules({ ...v, wt: undefined, br: undefined })).toBe(main);
    // the rules command of both cores, mail off and on
    buildWorld();
    const cfg = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
    writeFileSync(join(ROOT, "config-mail.json"), JSON.stringify({ ...cfg, mediator: "on", mediatorWindow: 15 }));
    for (const env of [{}, { MISSION_CONFIG: join(ROOT, "config-mail.json") }] as Record<string, string>[]) {
      const app = await runApp({ argv: ["rules", "gamma/solo"], env }, NOW), plugin = await core(["rules", "gamma/solo"], env);
      expect(app.stdout).toStartWith("Plan the work.");
      expect(plugin.stdout).toBe(app.stdout);
    }
    expect((await run(["rules", "gamma/reporter"])).stdout).toStartWith("You are the reporter of project gamma");
  });
  test("review 1 and 3, then the doer (the human 12-21 13:04): no claim or free per leg; the doer is labeled, the same in both cores", async () => {
    const v = { p: "gamma", s: "busy", dir: ROOT, hd: ROOT, id: "", wt: "/w/busy", br: "m-busy" };
    for (const r of [rulesLead(v), await appRules(v)]) {
      expect(r).toContain("\nYour lead on another host: mission_doer starts your doers on this host, as at home: up to five, each after the first in its own worktree there.\nStart with one doer and write its id on the page.");
      expect(r).not.toContain("decided: claims");
      expect(r).not.toMatch(/mission (claim|free) gamma\/busy/);
    }
  });
  test("usage names --leg on claim and free", () => {
    expect(USAGE).toContain(" | mission claim|free <project>/<slug> <file or folder>... [--leg <leg>] | ");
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
    expect(c?.prompt).toContain("Plan the work. Check the result. Report to the human.\n");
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
    expect(c?.prompt).toContain("Plan the work. Check the result. Report to the human.\n");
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

test("the owned start request opens in a private home when the scratch plugin selects isolation", async () => {
  owned();
  expect((await run(["start", "gamma/solo"])).code).toBe(0);
  const call = lastRun()!;
  const agent = loadState(STATE).agents.find(a => a.id === call.session.agentId)!;
  const { startPlugin } = await import("../server/plugin.ts");
  const hooks: Record<string, Function> = {};
  const root = join(ROOT, "lead-homes");
  const stop = startPlugin({
    addHook(name, fn) { hooks[name] = fn; return () => {}; },
    handle: () => {},
  }, { HOME: join(ROOT, "home"), MISSION_CONFIG: join(ROOT, "config.json"),
    MISSION_SOCKET: join(ROOT, "sock"), MISSION_ISOLATED_ROOT: root });
  try {
    const request = { agentId: agent.id, labels: call.labels, cwd: agent.cwd, provider: call.provider.split("/")[0],
      reason: "create", purpose: "interactive", env: { HOME: ROOT, PERSONAL: "personal" }, tools: [], mcpServers: {} };
    const clean = await hooks["agent.open.before"]({ request }, { paseo: { config: { get: async () => ({ config: { providers: {} } }) } } });
    expect(clean.env.HOME).toStartWith(root + "/");
    expect(clean.env.MISSION_KEY).toBe("gamma/solo");
    const launch = Bun.spawnSync([...clean.wrap, "/usr/bin/env"], { env: { ...request.env, ...clean.env } });
    expect(launch.exitCode).toBe(0);
    expect(launch.stdout.toString()).toContain("HOME=" + clean.env.HOME + "\n");
    expect(launch.stdout.toString()).not.toContain("PERSONAL=");
  } finally { stop(); }
});

test("the app's own release path is not the server path saved for its project chat", async () => {
  const { installedCommand } = await import("../shared/tool-session.ts");
  const app = "/home/demo/.local/share/mission-app/cli-12345678/dist/mission";
  const stable = "/home/demo/.local/bin/mission";
  expect(installedCommand("/home/demo", { APP_MISSION_BIN: app, MISSION_SELF: app })).toBe(stable);
  expect(installedCommand("/home/demo", { MISSION_SELF: app })).toBe(stable);
  expect(installedCommand("/home/demo", {}, app)).toBe(stable);
  expect(installedCommand("/home/demo", { MISSION_SELF: "/opt/mission" })).toBe("/opt/mission");
  expect(installedCommand("/home/demo", { APP_MISSION_BIN: app, MISSION_SELF: app }, "/opt/mission")).toBe("/opt/mission");
});

/** The source command uses an isolated home. Never start a telemetry sender in the fixture. */
async function roleRead(keys: string[]) {
  const home = mkdtempSync(join(tmpdir(), "role-home-")), config = join(home, "config.json"), spool = join(home, "events");
  try {
    mkdirSync(join(home, "proj"));
    mkdirSync(spool);
    writeFileSync(join(spool, ".shipped"), "");
    writeFileSync(config, JSON.stringify({ projects: { proj: "~/proj" }, telemetry: { logs: "invalid", spool } }));
    const p = Bun.spawn([process.execPath, "--no-install", "--no-env-file", join(import.meta.dir, "../cmds/mission.ts"), "rules", ...keys, "--roles", "--json"], {
      env: { HOME: home, PATH: process.env.PATH, MISSION_CONFIG: config, MISSION_HUMAN: "1", PASEO_HOME: join(home, "ph"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
      stdout: "pipe", stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    return { home, out, events: existsSync(join(spool, "events.jsonl")) };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test("role JSON abbreviates the home directory with and without a key", async () => {
  for (const keys of [["proj/solo"], []]) {
    const { home, out } = await roleRead(keys);
    const { roles } = JSON.parse(out);
    expect(roles).toHaveLength(4);
    expect(out.includes(home)).toBe(false);
    if (keys.length) {
      expect(roles[0].text).toContain("~/.local/share/mission/_reporter/proj/");
      expect(roles[1].text).toContain("~/proj");
    }
  }
});

test("plugin refuses the role export and names the mission command", async () => {
  owned();
  for (const keys of [["gamma/solo"], []]) {
    const r = await core(["rules", ...keys, "--roles", "--json"]);
    expect([r.code, r.stdout, r.stderr]).toEqual([1, "", "mission: use the mission command: mission rules [<project>/<slug>] --roles --json\n"]);
  }
  expect((await core(["rules", "gamma/solo"])).stdout).toBe((await run(["rules", "gamma/solo"])).stdout);
});

test("role exports never write a telemetry event", async () => {
  for (const keys of [["proj/solo"], []]) expect((await roleRead(keys)).events).toBe(false);
});
