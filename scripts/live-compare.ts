#!/usr/bin/env bun
// live-compare: runs the read-only commands that talk to Paseo (status, list, doctor, board) with the bash CLI and
// with the new bin, against the daemon of this machine, and shows each line that differs. It changes nothing.
// It needs the bash CLI (MISSION_BASH_BIN, default ~/.local/bin) and the config file of the new tools.
// Leads work while it runs, so a number can move between two calls: a command is "same" when one of three tries is.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../server/core/config.ts";

const BASH = join(process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin"), "mission");
const NEW = join(import.meta.dir, "..", "bin", "mission");
const run = (bin: string, argv: string[]) => { const t = performance.now(); const r = spawnSync(bin, argv, { encoding: "utf8" }); return { out: r.stdout, code: r.status, ms: Math.round(performance.now() - t) }; };

let differ = 0;
for (const argv of [["status"], ["list"], ["doctor"], ["board"], ...Object.keys(loadConfig().projects).map((p) => ["board", p])]) {
  let same = false, a = run(BASH, argv), b = run(NEW, argv);
  for (let i = 0; i < 3 && !(same = a.out === b.out && a.code === b.code); i++) { a = run(BASH, argv); b = run(NEW, argv); }
  console.log(`${same ? "same  " : "DIFFER"} mission ${argv.join(" ").padEnd(16)} bash ${String(a.ms).padStart(6)} ms, new ${String(b.ms).padStart(5)} ms`);
  if (same) continue;
  differ++;
  if (a.code !== b.code) console.log(`  exit code: bash ${a.code}, new ${b.code}`);
  const x = a.out.split("\n"), y = b.out.split("\n");
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) console.log(`  bash: ${x[i] ?? "(no line)"}\n  new:  ${y[i] ?? "(no line)"}`);
}
console.log(differ === 0 ? "all the same" : `${differ} commands differ`);
process.exit(differ === 0 ? 0 : 1);
