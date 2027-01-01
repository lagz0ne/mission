// A manager's tools start, new and reporter (server/tools.ts) run on the app, as the bin does: with the rotation's room
// and the daemon's answers, and with what the core knew of leads on other hosts.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCommand } from "../bin/run.ts";
import { loadConfig } from "../server/core/config.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { runTool, TOOLS } from "../server/tools.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { fakePort, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const NOW = Date.now(), at = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
/** the manager's chat, as the plugin names the caller of a tool */
const CALLER = "c0000000-cccc-4ccc-8ccc-cccccccccccc", FAR = "fa000000-ffff-4fff-8fff-ffffffffffff";

function world(config: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tool-start-")), proj = join(dir, "p"), led = join(dir, "led"), ph = join(dir, "paseo"), state = join(dir, "fake.json");
  roots.push(dir);
  for (const d of [join(proj, "docs", "handoff"), join(led, "p"), join(ph, "agents", "local")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "a.md"), "# Handoff: a\n");
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { p: proj }, ledgerDir: led, paseoHome: ph, ...config }));
  writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], calls: [], seq: 0 }));
  const port: PaseoPort = fakePort(state, NOW);
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const w = {
    dir, proj, led, state, port, tokens: tokenStore(leadTokensFile(led)),
    async tool(command: string, input: Record<string, unknown>) {
      const spec = TOOLS.find((t) => t.command === command)!;
      // as server/plugin.ts gives a thrown error to the agent
      return runTool(spec, spec.input.parse(input), CALLER, { cfg, cwd: dir, check: async () => { throw new Error("no check"); }, paseo: async () => w.port })
        .catch((e: Error) => ({ isError: true, text: `mission: ${e.message}\n` }));
    },
    runs: () => loadState(state).calls.filter((c) => c.op === "run"),
    ledger: (slug: string) => { try { return readFileSync(join(led, "p", slug + ".jsonl"), "utf8"); } catch { return ""; } },
  };
  return w;
}
type World = ReturnType<typeof world>;

const lead = (mission: string) => ({ mission, agentId: FAR, serverId: "srv-b", name: "hostb" });
const live = (key: string) => key + " has a lead on host hostb: fa00000. Its lead may be live there, also when that host is offline.\nTalk to it: mission send " + key + " \"...\". Or retire it: mission retire " + key + ". Do not start a second lead.\n";
const parked = (key: string) => key + " has a lead on host hostb that a retire could not archive: fa00000.\nRun mission retire " + key + " when host hostb answers: it archives it there. Do not start a second lead.\n";
const FAR_LEADS = [
  ["on another host", (w: World, key: string) => { w.tokens.mint(lead(key)); }, live],
  ["parked there", (w: World, key: string) => { w.tokens.park(lead(key)); }, parked],
  ["held by a stopped move", (w: World, key: string) => { w.tokens.mint(lead(key)); w.tokens.hold((x) => x.mission === key); }, live],
] as const;

for (const [command, key, input] of [["start", "p/a", { mission: "p/a" }], ["new", "p/n", { mission: "p/n", goal: "a goal" }]] as const)
  for (const [where, put, says] of FAR_LEADS) test("the " + command + " tool refuses a second lead while one is " + where, async () => {
    const w = world();
    put(w, key);
    expect([await w.tool(command, input), w.runs().length]).toEqual([{ text: says(key), isError: true }, 0]);
  });

test("a lead tokens file that does not read stops the start tool: it is never no leads", async () => {
  const w = world();
  writeFileSync(leadTokensFile(w.led), "{");
  const r = await w.tool("start", { mission: "p/a" });
  expect([r.isError, r.text.includes("is not JSON"), w.runs().length]).toEqual([true, true, 0]);
});

test("a lead that a retire left behind is not counted by the start and new tools", async () => {
  for (const [command, slug, input] of [["start", "a", { mission: "p/a" }], ["new", "n", { mission: "p/n", goal: "a goal" }]] as const) {
    const w = world(), id = "1ead0000-1111-4111-8111-111111111111";
    writeFileSync(w.state, JSON.stringify({ schedules: [], calls: [], seq: 0,
      workspaces: [{ id: "wks_old", name: "old", dir: w.proj, createdAt: at(-1), metadata: {}, background: false, archivedAt: null }],
      agents: [{ id, title: "old", status: "idle", labels: { project: "p", mission: slug, role: "lead", gen: "1" }, metadata: {}, workspaceId: "wks_old", cwd: w.proj, createdAt: at(-1), background: false, archivedAt: null }] }));
    const old = { mission: "p/" + slug, agentId: id, serverId: "srv-b" };
    w.tokens.park(old);
    w.tokens.leaveBehind(old.mission, id, old.serverId);
    const r = await w.tool(command, input);
    expect([r.isError, w.runs().length]).toEqual([false, 1]);
  }
});

const rotation = { accounts: ["claude", "claude-b"], switchAt: 95 };
const used = (id: string, usedPct: number) => ({ id, status: "available", error: "", windows: [{ id: "five_hour", usedPct, resetsAt: at(2) }] });

test("with the usual login full, the start, new and reporter tools start on the account with room", async () => {
  for (const [command, input] of [["start", { mission: "p/a" }], ["new", { mission: "p/n", goal: "a goal" }], ["reporter", { project: "p" }]] as const) {
    const w = world({ rotation, lead: "claude/claude-opus-5-6" });
    w.port = { ...w.port, providerBases: async () => ({ "claude-b": "claude" }), usage: async () => [used("claude", 99), used("claude-b", 10)],
      moveModels: async () => [{ id: "claude-opus-5-6", names: [], efforts: [] }] };
    const r = await w.tool(command, input);
    expect([r.isError, w.runs().map((c) => c.provider)]).toEqual([false, ["claude-b/claude-opus-5-6"]]);
  }
});

test("a daemon that gives no answer refuses the start, new and reporter tools, and nothing is started", async () => {
  const no = async (): Promise<never> => { throw Object.assign(new Error("No response"), { code: "DAEMON_REQUEST_TIMEOUT" }); };
  for (const [command, input] of [["start", { mission: "p/a" }], ["new", { mission: "p/n", goal: "a goal" }], ["reporter", { project: "p" }]] as const) {
    const w = world({ rotation });
    w.port = { ...w.port, providerBases: no, usage: no, providers: no };
    const r = await w.tool(command, input);
    expect([r.isError, r.text.includes("mission: not started: the daemon's config does not read: try again in a minute\n"), w.runs().length]).toEqual([true, true, 0]);
  }
});

test("the start tool starts no lead at home against the ledger's host: it says what to run", async () => {
  const w = world(), note = JSON.stringify({ t: at(-1), kind: "step", stream: "-", by: "human", text: "host: hostb" }) + "\n";
  writeFileSync(join(w.led, "p", "a.jsonl"), note);
  expect([await w.tool("start", { mission: "p/a" }), w.runs().length, w.ledger("a")]).toEqual([{ isError: true,
    text: "mission: not started: p/a is for host hostb, and no lead there starts from here. Next: in a terminal on this machine, with the installed mission command: mission start p/a. If the human wants it on this machine instead: mission start p/a --host here\n" }, 0, note]);
});

test("the start tool with no handoff says so and leaves no lock file", async () => {
  const w = world();
  expect(await w.tool("start", { mission: "p/none" })).toEqual({ isError: true, text: "mission: no " + w.proj + "/docs/handoff/none.md\n" });
  expect(readdirSync(join(w.led, "p"))).toEqual([]);
});

test("the plugin's command line (bin/run.ts) runs start and new on the app, as the bin does", async () => {
  const w = world(), env = { HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), MISSION_HUMAN: "1" };
  for (const [argv, says] of [[["start", "p/a", "more"], "start takes <project/slug> [--host <name>|here] [--anyway]"], [["new", "p/n", "a goal", "--host"], "give the host after --host"]] as const) {
    let out = "";
    const code = await runCommand([...argv], env, (t) => { out += t; }, (t) => { out += t; });
    expect([code, out]).toEqual([1, "mission: " + says + "\n"]);
  }
});
