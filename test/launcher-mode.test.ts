// A launcher with the right text but the wrong mode (an older setup wrote it under umask 077: 0700): setup sets its mode,
// with no new write, and says so in one line; the up-to-date line stays for a launcher that needs nothing (bugee
// b-launcher-mode).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { launcherText, setup } from "../bin/setup-lib.ts";

const REPO = resolve(import.meta.dir, "..");
const NOW = new Date("2026-12-01T04:00:00Z");
const root = mkdtempSync(join(tmpdir(), "launcher-mode-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a 0700 launcher with the right text gets 0755, its text untouched; a second run has nothing to do", () => {
  const bin = join(root, "bin"), settings = join(root, "settings.json");
  mkdirSync(bin);
  for (const name of ["mission", "mission-hook"] as const) {
    writeFileSync(join(bin, name), launcherText(name, REPO));
    chmodSync(join(bin, name), 0o700);
  }
  const before = statSync(join(bin, "mission")).ino;

  const r = setup({ checkout: REPO, binDir: bin, settings, hooks: false, now: NOW });

  expect(r.code).toBe(0);
  expect(r.lines).toEqual([`set the mode of the launcher ${join(bin, "mission")} to 0755`, `set the mode of the launcher ${join(bin, "mission-hook")} to 0755`]);
  for (const name of ["mission", "mission-hook"] as const) {
    expect(statSync(join(bin, name)).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(bin, name), "utf8")).toBe(launcherText(name, REPO));
  }
  // the same file, its mode set: no new write
  expect(statSync(join(bin, "mission")).ino).toBe(before);

  const again = setup({ checkout: REPO, binDir: bin, settings, hooks: false, now: NOW });
  expect(again.lines).toEqual([`the launcher ${join(bin, "mission")} is up to date`, `the launcher ${join(bin, "mission-hook")} is up to date`]);
});

test("--dry-run says it would set the mode, and sets nothing", () => {
  const bin = join(root, "dry"), settings = join(root, "settings-dry.json");
  mkdirSync(bin);
  writeFileSync(join(bin, "mission"), launcherText("mission", REPO));
  chmodSync(join(bin, "mission"), 0o700);
  writeFileSync(join(bin, "mission-hook"), launcherText("mission-hook", REPO));
  chmodSync(join(bin, "mission-hook"), 0o755);

  const r = setup({ checkout: REPO, binDir: bin, settings, hooks: false, dryRun: true, now: NOW });

  expect(r.lines).toEqual([`would: set the mode of the launcher ${join(bin, "mission")} to 0755`, `the launcher ${join(bin, "mission-hook")} is up to date`]);
  expect(statSync(join(bin, "mission")).mode & 0o777).toBe(0o700);
});

test("a launcher that is a link to the right text is left as it is: its target's mode is never changed", () => {
  const bin = join(root, "linked"), real = join(root, "real-mission"), settings = join(root, "settings-link.json");
  mkdirSync(bin);
  writeFileSync(real, launcherText("mission", REPO));
  chmodSync(real, 0o700);
  symlinkSync(real, join(bin, "mission"));
  writeFileSync(join(bin, "mission-hook"), launcherText("mission-hook", REPO));
  chmodSync(join(bin, "mission-hook"), 0o755);

  const r = setup({ checkout: REPO, binDir: bin, settings, hooks: false, now: NOW });

  expect(r.lines).toEqual([`the launcher ${join(bin, "mission")} is up to date`, `the launcher ${join(bin, "mission-hook")} is up to date`]);
  expect(lstatSync(join(bin, "mission")).isSymbolicLink()).toBe(true);
  expect(statSync(real).mode & 0o777).toBe(0o700);
});
