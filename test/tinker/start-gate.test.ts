// The one gate before every start (shared/start-gate.ts): one table over what was wanted, what would run, and what the
// daemon that runs it says.
import { Glob } from "bun";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { startGate, type GatePort, type Start, type Wanted } from "../../shared/start-gate.ts";

const LISTS: Record<string, string[]> = { claude: ["opus", "sonnet"], "claude-b": ["sonnet"], codex: ["astra"], "codex-b": ["opus"], opencode: ["big"] };
const BASES = { "claude-b": "claude", "codex-b": "claude", gpt: "codex" };
/** A daemon: its logins, their models, what each is built on. "no-..." leaves that read out. */
const daemon = (o: { lists?: Record<string, string[]> | null; bases?: Record<string, string> | null; logins?: string[] } = {}): GatePort => {
  const lists = o.lists === undefined ? LISTS : o.lists, bases = o.bases === undefined ? BASES : o.bases;
  return {
    providers: async () => o.logins ?? Object.keys(lists ?? LISTS),
    providerBases: async () => { if (!bases) throw new Error("no config"); return bases; },
    moveModels: async (login) => { const l = lists?.[login]; if (!l) throw new Error("no list"); return l.map((id) => ({ id, names: id === "opus" ? ["latest"] : [] })); },
  };
};
const gate = (wanted: Wanted, provider: string, mode: string, o: { role?: Start["role"]; on?: GatePort } = {}): Promise<string> =>
  startGate({ role: o.role ?? "lead", wanted, run: { provider, mode }, on: o.on ?? daemon(), workspace: "w", dir: "/d" });

interface Row { name: string; wanted: Wanted; run: [string, string]; on?: GatePort; role?: Start["role"]; says: string }
const blind = daemon({ lists: null, bases: null, logins: ["claude", "work", "codex-b"] });
const want = (provider: string, mode?: string, more: Partial<Wanted> = {}): Wanted => ({ provider, ...(mode ? { mode } : {}), ...more });

const ROWS: Row[] = [
  { name: "as asked", wanted: want("claude/opus", "auto"), run: ["claude/opus", "auto"], says: "" },
  { name: "a login the daemon does not list", wanted: want("claude/opus", "auto"), run: ["gone/opus", "auto"], says: "does not list the login gone" },
  { name: "a model the login does not list", wanted: want("claude/opus", "auto"), run: ["claude-b/opus", "auto"], says: "claude-b does not list the model opus" },
  { name: "a model the login does not list, as asked by name", wanted: want("claude/astra", "auto", { named: true }), run: ["claude/astra", "auto"], says: "claude does not list the model astra" },
  { name: "an alias of a listed model", wanted: want("claude/latest", "auto"), run: ["claude/opus", "auto"], says: "" },
  { name: "the same words, and no list reads", wanted: want("work/opus", "plan"), run: ["work/opus", "plan"], on: blind, says: "" },
  { name: "another login, and its models do not read", wanted: want("claude/opus", "plan"), run: ["work/opus", "plan"], on: blind, says: "the models of work do not read there" },
  { name: "another model, and the models do not read", wanted: want("claude/opus", "auto"), run: ["claude/sonnet", "auto"], on: blind, says: "the models of claude do not read there" },
  { name: "another login of a kind that does not read", wanted: want("claude", "auto"), run: ["work", "auto"], on: daemon({ lists: { work: ["x"] } }), says: "what work is built on does not read there" },
  { name: "a wider mode", wanted: want("claude/opus", "plan"), run: ["claude/opus", "auto"], says: "more rights than plan" },
  { name: "a narrower mode", wanted: want("claude/opus", "auto"), run: ["claude/opus", "default"], says: "" },
  { name: "review on Codex for a wanted auto", wanted: want("claude/opus", "auto"), run: ["codex/astra", "auto-review"], says: "" },
  { name: "review on Codex for a wanted plan", wanted: want("claude/opus", "plan"), run: ["codex/astra", "auto-review"], says: "more rights than plan" },
  { name: "review on Codex for a wanted default", wanted: want("claude/opus", "default"), run: ["codex/astra", "auto-review"], says: "more rights than default" },
  { name: "review on Codex for a wanted acceptEdits", wanted: want("claude/opus", "acceptEdits"), run: ["codex/astra", "auto-review"], says: "more rights than acceptEdits" },
  { name: "a raw auto on Codex", wanted: want("claude/opus", "auto"), run: ["codex/astra", "auto"], says: "sandbox of its own config" },
  { name: "Codex with no mode", wanted: want("claude/opus", "auto"), run: ["codex", ""], says: "sandbox of its own config" },
  { name: "a raw auto on Codex that no word on the command asked for", wanted: want("codex/astra", "auto"), run: ["codex/astra", "auto"], says: "sandbox of its own config" },
  { name: "a raw auto on Codex, said on the command", wanted: want("codex/astra", "auto", { named: true, modeNamed: true }), run: ["codex/astra", "auto"], says: "" },
  { name: "Claude with no mode for a wanted auto", wanted: want("claude/opus", "auto"), run: ["claude", ""], says: "" },
  { name: "Claude with no mode for a wanted plan", wanted: want("claude/opus", "plan"), run: ["claude", ""], says: "more rights than plan" },
  { name: "a mode word the table does not have", wanted: want("claude/opus", "auto"), run: ["opencode/big", "build"], says: "more rights than auto" },
  { name: "no mode word anywhere", wanted: want("claude/opus"), run: ["claude/opus", ""], says: "" },
  { name: "a reviewer on another kind, by a common alias", role: "reviewer", wanted: want("claude/latest", "auto"), run: ["codex/astra", "auto-review"], says: "a reviewer does not change kind" },
  { name: "a reviewer on another kind that lists the model", role: "reviewer", wanted: want("claude/opus", "auto"), run: ["codex/opus", "auto-review"], on: daemon({ lists: { claude: ["opus"], codex: ["opus"] } }), says: "a reviewer does not change kind" },
  { name: "a reviewer on another login of its kind", role: "reviewer", wanted: want("claude/sonnet", "auto"), run: ["claude-b/sonnet", "auto"], says: "" },
  { name: "a reviewer word whose name is another kind there", role: "reviewer", wanted: want("codex-b/opus", "auto", { named: true, from: daemon({ bases: { "codex-b": "codex" } }) }), run: ["codex-b/opus", "auto"], says: "a reviewer does not change kind" },
  { name: "the same name on another daemon, of another kind", wanted: want("codex-b/astra", "auto", { from: daemon({ bases: { "codex-b": "codex" } }) }), run: ["codex-b/astra", "auto-review"], says: "codex-b does not list the model astra" },
  { name: "the same name on another daemon, where nothing reads", wanted: want("codex-b/astra", "auto", { from: blind }), run: ["codex-b/astra", "auto"], on: blind, says: "do not read there" },
  { name: "the lead runs on that name there, of another kind than at home, and its models do not read", wanted: want("claude-b/sonnet", "auto", { from: daemon({ bases: { "claude-b": "codex" } }), leads: "claude-b" }), run: ["claude-b/sonnet", "auto"], on: daemon({ lists: null, logins: ["claude-b"] }), says: "do not read there" },
  { name: "the lead runs on that name there, and nothing reads", wanted: want("work/opus", "auto", { from: blind, leads: "work" }), run: ["work/opus", "auto-review"], on: blind, says: "" },
  { name: "that name, and the mode, said by the caller", wanted: want("codex-b/astra", "auto", { from: blind, named: true, modeNamed: true }), run: ["codex-b/astra", "auto"], on: blind, says: "" },
  { name: "that name said by the caller, the mode not", wanted: want("codex-b/astra", "auto", { from: blind, named: true }), run: ["codex-b/astra", "auto"], on: blind, says: "what codex-b is built on does not read there, so it may be Codex" },
  { name: "a raw auto on a login whose kind does not read", wanted: want("work/opus", "auto"), run: ["work/opus", "auto"], on: blind, says: "Next: try again in a minute; if it still does not read, give the mode with the start (MISSION_MODE=<mode>)" },
  { name: "no mode on a login whose kind does not read", wanted: want("work/opus", "auto"), run: ["work/opus", ""], on: blind, says: "may be Codex" },
  { name: "a raw auto on a login that does not read, for the widest mode wanted", wanted: want("work/opus", "full-access"), run: ["work/opus", "auto"], on: blind, says: "" },
  { name: "a reviewer word on another daemon, the same name, and home's kinds do not read", role: "reviewer", wanted: want("codex-b/opus", "auto", { from: blind }), run: ["codex-b/opus", "auto-review"], says: "a reviewer does not change kind" },
  { name: "that reviewer, named by the caller", role: "reviewer", wanted: want("codex-b/opus", "auto", { from: blind, named: true }), run: ["codex-b/opus", "auto"], says: "" },
];

for (const r of ROWS) test("gate: " + r.name, async () => {
  const said = await gate(r.wanted, r.run[0], r.run[1], { ...(r.role ? { role: r.role } : {}), ...(r.on ? { on: r.on } : {}) });
  if (r.says === "") expect(said).toBe("");
  else expect(said).toContain(r.says);
});

test("a daemon whose config never answers does not hold a start", async () => {
  const asked: string[] = [], on: GatePort = { ...daemon(), providerBases: () => { asked.push("bases"); return new Promise(() => {}); } };
  // claude and codex say their kind by name, so the config is not asked at all
  expect(await gate(want("claude/opus", "auto"), "claude/opus", "auto", { on })).toBe("");
  expect(asked).toEqual([]);
  // another login: asked, and after the limit judged as not read
  expect(await gate(want("claude/opus", "auto"), "claude-b/sonnet", "auto", { on })).toContain("what claude-b is built on does not read there");
  expect(asked).toEqual(["bases"]);
}, 20_000);

/** Every place that asks Paseo for an agent asks the gate first: a new one is judged here before it can go in. */
test("no start of an agent goes around the gate", () => {
  const root = join(import.meta.dir, "..", ".."), found: Record<string, [number, number]> = {};
  for (const dir of ["src", "server", "shared", "cmds"]) for (const f of new Glob("**/*.ts").scanSync(join(root, dir))) {
    const text = readFileSync(join(root, dir, f), "utf8"), starts = text.match(/\b(P|at\.port)\.run\(\{/g)?.length ?? 0;
    if (starts > 0) found[dir + "/" + f] = [starts, text.match(/await startGate\(\{/g)?.length ?? 0];
  }
  expect(found).toEqual({ "src/mission/lead-cmds.ts": [2, 2], "src/mission/doer-cmds.ts": [1, 1], "server/first-doer.ts": [1, 1], "server/core/lead-cmds.ts": [1, 1] });
});

test("a refusal says what was wanted, what would have run, why not, and the next step", async () => {
  expect(await gate(want("claude/opus", "plan"), "codex/astra", "auto-review"))
    .toBe("not started: the lead was asked for on claude/opus in mode plan, and would have run on codex/astra in mode auto-review: that mode gives more rights than plan. Next: give the mode with the start (MISSION_MODE=<mode>)");
  expect(await gate(want("claude/opus", "auto"), "claude-b/opus", "auto", { role: "doer" }))
    .toBe("not started: the doer was asked for on claude/opus in mode auto, and would have run on claude-b/opus in mode auto: claude-b does not list the model opus. Next: name a login and model that daemon lists, with --model <login>/<model>");
});
