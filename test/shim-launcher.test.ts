// The launcher of the mission command on a host (server/lead-shim.ts LAUNCHER): it runs mission.cjs beside itself, also
// when it is called through a link from another folder, or a link to a link (mission/migrate-to-smith found it 12-16).
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LAUNCHER } from "../server/lead-shim.ts";

test("the launcher finds mission.cjs beside it, called by its path, a link, or a link to a link", () => {
  const dir = mkdtempSync(join(tmpdir(), "shim-launcher-"));
  try {
    const bin = join(dir, "share", "bin"), other = join(dir, "local", "bin"), third = join(dir, "third");
    for (const d of [bin, other, third]) mkdirSync(d, { recursive: true });
    writeFileSync(join(bin, "mission"), LAUNCHER);
    chmodSync(join(bin, "mission"), 0o755);
    writeFileSync(join(bin, "mission.cjs"), 'console.log("ran " + process.argv.slice(2).join(" "));\n');
    symlinkSync(join(bin, "mission"), join(other, "mission"));
    symlinkSync("../local/bin/mission", join(third, "mission"));
    for (const at of [join(bin, "mission"), join(other, "mission"), join(third, "mission")]) {
      const r = spawnSync("sh", [at, "road", "p/s"], { encoding: "utf8" });
      expect({ at, out: r.stdout.trim(), code: r.status }).toEqual({ at, out: "ran road p/s", code: 0 });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a loop of links ends with a line and 127, not forever", () => {
  const dir = mkdtempSync(join(tmpdir(), "shim-launcher-"));
  try {
    symlinkSync(join(dir, "b"), join(dir, "a"));
    symlinkSync(join(dir, "a"), join(dir, "b"));
    writeFileSync(join(dir, "run.sh"), LAUNCHER.replace('p="$0"', `p="${join(dir, "a")}"`));
    const r = spawnSync("sh", [join(dir, "run.sh")], { encoding: "utf8", timeout: 10_000 });
    expect({ code: r.status, err: r.stderr.includes("a loop of links") }).toEqual({ code: 127, err: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
