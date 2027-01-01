// Runs one golden case: each step through "exec", against what the bash CLI printed, wrote and asked of Paseo.
import { expect } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { USAGE, AGENT_USAGE } from "../server/core/texts.ts";
import type { Case, Step } from "./cases.ts";
import { loadState } from "./fake-paseo.ts";
import { listed, managerSends, noAge, questioned, refusedClaim, unwritten } from "./golden-delta.ts";
import { buildWorld, changes, GOLDEN, NOW, ROOT, readGold, settle, snapshot, STATE, toGold } from "./world.ts";

export interface Ran { stdout: string; stderr: string; code: number }
/** A golden file: each step as the bash CLI ran it, the ledger lines it wrote, the calls it made to Paseo. */
// biome-ignore lint/suspicious/noExplicitAny: recorded JSON
export interface Gold { steps: { argv: string[]; stdout: string; stderr: string; code: number }[]; wrote: Record<string, string>; paseo: any[] }

/** delta: the changes of output from the bash CLI that the human said yes to (golden-delta.ts); dir: the golden files. */
export async function checkCase(c: Case, exec: (st: Step, now: number) => Promise<Ran>, o: { dir?: string; delta?: (s: string, argv?: readonly string[]) => string; fix?: (name: string, gold: Gold) => Gold; record?: string } = {}): Promise<void> {
  const delta = o.delta ?? ((s: string) => s), dir = o.dir ?? GOLDEN;
  const file = join(dir, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json");
  expect(existsSync(file), `no golden file for "${c.name}": run bun scripts/golden-record.ts`).toBe(true);
  const read: Gold = unwritten(c.name, refusedClaim(c.name, readGold(file))), gold = o.fix ? o.fix(c.name, read) : read;
  buildWorld();
  c.prep?.();
  if (c.setup) { const st = loadState(STATE); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
  const before = snapshot(ROOT + "/ledgers");
  // record: what this code does, as a golden file of its own (a case the human said yes to changing as a whole)
  if (o.record) {
    const steps: Gold["steps"] = [];
    for (const st of c.steps) { const r = await exec(st, st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW); settle(); steps.push({ argv: [...st.argv], stdout: r.stdout, stderr: r.stderr, code: r.code }); }
    writeFileSync(o.record, toGold(JSON.stringify({ name: c.name, steps, wrote: changes(before, snapshot(ROOT + "/ledgers")), paseo: loadState(STATE).calls }, null, 1)) + "\n");
    return;
  }
  for (let i = 0; i < c.steps.length; i++) {
    const st = c.steps[i], g = gold.steps[i], now = st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW;
    const r = await exec(st, now);
    settle();
    const what = `step ${i + 1}: mission ${st.argv.join(" ")}`;
    const want = delta(listed(c.name, st.argv, g.stdout), st.argv);
    expect({ what, stdout: want.includes(" · asked ") ? r.stdout : noAge(r.stdout) }).toEqual({ what, stdout: want });
    // bash says a missing argument in its own words ("<file>: line 12: 2: give ..."); the new tools say it as "mission: give ..."
    // and "find" says that a project has no ledger folder yet; the new tools say nothing there
    // The original bash usage lists file commands. Only human CLI errors keep that list.
    const err = delta(g.stderr);
    const said = (st.agent ? err.replace(USAGE, AGENT_USAGE) : err).split("\n").filter((l: string) => !l.startsWith("find: ")).join("\n");
    if (!/\/bash\/mission: line \d+: /.test(g.stderr)) expect({ what, stderr: r.stderr }).toEqual({ what, stderr: said });
    expect({ what, code: r.code }).toEqual({ what, code: g.code });
  }
  // a card file the tool wrote has the frame of now (Context and See, the human's word 12-09)
  expect(changes(before, snapshot(ROOT + "/ledgers"))).toEqual(Object.fromEntries(Object.entries(gold.wrote).map(([k, v]) => [k, questioned(v)])));
  // the prompts and rules sent to Paseo change as the output does
  const deep = (v: unknown): unknown => {
    if (typeof v === "string") return delta(v);
    if (Array.isArray(v)) return v.map((x: unknown) => deep(x));
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]): [string, unknown] => [k, deep(x)]));
  };
  expect(loadState(STATE).calls as unknown).toEqual(withNamedEffort(withLaunchLabels(deep(o.fix ? gold.paseo : managerSends(gold.paseo))), c));
}

// A project chat whose effort the environment names says so to Paseo's port (shared/role-defaults.ts effortHolds): the
// bash CLI had no such word.
export function withNamedEffort(calls: unknown, c: Case): unknown {
  if (!Array.isArray(calls)) throw Error("expected a list of Paseo calls");
  const named = c.steps.map(st => st.env?.MISSION_REPORTER_THINKING).filter(Boolean);
  return calls.map(call => call.op === "run" && call.labels?.mission === "reporter" && named.includes(call.thinking) ? { ...call, namedEffort: true } : call);
}

// Home lead creation adds one per-attempt correlation label to the legacy request, and the same as the creation's key.
export function withLaunchLabels(calls: unknown): unknown {
  if (!Array.isArray(calls)) throw Error("expected a list of Paseo calls");
  return calls.map(call => {
    if (call.op !== "run" || call.labels?.role !== "lead" || call.labels.mission === "reporter") return call;
    return { ...call, labels: { ...call.labels, launch: expect.stringMatching(/^[0-9a-f-]{36}$/) }, once: expect.stringMatching(/^[0-9a-f-]{36}$/) };
  });
}
