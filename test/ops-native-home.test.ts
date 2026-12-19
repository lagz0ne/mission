import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectedHome, launchHome, launchPid } from "../scripts/ops-native-home.ts";

// Exercise the real shell prefix without starting a provider.
function fixture(provider: "claude" | "codex") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "native home [check]-")));
  const base = join(dir, "scratch");
  const run = (home: string, config = join(home, "." + provider)) => {
    const env = { HOME: home, [provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: config };
    return spawnSync("/bin/sh", ["-c", launchHome(provider) + 'printf "/%s/%s/v1/%s" "$$" "$stamp" "$1"', "probe", base,
      provider === "claude" ? "messages" : "responses"], { encoding: "utf8", env });
  };
  return { base, dir, run, cleanup: () => rmSync(dir, { force: true, recursive: true }) };
}

for (const provider of ["claude", "codex"] as const) {
  const endpoint = provider === "claude" ? "messages" : "responses";
  const name = provider === "claude" ? "cedar" : "codex";
  test(provider + " requires the actual home for this agent, provider, host and stage", () => {
    const f = fixture(provider);
    try {
      const home = expectedHome(f.base, "b", "lead", name, false);
      mkdirSync(join(home, "." + provider), { recursive: true });
      const { status, stdout, pid } = f.run(home);
      expect(status).toBe(0);
      expect(stdout).not.toContain(f.base);
      expect(launchPid(stdout, endpoint, home)).toBe(pid);
      for (const wrong of [
        expectedHome(f.base, "home", "lead", name, false),
        expectedHome(f.base, "b", "other", name, false),
        expectedHome(f.base, "b", "lead", "other", false),
        expectedHome(f.base, "b", "lead", name, true),
      ]) {
        // Even if the original state still exists, a launch elsewhere must fail.
        mkdirSync(join(wrong, "." + provider), { recursive: true });
        const other = f.run(wrong);
        expect(other.status).toBe(0);
        const reports: string[] = [];
        expect(launchPid(other.stdout, endpoint, home, message => reports.push(message))).toBeNaN();
        expect(reports).toEqual(["Refused " + endpoint + " request from the wrong launch home"]);
      }
      expect(launchPid(stdout, endpoint === "responses" ? "messages" : "responses", home)).toBeNaN();
      expect(launchPid(stdout.replace(/^\/\d+/, "/1"), endpoint, home)).toBeNaN();
      expect(launchPid("/123/v1/" + endpoint, endpoint, home)).toBeNaN();
    } finally { f.cleanup(); }
  });

  test(provider + " refuses an external home, a different config or redirected directories before exec", () => {
    const f = fixture(provider);
    try {
      const outside = join(f.dir, "scratch-other");
      const home = join(f.base, "lead");
      const foreign = join(outside, "." + provider);
      mkdirSync(foreign, { recursive: true });
      mkdirSync(home, { recursive: true });
      expect(f.run(outside).status).toBe(1);
      expect(f.run(f.base + "/../scratch-other").status).toBe(1);
      expect(f.run(home, foreign).status).toBe(1);
      symlinkSync(outside, join(f.base, "linked"));
      expect(f.run(join(f.base, "linked")).status).toBe(1);
      symlinkSync(foreign, join(home, "." + provider));
      expect(f.run(home).status).toBe(1);
    } finally { f.cleanup(); }
  });
}
