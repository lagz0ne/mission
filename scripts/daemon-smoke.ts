// The smoke run of mission daemon: the built bin starts a real Paseo daemon in a home of its own, talks to it over its
// socket, stops it. HOME is a folder of the run, so a write to the home folders (Paseo's skill sync) would show.
// The server: MISSION_DAEMON_SERVER, or the one the paseo command came with. Run: bun run build, then this.
// The home stays in the cache folder: a first start makes Paseo's database (92s on a slow disk), the next is quicker.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const BIN = join(import.meta.dir, "..", "dist", "mission");
const env = process.env;
const base = join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache"), "mission", "daemon-smoke");
const fakeHome = join(base, "home"), dhome = join(base, "dhome"), ledgers = join(base, "ledgers"), cfg = join(base, "config.json");
const fromPaseo = (): string => {
  const p = spawnSync("bash", ["-c", "command -v paseo"], { encoding: "utf8" }).stdout.trim();
  if (p === "") return "";
  // the paseo bin is <cli>/bin/paseo, and its server is <cli>/node_modules/@getpaseo/server
  return dirname(dirname(realpathSync(p)));
};
const server = env.MISSION_DAEMON_SERVER || fromPaseo();
if (!existsSync(BIN)) { console.log(`FAIL: no ${BIN}: bun run build`); process.exit(1); }
if (server === "") { console.log("FAIL: no server: set MISSION_DAEMON_SERVER"); process.exit(1); }
rmSync(fakeHome, { recursive: true, force: true });
// a stop first, in case a killed run left one. A home from before the mark is the smoke's own: marked, stopped, gone.
const old = existsSync(dhome) && !existsSync(join(dhome, ".mission-daemon"));
if (old) writeFileSync(join(dhome, ".mission-daemon"), "");
// start goes through systemd-run --user into the slice missionsmoke.slice (apart from the real daemon's), which needs the
// user manager: XDG_RUNTIME_DIR. Where there is none (no systemd), the smoke starts it with no unit.
const units = env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR, MISSION_DAEMON_UNIT: "missionsmoke" } : { MISSION_DAEMON_UNIT: "" };
const pre = spawnSync(BIN, ["daemon", "stop"], { encoding: "utf8", env: { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_DAEMON_HOME: dhome, MISSION_DAEMON_SERVER: server, ...units } });
console.log(`     first a stop: ${pre.status}: ${(pre.stdout + pre.stderr).trim()}`);
if (old) rmSync(dhome, { recursive: true, force: true });
// the config of this build, each run: start keeps one that is there
rmSync(join(dhome, "config.json"), { force: true });
for (const d of [fakeHome, ledgers]) mkdirSync(d, { recursive: true });
// "daemon": "own": the command line talks to Mission's daemon (its home from MISSION_DAEMON_HOME), not to a paseoHome
writeFileSync(cfg, JSON.stringify({ projects: {}, ledgerDir: ledgers, daemon: "own" }));
const runEnv = { PATH: env.PATH ?? "", HOME: fakeHome, MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: dhome, MISSION_DAEMON_SERVER: server, ...units };
let bad = 0;
const step = (args: string[], code: number, has: string): string => {
  const t = Date.now(), r = spawnSync(BIN, args, { encoding: "utf8", env: runEnv, timeout: 360_000 });
  const ok = r.status === code && (r.stdout + r.stderr).includes(has);
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} mission ${args.join(" ")} -> ${r.status} in ${Date.now() - t}ms: ${(r.stdout + r.stderr).trim().split("\n").slice(0, 3).join(" | ")}`);
  return r.stdout;
};
step(["daemon", "status"], 3, "daemon: not running");
step(["daemon", "start"], 0, "daemon: started");
step(["daemon", "start"], 0, "daemon: already running");
step(["daemon", "status"], 0, "daemon: running");
// in its own scope, in the slice: a stop or restart of the unit this smoke runs in does not end it
if (units.MISSION_DAEMON_UNIT !== "") {
  const pid = Number(JSON.parse(readFileSync(join(dhome, "paseo.pid"), "utf8")).pid);
  let cg = "";
  try { cg = readFileSync(`/proc/${pid}/cgroup`, "utf8").trim(); } catch { /* read below as none */ }
  if (!cg.includes("/missionsmoke.slice/")) { bad++; console.log(`FAIL the daemon (pid ${pid}) is not in missionsmoke.slice: ${cg}`); }
  else console.log(`ok   the daemon (pid ${pid}) runs in ${cg.split("/").slice(-2).join("/")}`);
}
// the command line reaches it as any client does: paseoHome names its home, so it reads the socket from paseo.pid
step(["doctor"], 0, "");
step(["daemon", "stop"], 0, "daemon: stopped");
step(["daemon", "status"], 3, "daemon: not running");
// and with it stopped the same call fails: the doctor above talked to this daemon, not to another one
step(["doctor"], 1, "daemon-smoke/dhome/paseo.pid");
// start wrote the home config of this build: one Paseo's strict schema took, as the daemon came up
const want = JSON.stringify({ version: 1, daemon: { listen: `unix://${join(dhome, "paseo.sock")}`, relay: { enabled: false } }, features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } }, agents: { skills: { selection: { mode: "custom", skills: [] } } } });
const got = JSON.stringify(JSON.parse(readFileSync(join(dhome, "config.json"), "utf8")));
if (got !== want) { bad++; console.log(`FAIL home config: ${got}`); } else console.log("ok   home config: socket, no relay, web UI, voice, dictation, skill sync");
const leftover = readdirSync(fakeHome);
if (leftover.length > 0) { bad++; console.log(`FAIL the run wrote to its home folder: ${leftover.join(", ")}`); }
else console.log("ok   nothing written to the home folder");
console.log(bad === 0 ? "PASS" : `FAIL: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
