import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MARKER, oldSweeps, pruneSweeps, type SweepDir } from "@repo/app/scripts/sweep-prune";
import { afterAll, expect, test } from "vite-plus/test";

// The sweep's own old output dirs (scripts/sweep-prune.ts): the newest 5 stay, older ones of this user's that hold a
// sweep report or its marker go; any other dir stays (mission/bugee h-soak-space).

const H = 3_600_000,
  NOW = 1_800_000_000_000,
  ME = 1001;

const sweep = (n: number, more: Partial<SweepDir> = {}): SweepDir => ({
  name: "mission-sweep-" + n,
  uid: ME,
  dir: true,
  marked: true,
  mtimeMs: NOW - 2 * H,
  ...more,
});

test("the newest 5 sweeps stay; the older ones go", () => {
  const dirs = [1, 2, 3, 4, 5, 6, 7].map((n) => sweep(n));
  expect(oldSweeps(dirs, ME, NOW).sort()).toEqual(["mission-sweep-1", "mission-sweep-2"]);
  expect(oldSweeps(dirs.slice(0, 5), ME, NOW)).toEqual([]);
});

test("only the sweep's own dirs go: no marker, another user's, a link, another name, or one changed in the last hour stay", () => {
  const dirs = [
    ...[11, 12, 13, 14, 15].map((n) => sweep(n)),
    sweep(1, { marked: false }),
    sweep(2, { uid: 0 }),
    sweep(3, { dir: false }),
    { ...sweep(4), name: "mission-sweep-4-x" },
    { ...sweep(5), name: "mission-views" },
    sweep(6, { mtimeMs: NOW - H / 2 }),
    sweep(7),
  ];
  expect(oldSweeps(dirs, ME, NOW)).toEqual(["mission-sweep-7"]);
});

const root = mkdtempSync(join(tmpdir(), "sweep-prune-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("on disk: the old marked dirs go with their bytes; the rest stay", () => {
  const old = (NOW - 2 * H) / 1000;
  const make = (name: string, file?: string) => {
    mkdirSync(join(root, name));
    if (file) writeFileSync(join(root, name, file), "x".repeat(100));
    utimesSync(join(root, name), old, old);
  };
  for (const n of [10, 11, 12, 13, 14]) make("mission-sweep-" + n, "report.json");
  make("mission-sweep-1", "report.json");
  make("mission-sweep-2", MARKER);
  make("mission-sweep-3");
  mkdirSync(join(root, "elsewhere"));
  symlinkSync(join(root, "elsewhere"), join(root, "mission-sweep-4"));

  const uid = process.getuid?.() ?? -1;
  const got = pruneSweeps(root, uid, NOW);

  expect(got.removed).toBe(2);
  expect(got.bytes).toBeGreaterThanOrEqual(200);
  expect(["mission-sweep-1", "mission-sweep-2"].map((n) => existsSync(join(root, n)))).toEqual([
    false,
    false,
  ]);
  expect(
    ["mission-sweep-3", "mission-sweep-4", "elsewhere", "mission-sweep-10"].map((n) =>
      existsSync(join(root, n)),
    ),
  ).toEqual([true, true, true, true]);
});

test("a long soak's dir stays while it runs: its heap folder is fresh though the dir itself is old", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-prune-soak-"));
  try {
    const old = (NOW - 2 * H) / 1000,
      fresh = (NOW - H / 4) / 1000;
    for (const n of [10, 11, 12, 13, 14, 1]) {
      mkdirSync(join(dir, "mission-sweep-" + n));
      writeFileSync(join(dir, "mission-sweep-" + n, MARKER), "");
    }
    mkdirSync(join(dir, "mission-sweep-1", "heap"));
    utimesSync(join(dir, "mission-sweep-1", "heap"), fresh, fresh);
    for (const n of [10, 11, 12, 13, 14, 1]) {
      utimesSync(join(dir, "mission-sweep-" + n, MARKER), old, old);
      utimesSync(join(dir, "mission-sweep-" + n), old, old);
    }

    expect(pruneSweeps(dir, process.getuid?.() ?? -1, NOW).removed).toBe(0);
    expect(existsSync(join(dir, "mission-sweep-1"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
