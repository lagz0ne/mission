// One temp dir for each Vitest run of the server tests, gone when the run ends (as the repo root's scripts/test-tmp.preload.ts
// does for `bun test`). Tests make their temp dirs with os.tmpdir() and do not remove them; here TMPDIR (and TMP, TEMP) points
// into one run dir, so all of that lands inside it, and the teardown removes it whole. The workers start after this
// setup, so they get the new TMPDIR; Bun's os.tmpdir() reads it at each call.
// The run dir is named mt-* as the preload's are: a run cut short (SIGKILL) leaves it, and the preload's sweep removes
// run dirs of this user untouched for 6 hours. The run dir stays short: tests bind unix sockets some 40 bytes below it,
// and a socket path must stay under 108 bytes. So a temp dir over 40 bytes is left for /tmp.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const keys = ["TMPDIR", "TMP", "TEMP"] as const;

export default function setup(): () => void {
  const base = Buffer.byteLength(tmpdir()) <= 40 ? tmpdir() : "/tmp";
  const run = mkdtempSync(join(base, "mt-"));
  const before = keys.map((key) => process.env[key]);
  for (const key of keys) process.env[key] = run;

  return () => {
    keys.forEach((key, at) => {
      const was = before[at];
      if (was === undefined) delete process.env[key];
      else process.env[key] = was;
    });
    rmSync(run, { recursive: true, force: true });
  };
}
