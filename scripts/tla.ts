// bun run tla --witness: for each op in tla/app/witness/, the call that reaches each exit tinker.graph gives it, and each exit
// and its writes that no test reads yet (tinker.effects). bun run tla [model...]: checks each model in tla/ with tla-ts (docs/handoff/tlats.md), then plants each bug of
// tla/breaks.ts in a copy of the shipped code and wants the model's rule to catch it. Exit 1 when any of them is not so. A
// run of all models also wants docs/tla.md to say what it found; bun run tla --write writes that page.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { type Break, breaks } from "../tla/breaks.ts";

const ROOT = resolve(import.meta.dir, "..");
/** What a model can import: copied for each planted bug. */
const SHIPPED = ["server", "src", "shared", "tla", "app/src", "app/tinker", "package.json", "tsconfig.json"];
/** One worker each: with more, tla-ts 0.0.24 can stop with an error of its own (its issue 2431). So runs go side by side. */
const AT_ONCE = Math.max(2, Math.min(6, availableParallelism() - 2));
const MAX_MS = 10 * 60_000;
const WITNESS = "tla/app/witness";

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
  const files = ["", "app/"].flatMap((d) => readdirSync(join(root, "tla", d)).filter((f) => f.endsWith(".tla.ts")).sort().map((f) => d + f));
  return files.map((f) => ({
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

/** Checks a model in a copy of the shipped code that change has altered. */
async function checkCopy(model: string, change: (dir: string) => void): Promise<{ verdict: Verdict; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), "mission-tla-"));
  try {
    for (const p of SHIPPED) cpSync(join(ROOT, p), join(dir, p), { recursive: true });
    for (const p of ["node_modules", "app/node_modules"]) if (existsSync(join(ROOT, p))) symlinkSync(join(ROOT, p), join(dir, p));
    change(dir);
    return await check(dir, model);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const checkBroken = (b: Break): Promise<{ verdict: Verdict; out: string }> =>
  checkCopy(b.model, (dir) => writeFileSync(join(dir, b.file), planted(b, readFileSync(join(ROOT, b.file), "utf8"))));

/** The exits tinker.graph gives an op, and the lines tinker.effects has for it: an exit and its writes. */
export function known(op: string, graph: string, effects: string): { exits: string[]; seen: string[] } {
  const line = graph.split("\n").find((l) => l.startsWith(`${op} exits{`));
  return {
    exits: /exits\{([^}]*)\}/.exec(line ?? "")?.[1]?.split(",").filter((x) => x !== "") ?? [],
    seen: effects.split("\n").filter((l) => l.startsWith(`${op} `)).map((l) => l.slice(op.length + 1)),
  };
}

/** The calls of a trace, as the model names them. */
const calls = (out: string): string => [...out.matchAll(/^State \d+: <(.*?) line \d+/gm)].map((m) => m[1]).join(", then ") || "?";

async function witness(file: string): Promise<boolean> {
  const source = readFileSync(join(ROOT, WITNESS, file), "utf8"), op = /^\/\/ Op: (\S+)$/m.exec(source)?.[1] ?? "";
  const { exits, seen } = known(op, readFileSync(join(ROOT, "app/tinker.graph"), "utf8"), readFileSync(join(ROOT, "app/tinker.effects"), "utf8"));
  const model = `app/witness/${file.slice(0, -".tla.ts".length)}`;
  const ask = (rule: string) => checkCopy(model, (dir) => writeFileSync(join(dir, WITNESS, file), `${source}\nexport const witness = (): boolean => ${rule};\n`));
  let ok = exits.length > 0;
  if (!ok) console.log(`FAIL ${file}: app/tinker.graph has no op ${op}`);
  await Promise.all(exits.map(async (exit) => {
    const { verdict: v, out } = await ask(`exit !== ${JSON.stringify(exit)}`);
    if (v.kind === "broken") return console.log(`ok   ${op} ${exit}: ${calls(out)}`);
    ok = false;
    console.log(`FAIL ${op} ${exit}: ${v.kind === "passed" ? "no call reaches it in these bounds" : v.why}`);
  }));
  // each pair the model reaches that no test read: found one at a time, until none is left
  for (const all = [...seen]; ;) {
    const { verdict: v, out } = await ask(`exit === "" || ${JSON.stringify(all)}.includes(\`\${exit} writes{\${wrote.join(",")}}\`)`);
    if (v.kind === "passed") return ok;
    const last = out.slice(out.lastIndexOf("\nState ")), exit = /exit = "([^"]*)"/.exec(last)?.[1];
    if (v.kind !== "broken" || exit === undefined) { console.log(`FAIL ${op}: ${v.kind === "unclear" ? v.why : "no exit in the trace"}`); return false; }
    const wrote = [...(/wrote = <<([\s\S]*?)>>/.exec(last)?.[1] ?? "").matchAll(/"([^"]*)"/g)].map((m) => m[1]).join(",");
    const pair = `${exit} writes{${wrote}}`;
    if (all.includes(pair)) { console.log(`FAIL ${op}: ${pair} came twice`); return false; }
    all.push(pair);
    console.log(`gap  ${op} ${pair}: no test reads it (tinker.effects); ${calls(out)} reaches it`);
  }
}

/** docs/tla.md: each model with its rules, bounds, what it leaves out, and what its run searched. */
export function page(found: ReadonlyMap<string, { states: number; steps: number }>, root = ROOT): string {
  const out = ["# What the models check", "", "Written by `bun run tla --write` from tla/; do not edit it by hand. A pass holds inside the bounds only.", ""];
  for (const { model, rules } of models(root)) {
    const head = readFileSync(join(root, "tla", `${model}.tla.ts`), "utf8").split("\nimport ")[0] ?? "", run = found.get(model);
    const [about = "", bounds = "", out_ = ""] = head.replace(/^\/\/ ?/gm, "").replace(/\s*\n\s*/g, " ").split(/ ?(?:Bounds|Leaves out): /).map((x) => x.trim());
    const planted = breaks.filter((b) => b.model === model).length;
    out.push(`## ${model}`, "", about, "", ...rules.map((r) => `- **${r.rule}**: ${r.says.replace(/\s*\n \*\s*/g, " ")}`), "",
      `Bounds: ${bounds}`, "", `Leaves out: ${out_}`, "", `Last run: ${run ? `${run.states} states, ${run.steps} steps, no rule broken` : "none"}; ${planted} planted ${planted === 1 ? "bug" : "bugs"} caught.`, "");
  }
  return out.join("\n");
}

async function main(args: readonly string[]): Promise<number> {
  const asked = args.filter((a) => a !== "--write"), found = new Map<string, { states: number; steps: number }>();
  if (asked.includes("--witness")) {
    const all = await Promise.all(readdirSync(join(ROOT, WITNESS)).filter((f) => f.endsWith(".tla.ts")).sort().map(witness));
    return all.length > 0 && all.every(Boolean) ? 0 : 1;
  }
  const all = models(), unknown = asked.filter((a) => !all.some((m) => m.model === a));
  if (unknown.length > 0) {
    console.error(`no model ${unknown.join(", ")}; there are: ${all.map((m) => m.model).join(", ")}`);
    return 2;
  }
  const picked = all.filter((m) => asked.length === 0 || asked.includes(m.model)).map((m) => m.model);
  const jobs = [
    ...picked.map((model) => async (): Promise<boolean> => {
      const { verdict: v, out } = await check(ROOT, model);
      if (v.kind === "passed") found.set(model, v);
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
  if (bad > 0 || results.length === 0) return 1;
  if (asked.length > 0) return 0;
  const doc = join(ROOT, "docs/tla.md"), text = page(found);
  if (args.includes("--write")) { writeFileSync(doc, text); console.log("wrote docs/tla.md"); return 0; }
  if (existsSync(doc) && readFileSync(doc, "utf8") === text) return 0;
  console.log("FAIL docs/tla.md does not say what this run found: read the change, then bun run tla --write");
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
