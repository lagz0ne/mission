#!/usr/bin/env bun
// bench: how much faster the new bin is than the bash CLI, for status, road, board and doctor.
// Each command runs N times with each (10 if you give no number). Bash and new take turns, and which one goes first
// changes with each pair, so the load of the box hits both alike. The time of a run is taken inside this one process.
// The result is the median of the runs; the slowest run of the new bin is shown beside it.
// Numbers on a shared box are rough. The commands only read.
// Two more numbers explain the result: what an empty script costs to start (no command of a bin can be faster), and
// what a command costs inside the running plugin, where no process starts (so it is for an agent tool).
//   bun scripts/bench.ts <project>/<slug> [--runs N] [--check] [--no-socket] [--json <file>] [--new <bin>] [--old <bin>]
//                        [--old-env K=V]... [--new-env K=V]... [--extra "<command words>"]...
// --new: the new bin to time, such as the compiled dist/mission (bun run build); default bin/mission.
// --old: the bin to time it against, in place of the bash CLI (such as the bin of an earlier build).
// --extra "<command words>" (may repeat): one more command to time, such as --extra "leg show p/s a" (a new command the
// old bin does not have: then only its new column counts).
// --old-env / --new-env K=V (may repeat): a variable for that side only, such as --old-env MISSION_TELEMETRY=off to time
// what telemetry costs with one bin.
// "cold" is the command with no argument: the usage line, so the start of the bin and little else.
// <project>/<slug>: the mission for road. --check: exit 1 when a command is under 5 times faster.
// --no-socket: the new bin makes its own connection to the daemon, as on a machine where the plugin does not run.
// It needs the bash CLI (MISSION_BASH_BIN, default ~/.local/bin) and the config file of the new tools.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../server/core/config.ts";
import { type SocketClient, socketPort } from "../server/socket.ts";

const args = process.argv.slice(2), WITH_VALUE = ["--runs", "--json", "--new", "--old", "--old-env", "--new-env", "--extra"];
const flag = (n: string): boolean => args.includes(n), value = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const mission = args.find((a, i) => !a.startsWith("-") && !WITH_VALUE.includes(args[i - 1] ?? "") && /^[^/]+\/.+/.test(a));
if (!mission) { console.error("give the mission for road: bun scripts/bench.ts <project>/<slug>"); process.exit(2); }
const RUNS = Number(value("--runs") ?? 10), WANT = 5;
if (!Number.isInteger(RUNS) || RUNS < 1) { console.error("--runs takes a whole number, 1 or more"); process.exit(2); }
// after the switch the bash CLI is kept as mission.bash beside the bin
const BIN_DIR = process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin");
const BASH = value("--old") ?? (existsSync(join(BIN_DIR, "mission.bash")) ? join(BIN_DIR, "mission.bash") : join(BIN_DIR, "mission"));
const envOf = (n: string): Record<string, string> => Object.fromEntries(args.flatMap((a, i) => (a === n && args[i + 1]?.includes("=") ? [[args[i + 1].slice(0, args[i + 1].indexOf("=")), args[i + 1].slice(args[i + 1].indexOf("=") + 1)]] : [])));
const OLD_ENV = envOf("--old-env"), NEW_ENV = envOf("--new-env");
const NEW = value("--new") ?? join(import.meta.dir, "..", "bin", "mission");
const cfg = loadConfig(), noSocket = flag("--no-socket"), env = { ...process.env, ...(noSocket ? { MISSION_SOCKET: "off" } : {}) };

// does the new bin really get its answers from a running plugin? A socket file alone does not say so.
let plugin: SocketClient | null = null, how = "makes its own connection to the daemon (--no-socket)";
if (!noSocket) {
  try { plugin = await socketPort(cfg.socket); how = plugin.sameCode ? "asks the running plugin" : "runs each command itself: the plugin runs other code than this checkout"; }
  catch (e) { how = `runs each command itself: no plugin answers (${(e as Error).message})`; }
}

function run(bin: string, argv: string[], extra: Record<string, string> = {}): { ms: number; out: string; err: string; code: number | null } {
  const t = process.hrtime.bigint(), r = spawnSync(bin, argv, { encoding: "utf8", env: { ...env, ...extra }, maxBuffer: 64 * 1024 * 1024 });
  return { ms: Number(process.hrtime.bigint() - t) / 1e6, out: r.stdout, err: r.stderr, code: r.status };
}
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

console.log(`${RUNS} runs each, ${value("--old") ? "old" : "bash"} and new in turn; the new bin ${how}`);
if (value("--old")) console.log("the column bash ms is the old bin: " + BASH + (Object.keys(OLD_ENV).length ? " with " + JSON.stringify(OLD_ENV) : "") + (Object.keys(NEW_ENV).length ? "; new with " + JSON.stringify(NEW_ENV) : ""));
console.log("command   bash ms    new ms   faster   slowest new   equal output");
const rows: { name: string; before: number; after: number; unit: string }[] = [];
const CMDS = [[], ["road", mission], ["ledger", mission], ["who"], ["status"], ["board"], ...args.flatMap((a, i) => (a === "--extra" && args[i + 1] ? [args[i + 1].split(" ").filter((x) => x !== "")] : []))];
let low = 0, differ = 0;
for (const argv of CMDS) {
  const b: number[] = [], n: number[] = []; let same = 0;
  for (let i = 0; i < RUNS; i++) {
    const bashFirst = i % 2 === 0, first = run(bashFirst ? BASH : NEW, argv, bashFirst ? OLD_ENV : NEW_ENV), second = run(bashFirst ? NEW : BASH, argv, bashFirst ? NEW_ENV : OLD_ENV);
    const x = bashFirst ? first : second, y = bashFirst ? second : first;
    b.push(x.ms); n.push(y.ms);
    if (x.out === y.out && x.err === y.err && x.code === y.code) same++;
  }
  const mb = median(b), mn = median(n), times = mb / mn;
  if (times < WANT) low++;
  if (same < RUNS) differ++;
  const name = argv[0] ?? "cold";
  rows.push({ name, before: Math.round(mb), after: Math.round(mn), unit: "ms" });
  console.log(`${name.padEnd(8)} ${mb.toFixed(0).padStart(8)}  ${mn.toFixed(0).padStart(8)}  ${(times.toFixed(1) + "x").padStart(7)}  ${(Math.max(...n).toFixed(0) + " ms").padStart(12)}   ${same} of ${RUNS} pairs`);
}
if (differ > 0) console.log("Pairs that are not equal: leads at work change numbers (context, state) between the two calls of a pair. When no pair of a command is equal, compare its two outputs by hand.");
const empty = median(Array.from({ length: RUNS }, () => run(process.execPath, ["-e", "0"]).ms));
console.log(`the start of an empty script: ${empty.toFixed(0)} ms`);
if (plugin?.sameCode) {
  // not a row of the table: bash has no such way to run, so there is nothing to compare it with
  try {
    const inside: string[] = [];
    for (const argv of CMDS) {
      const t: number[] = [];
      for (let i = 0; i < RUNS; i++) { const a = performance.now(); await plugin.run({ argv, cfg, agentId: "", taskActor: "" }, () => {}, () => {}); t.push(performance.now() - a); }
      const m = median(t);
      inside.push(`${argv[0] ?? "cold"} ${m < 10 ? m.toFixed(1) : m.toFixed(0)} ms`);
    }
    console.log(`inside the running plugin (no process starts, as for an agent tool): ${inside.join(", ")}`);
  } catch (e) { console.log(`no number for a command inside the plugin: ${(e as Error).message}`); }
}
await plugin?.close();
const out = value("--json");
if (out) writeFileSync(out, JSON.stringify(rows, null, 1) + "\n");
console.log(low === 0 ? `each command is at least ${WANT} times faster` : `${low} of ${CMDS.length} commands are under ${WANT} times faster`);
process.exit(flag("--check") && low > 0 ? 1 : 0);
