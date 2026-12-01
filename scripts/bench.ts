#!/usr/bin/env bun
// bench: how much faster the new bin is than the bash CLI, for status, road, board and doctor.
// Each command runs N times with each (10 if you give no number); bash and new take turns, so the load of the box
// hits both alike. The time of a run is taken inside this one process. The result is the median of the runs.
// Numbers on a shared box are rough. The commands only read.
//   bun scripts/bench.ts <project>/<slug> [--runs N] [--check] [--no-socket] [--json <file>]
// <project>/<slug>: the mission for road. --check: exit 1 when a command is under 5 times faster.
// --no-socket: the new bin makes its own connection to the daemon, as on a machine where the plugin does not run.
// It needs the bash CLI (MISSION_BASH_BIN, default ~/.local/bin) and the config file of the new tools.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../server/core/config.ts";

const args = process.argv.slice(2), flag = (n: string): boolean => args.includes(n), value = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const mission = args.find((a) => /^[^-][^/]*\/.+/.test(a));
if (!mission) { console.error("give the mission for road: bun scripts/bench.ts <project>/<slug>"); process.exit(2); }
const RUNS = Number(value("--runs") ?? 10), WANT = 5;
const BASH = join(process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin"), "mission");
const NEW = join(import.meta.dir, "..", "bin", "mission");
const cfg = loadConfig(), noSocket = flag("--no-socket"), env = { ...process.env, ...(noSocket ? { MISSION_SOCKET: "off" } : {}) };

function run(bin: string, argv: string[]): { ms: number; out: string; code: number | null } {
  const t = process.hrtime.bigint(), r = spawnSync(bin, argv, { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024 });
  return { ms: Number(process.hrtime.bigint() - t) / 1e6, out: r.stdout, code: r.status };
}
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

console.log(`${RUNS} runs each, bash and new in turn; the new bin ${noSocket || !existsSync(cfg.socket) ? "makes its own connection to the daemon" : "asks the running plugin"}`);
console.log("command   bash ms    new ms   faster   same output");
const rows: { name: string; before: number; after: number; unit: string }[] = [];
let low = 0;
for (const argv of [["status"], ["road", mission], ["board"], ["doctor"]]) {
  const b: number[] = [], n: number[] = []; let same = false;
  for (let i = 0; i < RUNS; i++) {
    const x = run(BASH, argv), y = run(NEW, argv);
    b.push(x.ms); n.push(y.ms);
    // leads work while this runs, so a number in the output can move between two calls: one equal pair is enough
    same ||= x.out === y.out && x.code === y.code;
  }
  const mb = median(b), mn = median(n), times = mb / mn;
  if (times < WANT) low++;
  rows.push({ name: argv[0], before: Math.round(mb), after: Math.round(mn), unit: "ms" });
  console.log(`${argv[0].padEnd(8)} ${mb.toFixed(0).padStart(8)}  ${mn.toFixed(0).padStart(8)}  ${(times.toFixed(1) + "x").padStart(7)}   ${same ? "yes" : "NO"}`);
}
const out = value("--json");
if (out) writeFileSync(out, JSON.stringify(rows, null, 1) + "\n");
console.log(low === 0 ? `each command is at least ${WANT} times faster` : `${low} of 4 commands are under ${WANT} times faster`);
process.exit(flag("--check") && low > 0 ? 1 : 0);
