// bun run tla [model...]: checks each model in tla/ with tla-ts (docs/handoff/tlats.md), then plants each bug of
// tla/breaks.ts in a copy of the shipped code and wants the model's rule to catch it. Exit 1 when any of them is not so.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { type Break, breaks } from "../tla/breaks.ts";

const ROOT = resolve(import.meta.dir, "..");
/** What a model can import: copied for each planted bug. */
const SHIPPED = ["server", "src", "shared", "tla", "app/src", "app/tinker", "package.json", "tsconfig.json"];
/** One worker each: with more, tla-ts 0.0.24 can stop with an error of its own (its issue 2431). So runs go side by side. */
const AT_ONCE = Math.max(2, Math.min(6, availableParallelism() - 2));
const MAX_MS = 10 * 60_000;

/** A checker run: passed with all states seen, one rule broken, or anything else (never a pass). */
export type Verdict = { kind: "passed"; states: number; steps: number } | { kind: "broken"; rule: string } | { kind: "unclear"; why: string };

export function verdictOf(code: number | null, out: string): Verdict {
  const skipped = /^tla-ts (?:calls no|checks \d+ of the) .*$/m.exec(out)?.[0];
  if (skipped !== undefined) return { kind: "unclear", why: skipped };
  const rule = /^Error: Invariant (\S+) is violated/m.exec(out)?.[1];
  if (code === 12 && rule !== undefined) return { kind: "broken", rule };
  const [, steps, states] = /(\d[\d,]*) states generated, (\d[\d,]*) distinct states found, 0 states left on queue/.exec(out) ?? [];
  if (code === 0 && steps !== undefined && states !== undefined && out.includes("Model checking completed. No error has been found.")) {
    return { kind: "passed", states: Number(states.replaceAll(",", "")), steps: Number(steps.replaceAll(",", "")) };
  }
  return { kind: "unclear", why: `exit ${code}: ${/^.*Error.*(?:\n".*)?$/m.exec(out)?.[0] ?? out.trim().slice(-300)}` };
}

/** The models by name, each with its rules: the exports under a "Rule:" comment. */
export function models(root = ROOT): { model: string; rules: { rule: string; says: string }[] }[] {
  return readdirSync(join(root, "tla")).filter((f) => f.endsWith(".tla.ts")).sort().map((f) => ({
    model: f.slice(0, -".tla.ts".length),
    rules: [...readFileSync(join(root, "tla", f), "utf8").matchAll(/\/\*\* Rule: (.*?) \*\/\nexport const (\w+)/gs)].map((m) => ({ rule: m[2] ?? "", says: m[1] ?? "" })),
  }));
}

/** The shipped file with the bug in it. Throws when its text is not there exactly once: the code moved, so move the break. */
export function planted(b: Break, source: string): string {
  const n = source.split(b.old).length - 1;
  if (n !== 1) throw new Error(`${b.file} has the text of the break of ${b.model} ${b.rule} ${n} times, not once`);
  return source.replace(b.old, () => b.next);
}

async function check(root: string, model: string): Promise<{ verdict: Verdict; out: string }> {
  // its own compile cache: one kept from a run with other options gives wrong errors (0.0.24)
  const cache = mkdtempSync(join(tmpdir(), "mission-tla-cache-"));
  // node, not bun: tla-ts is built for it
  const p = Bun.spawn(["node", join(ROOT, "node_modules/tla/dist/cli.js"), `tla/${model}.tla.ts`, "-noTE", "-deadlock", "-workers", "1"], {
    cwd: root, env: { ...process.env, TLA_TS_UNIT_DIR: cache }, stdout: "pipe", stderr: "pipe", timeout: MAX_MS,
  });
  const [a, b, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  rmSync(cache, { recursive: true, force: true });
  return { verdict: verdictOf(code, a + b), out: a + b };
}

async function checkBroken(b: Break): Promise<{ verdict: Verdict; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), "mission-tla-"));
  try {
    for (const p of SHIPPED) cpSync(join(ROOT, p), join(dir, p), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    writeFileSync(join(dir, b.file), planted(b, readFileSync(join(ROOT, b.file), "utf8")));
    return await check(dir, b.model);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(asked: readonly string[]): Promise<number> {
  const all = models(), unknown = asked.filter((a) => !all.some((m) => m.model === a));
  if (unknown.length > 0) {
    console.error(`no model ${unknown.join(", ")}; there are: ${all.map((m) => m.model).join(", ")}`);
    return 2;
  }
  const picked = all.filter((m) => asked.length === 0 || asked.includes(m.model)).map((m) => m.model);
  const jobs = [
    ...picked.map((model) => async (): Promise<boolean> => {
      const { verdict: v, out } = await check(ROOT, model);
      console.log(v.kind === "passed" ? `ok   ${model}: ${v.states} states, ${v.steps} steps` : `FAIL ${model}: ${v.kind === "broken" ? `${v.rule} is broken\n${out}` : v.why}`);
      return v.kind === "passed";
    }),
    ...breaks.filter((b) => picked.includes(b.model)).map((b) => async (): Promise<boolean> => {
      const { verdict: v } = await checkBroken(b), ok = v.kind === "broken" && v.rule === b.rule;
      const got = v.kind === "passed" ? "no rule caught it" : v.kind === "broken" ? `${v.rule} caught it` : v.why;
      console.log(ok ? `ok   ${b.model}: ${b.rule} catches its planted bug` : `FAIL ${b.model}: the bug planted for ${b.rule}: ${got}`);
      return ok;
    }),
  ];
  const results: boolean[] = [];
  const worker = async (): Promise<void> => { for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) results.push(await job()); };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  const bad = results.filter((ok) => !ok).length;
  console.log(`tla: ${results.length} runs, ${bad} failed`);
  return bad === 0 && results.length > 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
