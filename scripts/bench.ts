#!/usr/bin/env bun
// bench: how much faster the new bin is than the bash CLI, for status, road, board and doctor.
// Each command runs N times with each (10 if you give no number); bash and new take turns, so the load of the box
// hits both alike. The time of a run is taken inside this one process. The result is the median of the runs.
// Numbers on a shared box are rough. The commands only read.
// Two more numbers explain the result: what an empty script costs to start (no command of a bin can be faster), and
// what a command costs inside the running plugin, where no process starts (so it is for an agent tool).
//   bun scripts/bench.ts <project>/<slug> [--runs N] [--check] [--no-socket] [--json <file>]
// <project>/<slug>: the mission for road. --check: exit 1 when a command is under 5 times faster.
// --no-socket: the new bin makes its own connection to the daemon, as on a machine where the plugin does not run.
// It needs the bash CLI (MISSION_BASH_BIN, default ~/.local/bin) and the config file of the new tools.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../server/core/config.ts";
import { socketPort } from "../server/socket.ts";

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
let low = 0, differ = 0;
const CMDS = [["status"], ["road", mission], ["board"], ["doctor"]];
for (const argv of CMDS) {
  const b: number[] = [], n: number[] = []; let same = false;
  for (let i = 0; i < RUNS; i++) {
    const x = run(BASH, argv), y = run(NEW, argv);
    b.push(x.ms); n.push(y.ms);
    // leads work while this runs, so a number in the output can move between two calls: one equal pair is enough
    same ||= x.out === y.out && x.code === y.code;
  }
  const mb = median(b), mn = median(n), times = mb / mn;
  if (times < WANT) low++;
  if (!same) differ++;
  rows.push({ name: argv[0], before: Math.round(mb), after: Math.round(mn), unit: "ms" });
  console.log(`${argv[0].padEnd(8)} ${mb.toFixed(0).padStart(8)}  ${mn.toFixed(0).padStart(8)}  ${(times.toFixed(1) + "x").padStart(7)}   ${same ? "yes" : "NO"}`);
}
if (differ > 0) console.log("NO: no pair of runs gave equal output. Leads at work change numbers between two calls; run it again, or compare the two outputs by hand.");
const empty = median(Array.from({ length: RUNS }, () => run(process.execPath, ["-e", "0"]).ms));
console.log(`the start of an empty script: ${empty.toFixed(0)} ms`);
if (!noSocket) {
  try {
    const s = await socketPort(cfg.socket), inside: string[] = [];
    for (const argv of CMDS) {
      const t: number[] = [];
      for (let i = 0; i < RUNS; i++) { const a = performance.now(); await s.run({ argv, cfg, agentId: "", taskActor: "" }, () => {}, () => {}); t.push(performance.now() - a); }
      const m = median(t);
      inside.push(`${argv[0]} ${m < 10 ? m.toFixed(1) : m.toFixed(0)} ms`);
      rows.push({ name: `${argv[0]}, inside the plugin`, before: rows.find((r) => r.name === argv[0])!.before, after: Math.round(m * 10) / 10, unit: "ms" });
    }
    await s.close();
    console.log(`inside the running plugin (no process starts, as for an agent tool): ${inside.join(", ")}`);
  } catch (e) { console.log(`no number for a command inside the plugin: ${(e as Error).message}`); }
}
const out = value("--json");
if (out) writeFileSync(out, JSON.stringify(rows, null, 1) + "\n");
console.log(low === 0 ? `each command is at least ${WANT} times faster` : `${low} of 4 commands are under ${WANT} times faster`);
process.exit(flag("--check") && low > 0 ? 1 : 0);
