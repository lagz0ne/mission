// One temp dir for each `bun test` run, gone when the run ends (as pytest's tmp_path_factory base or Go's t.TempDir).
// Tests and the daemons and CLIs they spawn make their temp dirs with os.tmpdir(), and most never remove them. Here
// TMPDIR (and TMP, TEMP) points into one run dir, so all of that lands inside it, and at the end the run dir goes, whole.
// Bun's os.tmpdir() reads TMPDIR at each call, and node:child_process gives children process.env as it is now.
// Bun.spawn without an env does not (it gives the env the run started with): pass env: process.env to it.
// A child started with a scrubbed env (only PATH and HOME, say) has no TMPDIR, so it keeps the system temp dir.
// A run cut short by --bail or by SIGKILL never gets to its cleanup: so at start, run dirs of this user in the same
// base untouched for 6 hours are removed too.
// The run dir stays short: tests bind unix sockets some 40 bytes below it, and a socket path must stay under 108
// bytes. So a temp dir over 40 bytes (under a home or a worktree, say) is left for /tmp.
// The golden world of this run (test/world.ts, golden-tmp) is a second dir, /tmp/mgolden-XXXXXX: it must have as many
// signs as the golden files' /tmp/mission-golden, whatever TMPDIR is. It goes with the run dir, and its lock with it.
// Its owner file (<world>.owner) says it is ours: the sweep removes a world only through one, and the owner file last.
import "./build-lock.ts";
import { afterAll } from "bun:test";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drop, OWNED, owned } from "./golden-world.ts";

const STALE_MS = 6 * 60 * 60 * 1000;
const base = Buffer.byteLength(tmpdir()) <= 40 ? tmpdir() : "/tmp";

/** the run dirs left by runs that never cleaned up: mt-* directories (no symlinks) of this user, untouched for 6 hours */
const sweep = (): void => {
  let names: string[] = [];
  try { names = readdirSync(base); } catch { return; }
  const uid = process.getuid?.(), old = Date.now() - STALE_MS;
  for (const n of names) {
    if (!n.startsWith("mt-")) continue;
    try {
      const p = join(base, n), s = lstatSync(p);
      if (s.isDirectory() && s.uid === uid && s.mtimeMs < old) rmSync(p, { recursive: true, force: true });
    } catch { /* gone, or not ours to remove */ }
  }
  // golden worlds of runs that never cleaned up: only through their owner file (this user's, with OWNED in it, untouched
  // for 6 hours), and not while a holder still beats the lock (test/world.ts, every 20 s). A path with no owner file is
  // not ours.
  let owners: string[] = [];
  try { owners = readdirSync("/tmp").filter((n) => /^mgolden-[A-Za-z0-9]{6}\.owner$/.test(n)); } catch { return; }
  for (const n of owners) {
    try {
      const o = join("/tmp", n), s = lstatSync(o);
      if (!s.isFile() || s.uid !== uid || s.mtimeMs >= old || readFileSync(o, "utf8") !== OWNED) continue;
      const w = o.slice(0, -".owner".length);
      let fresh = false;
      try { fresh = statSync(w + ".lock").mtimeMs >= old; } catch { /* no lock: no holder */ }
      if (!fresh) drop(w);
    } catch { /* gone, or not ours to remove */ }
  }
};
sweep();

const run = mkdtempSync(join(base, "mt-"));
for (const k of ["TMPDIR", "TMP", "TEMP"]) process.env[k] = run;
// the golden world: this process's alone (an inherited one is another run's: never this one's to rebuild or remove)
const world = mkdtempSync("/tmp/mgolden-");
owned(world);
process.env.MISSION_TEST_ROOT = world;
process.env.MISSION_TEST_ROOT_PID = String(process.pid);
// a mission command a test spawns with no agent id is the human, as at a terminal (roles-build.2: with no id and no
// terminal it reads only); a test of that unsets it
process.env.MISSION_HUMAN = "1";

const clean = (): void => { drop(world); try { rmSync(run, { recursive: true, force: true }); } catch { /* the sweep of a later run takes it */ } };
// afterAll in a preload runs once, after every file; bun test does not always fire "exit", so that is a fallback only.
afterAll(clean);
process.on("exit", clean);
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(sig, () => { clean(); process.exit(code); });
