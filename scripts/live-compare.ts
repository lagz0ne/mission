#!/usr/bin/env bun
// live-compare: runs each read command with the bash CLI and with the new bin, on every live ledger and mission of this
// machine, and shows each line that differs. It changes nothing: only commands that read run.
//   bun scripts/live-compare.ts [--new <bin>] [--json <file>]
// The commands: status, list, board, board <project>, and for each ledger: road, road --all, ledger, ledger --all,
// rules, status <mission>; who (no argument) in each project folder, and who @paseo-<id> for each author of a ledger.
// It needs the bash CLI (MISSION_BASH_BIN, default ~/.local/bin) and the config file of the new tools.
// Leads work while it runs, so a number can move between two calls: a command is "same" when one of three tries is.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../server/core/config.ts";

const args = process.argv.slice(2), value = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
// after the switch the bash CLI is kept as mission.bash beside the bin
const BIN_DIR = process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin");
const BASH = existsSync(join(BIN_DIR, "mission.bash")) ? join(BIN_DIR, "mission.bash") : join(BIN_DIR, "mission");
const NEW = resolve(value("--new") ?? join(import.meta.dir, "..", "bin", "mission"));
const cfg = loadConfig();
const env = { ...process.env, MISSION_SOCKET: "off" };
// Difference 2, which the human accepted (2026-12-02): bash lets a "find: ..." line through for a project with no ledger
// folder, the new bin says nothing there. Those lines do not count.
const run = (bin: string, argv: string[], cwd: string) => {
  const t = performance.now(), r = spawnSync(bin, argv, { encoding: "utf8", cwd, env: { ...env, PWD: cwd } });
  const err = bin === BASH ? (r.stderr ?? "").split("\n").filter((l) => !l.startsWith("find: ")).join("\n") : r.stderr ?? "";
  return { out: r.stdout ?? "", err, code: r.status, ms: Math.round(performance.now() - t) };
};

const home = process.cwd(), steps: { argv: string[]; cwd: string }[] = [];
for (const argv of [["status"], ["list"], ["board"], ...Object.keys(cfg.projects).map((p) => ["board", p])]) steps.push({ argv, cwd: home });
const authors = new Set<string>();
const projects = existsSync(cfg.ledgerDir) ? readdirSync(cfg.ledgerDir).filter((d) => !d.startsWith(".")) : [];
for (const p of projects) {
  let files: string[] = [];
  try { files = readdirSync(join(cfg.ledgerDir, p)).filter((f) => f.endsWith(".jsonl") && !f.startsWith(".")); } catch { continue; }
  for (const f of files) {
    const k = `${p}/${f.slice(0, -6)}`;
    for (const argv of [["road", k], ["road", k, "--all"], ["ledger", k], ["ledger", k, "--all"], ["rules", k], ["status", k]]) steps.push({ argv, cwd: home });
    for (const l of readFileSync(join(cfg.ledgerDir, p, f), "utf8").split("\n")) { const m = /"by":"paseo-([0-9a-f]{7})"/.exec(l); if (m) authors.add(m[1]); }
  }
}
for (const [, dir] of Object.entries(cfg.projects)) if (existsSync(dir)) steps.push({ argv: ["who"], cwd: dir });
for (const a of authors) steps.push({ argv: ["who", "@paseo-" + a], cwd: home });

let differ = 0;
const rows: { cmd: string; same: boolean; bash: number; new: number }[] = [];
for (const { argv, cwd } of steps) {
  let same = false, a = run(BASH, argv, cwd), b = run(NEW, argv, cwd);
  for (let i = 0; i < 3 && !(same = a.out === b.out && a.err === b.err && a.code === b.code); i++) { a = run(BASH, argv, cwd); b = run(NEW, argv, cwd); }
  const name = `mission ${argv.join(" ")}${cwd !== home ? ` (in ${cwd.split("/").pop()})` : ""}`;
  rows.push({ cmd: name, same, bash: a.ms, new: b.ms });
  if (same) continue;
  differ++;
  console.log(`DIFFER ${name}: bash ${a.ms} ms, new ${b.ms} ms`);
  if (a.code !== b.code) console.log(`  exit code: bash ${a.code}, new ${b.code}`);
  for (const [k, x0, y0] of [["out", a.out, b.out], ["err", a.err, b.err]] as const) {
    const x = x0.split("\n"), y = y0.split("\n");
    for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) console.log(`  ${k} bash: ${x[i] ?? "(no line)"}\n  ${k} new:  ${y[i] ?? "(no line)"}`);
  }
}
const out = value("--json");
if (out) writeFileSync(out, JSON.stringify(rows, null, 1) + "\n");
console.log(`${steps.length} commands, ${differ === 0 ? "all the same" : `${differ} differ`}`);
process.exit(differ === 0 ? 0 : 1);
