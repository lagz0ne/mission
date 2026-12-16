// A bun test run leaves nothing in the temp dir: the preload in bunfig.toml gives the run one dir and removes it, and
// at start removes the run dirs that older runs (cut by --bail or SIGKILL) left.
import { expect, test } from "bun:test";
import { existsSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
// The temp dirs these tests hand to the fixture sit right in /tmp, not in tmpdir(): inside a run, tmpdir() is that run's
// dir, maybe under a TMPDIR of its own, and a dir below it can pass the preload's 40 bytes, so the fixture's run dir
// would go to /tmp and not into the dir the test looks at.
const SHORT = "/tmp";

/** runs the fixture with TMPDIR at dir; gives the temp dir the fixture saw */
const fixture = (dir: string): string => {
  const env = { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir };
  const r = Bun.spawnSync([process.execPath, "test", "./test/fixtures/tmp-leak/mkdtemp.fixture.ts"], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" });
  const out = r.stdout.toString() + r.stderr.toString();
  expect(r.exitCode, out).toBe(0);
  expect(out).toContain("1 pass");
  const seen = /TMPDIR=(\S+)/.exec(out)?.[1] ?? "";
  expect(seen).not.toBe("");
  return seen;
};

test("a run whose test and child leave temp dirs leaves the temp dir as it found it", () => {
  const t = mkdtempSync(join(SHORT, "leak-"));
  try {
    const seen = fixture(t);
    expect(seen.startsWith(join(t, "mt-"))).toBe(true);
    expect(existsSync(seen)).toBe(false);
    expect(readdirSync(t)).toEqual([]);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test("with a temp dir too long for sockets, the run dir is in /tmp, and it goes too", () => {
  const t = mkdtempSync(join(tmpdir(), "leak-")), long = join(t, "x".repeat(50));
  mkdirSync(long);
  try {
    const seen = fixture(long);
    expect(seen.startsWith("/tmp/mt-")).toBe(true);
    expect(existsSync(seen)).toBe(false);
    expect(readdirSync(long)).toEqual([]);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test("a run removes the run dirs of this user untouched for 6 hours; fresh ones, other names and symlinks stay", () => {
  const t = mkdtempSync(join(SHORT, "leak-")), aged = (Date.now() - 7 * 60 * 60 * 1000) / 1000;
  try {
    for (const n of ["mt-old", "mt-fresh", "other-old", "target"]) mkdirSync(join(t, n));
    mkdirSync(join(t, "mt-old", "inside"));
    symlinkSync(join(t, "target"), join(t, "mt-link"));
    for (const n of ["mt-old", "other-old", "target"]) utimesSync(join(t, n), aged, aged);
    lutimesSync(join(t, "mt-link"), aged, aged);
    fixture(t);
    expect(readdirSync(t).sort()).toEqual(["mt-fresh", "mt-link", "other-old", "target"]);
  } finally { rmSync(t, { recursive: true, force: true }); }
});
