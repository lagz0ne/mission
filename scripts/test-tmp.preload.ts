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
import { afterAll } from "bun:test";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
};
sweep();

const run = mkdtempSync(join(base, "mt-"));
for (const k of ["TMPDIR", "TMP", "TEMP"]) process.env[k] = run;
// a mission command a test spawns with no agent id is the human, as at a terminal (roles-build.2: with no id and no
// terminal it reads only); a test of that unsets it
process.env.MISSION_HUMAN = "1";

const clean = (): void => { try { rmSync(run, { recursive: true, force: true }); } catch { /* the sweep of a later run takes it */ } };
// afterAll in a preload runs once, after every file; bun test does not always fire "exit", so that is a fallback only.
afterAll(clean);
process.on("exit", clean);
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(sig, () => { clean(); process.exit(code); });
