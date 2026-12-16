// The controller started for real, with no unit (a process of its own), on a scratch ledger dir and a config with
// no hosts: it touches no other machine. start, status, a second start, stop. PASS or FAIL.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { controller } from "../server/controller.ts";

const dir = join(process.env.XDG_CACHE_HOME || join(process.env.HOME ?? "/tmp", ".cache"), "mission", "controller-smoke");
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, "ledgers"), { recursive: true });
writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: {} }));
const env = { ...process.env, MISSION_CONFIG: join(dir, "config.json"), MISSION_LEDGER_DIR: join(dir, "ledgers"), MISSION_TELEMETRY: "off" };
const w = { ledgerDir: join(dir, "ledgers"), self: [process.execPath, resolve(import.meta.dir, "../cmds/mission.ts")], unit: "", env };
const lines: string[] = [], o = (s: string) => { lines.push(s); process.stdout.write(s); };
let bad = 0;
const want = (ok: boolean, what: string) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) bad++; };
try {
  want(await controller("status", w, o, o) === 3, "status before: not running");
  want(await controller("start", w, o, o) === 0, "start");
  want(await controller("status", w, o, o) === 0, "status: running");
  want(await controller("start", w, o, o) === 0 && lines.at(-1)!.includes("already running"), "a second start: already running");
  want(await controller("stop", w, o, o) === 0, "stop");
  want(await controller("status", w, o, o) === 3, "status after: not running");
} finally { await controller("stop", w, () => {}, () => {}); }
console.log(bad === 0 ? "PASS" : "FAIL");
process.exit(bad === 0 ? 0 : 1);
