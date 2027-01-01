// The agent tools: there is one for each command, and a tool gives the text the command line gives.
// Each step of each golden case that a tool can express runs through its tool, against the output of the bash CLI.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { COMMANDS, runCli } from "../server/core/cli.ts";
import { runTool, TOOLS } from "../server/tools.ts";
import { allCases } from "./all-cases.ts";
import { fakePort, loadState } from "./fake-paseo.ts";
import { withLaunchLabels, withNamedEffort } from "./golden-run.ts";
import { gen2, listed, markSends, noAge, questioned, refusedClaim, unwritten } from "./golden-delta.ts";
import { buildWorld, changes, fixtures, GOLDEN, NOW, ROOT, readGold, settle, snapshot, STATE, worldConfig } from "./world.ts";

// the question rule of leg six (the human's yes 12-08), in the output and in the prompts sent to Paseo
const deepQ = (v: unknown): unknown => (typeof v === "string" ? questioned(v) : Array.isArray(v) ? v.map(deepQ) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepQ(x)])) : v);

/** The fields of a tool for the arguments of a command line. null: the tool has no way to say this. */
function inputOf(argv: string[]): Record<string, unknown> | null {
  const [cmd, ...a] = argv;
  const flags = (from: number, names: Record<string, string>, bool: Record<string, string> = {}): Record<string, unknown> | null => {
    const out: Record<string, unknown> = {};
    for (let i = from; i < a.length; i++) {
      if (a[i] in bool) out[bool[a[i]]] = true;
      else if (a[i] in names && a[i + 1] !== undefined) out[names[a[i]]] = a[++i];
      else return null;
    }
    return out;
  };
  const withFlags = (base: Record<string, unknown>, f: Record<string, unknown> | null) => (f === null ? null : { ...base, ...f });
  switch (cmd) {
    case "list": return a.length === 0 ? {} : null;
    case "status": return a.length === 0 ? {} : a.length === 1 ? { mission: a[0] } : null;
    case "board": return a.length === 0 ? {} : a.length === 1 ? { project: a[0] } : null;
    case "doctor": return withFlags({}, flags(0, {}, { "--fix": "fix" }));
    case "road": case "rules": case "start": case "retire": case "adopt": return a.length === 1 ? { mission: a[0] } : null;
    case "reporter": return a.length === 1 ? { project: a[0] } : null;
    case "ledger": return withFlags({ mission: a[0] }, flags(1, {}, { "--verify": "verify", "--all": "all" }));
    case "open": case "log": case "close": return a.length < 3 ? null : withFlags({ mission: a[0], stream: a[1], text: a[2] }, flags(3, { "--check": "check", "--leg": "leg", "--baseline-ok": "baseline_ok" }));
    case "leg": return a.length < 3 ? null : withFlags({ mission: a[0], leg: a[1], state: a[2], ...(a[3] !== undefined ? { text: a[3] } : {}) }, flags(4, { "--after": "after", "--waits": "waits" }));
    case "news": return a.length < 1 ? null : withFlags({ project: a[0] }, flags(1, { "--since": "since" }, { "--mark": "mark" }));
    case "card": return a.length < 2 ? null : withFlags({ mission: a[0], leg: a[1] }, a.length === 2 ? {} : a.length === 3 && (a[2] === "--new" || a[2] === "--lint") ? { mode: a[2].slice(2) } : null);
    case "send": return a.length < 2 ? null : withFlags({ mission: a[0], text: a[1] }, flags(2, {}, { "--ask": "ask" }));
    case "new": return a.length === 2 ? { mission: a[0], goal: a[1] } : null;
    default: return null;
  }
}

test("a field with a wrong name is an error, and so is a text that is a flag", () => {
  const open = TOOLS.find((t) => t.command === "open")!, send = TOOLS.find((t) => t.command === "send")!;
  expect(open.input.safeParse({ mission: "a/b", stream: "s", text: "t", checks: "true" }).success).toBe(false);
  expect(open.input.safeParse({ mission: "a/b", stream: "s", text: "t", check: "true" }).success).toBe(true);
  expect(send.input.safeParse({ mission: "a/b", text: "--ask" }).success).toBe(false);
});

test("there is a tool for each command, and no other", () => {
  // claim, free and who came to the bash CLI after the plugin was done (2026-12-01); mission bin leaves the plugin as it is.
  // worktree (create's spec T1502, MT7, 2026-12-11) likewise: the human or the lead runs it once, at the move
  // lead (lead release) is the human's alone, at a terminal (launch-guards, 12-24)
  // profile (profile add|remove) is the operator's alone, at a terminal
  const NO_TOOL = ["claim", "free", "who", "worktree", "lead", "profile"];
  // inbox is the app's alone (src/mission/inbox.ts), with its tool so a lead reads it without its shell (roles-build.3)
  // so is the reviewer's verdict (src/mission/verdict.ts)
  const APP_ONLY = ["inbox", "note", "verdict"];
  expect(TOOLS.map((t) => t.command).sort()).toEqual([...Object.keys(COMMANDS).filter((k) => !NO_TOOL.includes(k)), ...APP_ONLY].sort());
  for (const t of TOOLS) { expect(t.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/); expect(t.description.length).toBeGreaterThan(20); }
});

describe("a tool gives the text of the command line", () => {
  let ran = 0, direct = 0;
  for (const c of allCases(fixtures())) {
    test(c.name, async () => {
      const gold = gen2(c.name, unwritten(c.name, refusedClaim(c.name, readGold(join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json")))));
      buildWorld();
      c.prep?.();
      if (c.setup) { const st = loadState(STATE); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
      const before = snapshot(ROOT + "/ledgers");
      for (let i = 0; i < c.steps.length; i++) {
        const st = c.steps[i], g = gold.steps[i], now = st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW;
        const deps = { cfg: worldConfig(st.env), taskActor: st.env?.TASK_ACTOR ?? "", now: () => now, check: runCheckProcess, paseo: async () => fakePort(STATE, now) };
        const spec = TOOLS.find((t) => t.command === st.argv[0]), raw = inputOf(st.argv), parsed = spec && raw ? spec.input.safeParse(raw) : null;
        // a step with a missing or unknown argument is not something a tool can say: it runs as a command line, to keep the world in step
        if (!spec || !parsed?.success || JSON.stringify(spec.argv(parsed.data)) !== JSON.stringify(st.argv.slice(1))) { if (spec) direct++; await runCli(st.argv, { ...deps, cwd: st.cwd ?? ROOT, agentId: st.agent ?? "" }); settle(); continue; }
        const r = await runTool(spec, parsed.data, st.agent ?? "", deps);
        settle(); ran++;
        const what = `step ${i + 1}: ${spec.name} ${JSON.stringify(parsed.data)}`;
        const said = g.stderr.split("\n").filter((l: string) => !l.startsWith("find: ")).join("\n");
        // bash says a missing argument in its own words ("<file>: line 12: 2: give ..."); the tools say it as "mission: give ..."
        const text = noAge(r.text), out = questioned(listed(c.name, st.argv, g.stdout), st.argv);
        if (/\/bash\/mission: line \d+: /.test(g.stderr)) expect({ what, text }).toEqual({ what, text: out + text.slice(out.length) });
        else expect({ what, text }).toEqual({ what, text: out + said });
        expect({ what, isError: r.isError }).toEqual({ what, isError: g.code !== 0 });
      }
      expect(changes(before, snapshot(ROOT + "/ledgers"))).toEqual(deepQ(gold.wrote) as Record<string, string>);
      // send runs on the app (server/send-app.ts): a lead's send carries its mark
      expect(loadState(STATE).calls as unknown).toEqual(withNamedEffort(withLaunchLabels(deepQ(markSends(gold.paseo))), c));
    }, 60_000);
  }
  test("most steps ran through a tool", () => { expect(ran).toBeGreaterThan(250); expect(direct).toBeLessThan(50); });
});
