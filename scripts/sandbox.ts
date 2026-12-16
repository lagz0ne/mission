#!/usr/bin/env bun
// sandbox: the install test of Mission in a clean container (docs/missions/test-standing-alone.md).
//   bun scripts/sandbox.ts [bare|full ...]   build each target of test/sandbox/Containerfile, run the README steps in it
//                                            (test/sandbox/steps.sh), write test/sandbox/out/<target>.log and .tsv
//   bun scripts/sandbox.ts --check <target>  exit 0 when the last run of <target> is whole (bare) or passed (full);
//                                            a step named *-gap-* shows a message a reader may meet: any exit is fine
// CONTAINER=docker uses docker in place of podman. It needs the network and a few minutes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, ".."), DIR = join(ROOT, "test", "sandbox"), OUT = join(DIR, "out");
const engine = process.env.CONTAINER || "podman";
const args = process.argv.slice(2);

/** The steps of a log: name, exit code ("" when the step never ended). */
export function stepsOf(log: string): { name: string; exit: string }[] {
  const rows: { name: string; exit: string }[] = [];
  for (const line of log.split("\n")) {
    const s = /^== (\S+)$/.exec(line), e = /^-> exit (\d+)$/.exec(line);
    if (s && s[1] !== "end") rows.push({ name: s[1]!, exit: "" });
    else if (e && rows.length) rows[rows.length - 1]!.exit = e[1]!;
  }
  return rows;
}

function check(target: string): number {
  const log = join(OUT, `${target}.log`);
  if (!existsSync(log)) { console.log(`no run of ${target} yet: ${log}`); return 1; }
  // whole: the last marker of the log is the end steps.sh prints last (a step's own output may hold "== end" too)
  const text = readFileSync(log, "utf8"), rows = stepsOf(text), whole = text.split("\n").filter((l) => /^== \S+$/.test(l)).at(-1) === "== end";
  for (const r of rows) console.log(`${r.exit === "0" ? "ok  " : "FAIL"} ${r.name} ${r.exit === "" ? "(no end)" : `exit ${r.exit}`}`);
  console.log(`evidence: test/sandbox/out/${target}.log`);
  if (!whole) { console.log("the run did not reach its end"); return 1; }
  if (target === "full" && rows.some((r) => r.exit !== "0" && !r.name.includes("-gap-"))) return 1;
  return 0;
}

async function run(cmd: string[], logTo?: string): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  if (logTo) writeFileSync(logTo, out + (err ? `\n[stderr]\n${err}` : ""));
  return { code, out: out + err };
}

if (args[0] === "--check") process.exit(check(args[1] ?? "full"));
const targets = args.length ? args : ["bare", "full"];
mkdirSync(OUT, { recursive: true });
let code = 0;
for (const t of targets) {
  if (!["bare", "full"].includes(t)) { console.error(`sandbox: unknown target ${t}`); process.exit(2); }
  const tag = `mission-sandbox:${t}`;
  const ignore = engine === "podman" ? ["--ignorefile", join(DIR, "Containerfile.dockerignore")] : [];
  const b = await run([engine, "build", "-q", "-f", join(DIR, "Containerfile"), ...ignore, "--target", t, "-t", tag, "."], join(OUT, `${t}.build.log`));
  if (b.code !== 0) { console.log(`${t}: build failed (exit ${b.code}), see test/sandbox/out/${t}.build.log\n${b.out.slice(-2000)}`); code = 1; continue; }
  const r = await run([engine, "run", "--rm", tag, "bash", "/home/dev/mission/test/sandbox/steps.sh"], join(OUT, `${t}.log`));
  console.log(`== ${t} (container exit ${r.code})`);
  if (check(t) !== 0 && t === "full") code = 1;
}
process.exit(code);
