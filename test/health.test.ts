// health: the pure checks of scripts/health.ts on fixtures, and one run of the script that must trip on old temp dirs.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  countJournal, dbCheck, DEFAULTS, defaultHomes, defaultLimitsPath, exitCode, journalCheck, memoryCheck, mergeLimits, parseDf, parseShow, pctCheck,
  paseoWorktreesCheck, pickUnits, restartsCheck, size, sysNum, tmpCheck, worktreeCheck, type Check, type Limits, type UnitFacts,
} from "../scripts/health.ts";

const G = 1024 ** 3, M = 1024 ** 2, H = 3_600_000, NOW = Date.parse("2026-12-16T00:00:00Z");
const L: Limits = mergeLimits({ memoryBudget: { "mission-app.service": "1G", "mission-auth.service": "256M", "paseo-mcp.service": "512M" } });
const unit = (u: string, p: Record<string, string>): UnitFacts => ({ unit: u, props: { LoadState: "loaded", ActiveState: "active", NRestarts: "0", ...p } });

describe("sizes and limits", () => {
  test("size reads bytes and suffixes", () => {
    expect(size(1024)).toBe(1024);
    expect(size("512M")).toBe(512 * M);
    expect(size("2G")).toBe(2 * G);
    expect(() => size("lots")).toThrow();
    expect(() => size("1.2.3")).toThrow();
    expect(() => size(-1)).toThrow();
    expect(() => size(Number.NaN)).toThrow();
  });
  test("a limit must be a finite number >= 0", () => {
    expect(() => mergeLimits({ rootPct: -1 })).toThrow();
    expect(() => mergeLimits({ rootPct: "80" })).toThrow();
    expect(() => mergeLimits({ tmpOldCount: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => mergeLimits({ memoryBudget: { "x.service": "-1G" } })).toThrow();
    expect(() => mergeLimits({ toString: 1 })).toThrow("unknown limit key");
  });
  test("the units checked are the keys of the merged memoryBudget; the repo knows only Paseo's and Mission's own", () => {
    expect(Object.keys(DEFAULTS.memoryBudget)).toEqual(["paseo.service", "mission.slice"]);
    expect(Object.keys(mergeLimits({ memoryBudget: { "app.service": "1G" } }).memoryBudget)).toEqual(["paseo.service", "mission.slice", "app.service"]);
  });
  test("a limits file merges over the defaults; an unknown key is an error", () => {
    const l = mergeLimits({ memoryBudget: { "paseo.service": "1G" }, tmpOldCount: 0, paseoDbBytes: "10M" });
    expect(l.memoryBudget["paseo.service"]).toBe(G);
    expect(l.memoryBudget["mission.slice"]).toBe(16 * G);
    expect(l.tmpOldCount).toBe(0);
    expect(l.paseoDbBytes).toBe(10 * M);
    expect(() => mergeLimits({ nope: 1 })).toThrow("unknown limit key");
  });
  test("systemd infinity and [not set] are no number", () => {
    expect(sysNum("infinity")).toBeUndefined();
    expect(sysNum("[not set]")).toBeUndefined();
    expect(sysNum("18446744073709551615")).toBeUndefined();
    expect(sysNum("1024")).toBe(1024);
  });
});

describe("memory", () => {
  test("under the budget with MemoryHigh infinity passes", () => {
    const c = memoryCheck(unit("paseo.service", { MemoryCurrent: String(10 * G), MemoryHigh: "infinity", MemoryMax: "infinity", MemoryPeak: String(12 * G) }), DEFAULTS);
    expect(c.status).toBe("ok");
    expect(c.limit).toBe("28.0G");
  });
  test("over the budget trips", () => {
    expect(memoryCheck(unit("mission-auth.service", { MemoryCurrent: String(300 * M), MemoryHigh: "infinity" }), L).status).toBe("trip");
  });
  test("a budget of 0 means 0, not no limit", () => {
    const l = mergeLimits({ memoryBudget: { "x.service": 0 } });
    expect(memoryCheck(unit("x.service", { MemoryCurrent: "1" }), l)).toMatchObject({ status: "trip", limit: "0B" });
  });
  test("a unit with no budget and no MemoryHigh has no limit", () => {
    expect(memoryCheck(unit("y.service", { MemoryCurrent: "1" }), DEFAULTS)).toMatchObject({ status: "ok", limit: "-" });
  });
  test("over 90% of MemoryHigh trips while under the budget", () => {
    const c = memoryCheck(unit("mission.slice", { MemoryCurrent: String(9.5 * G), MemoryHigh: String(10 * G), MemoryMax: "infinity" }), DEFAULTS);
    expect(c.status).toBe("trip");
    expect(c.limit).toBe("9.0G");
  });
  test("a failed collector is unknown; a unit not on the box is info", () => {
    expect(memoryCheck({ unit: "paseo.service", props: null, error: "systemctl timed out" }, DEFAULTS).status).toBe("unknown");
    expect(memoryCheck(unit("paseo-mcp.service", { LoadState: "not-found", MemoryCurrent: "[not set]" }), L).status).toBe("info");
  });
  test("top processes travel with the check", () => {
    const f = { ...unit("mission-app.service", { MemoryCurrent: String(100 * M) }), top: [{ pid: 7, comm: "bun", rss: 90 * M }] };
    expect(memoryCheck(f, L).top?.[0]?.comm).toBe("bun");
  });
  test("restarts are reported, never tripped", () => {
    const c = restartsCheck([unit("paseo.service", { NRestarts: "9" }), { unit: "x.service", props: null }]);
    expect(c.status).toBe("info");
    expect(c.value).toBe("paseo.service=9");
  });
  test("parseShow splits units by Id", () => {
    const s = parseShow("MemoryCurrent=5\nId=a.service\n\nMemoryHigh=infinity\nId=b.slice\n");
    expect(s["a.service"]?.MemoryCurrent).toBe("5");
    expect(s["b.slice"]?.MemoryHigh).toBe("infinity");
  });
});

describe("leaks", () => {
  const e = (name: string, ageH: number) => ({ name, mtimeMs: NOW - ageH * H });
  test("old mission and mt temp entries count; young and foreign ones do not", () => {
    const f = { dir: "/t", entries: [e("mission-a", 3), e("mt-b", 5), e("mission-c", 1), e("other", 9)], oldBytes: 2048 };
    const c = tmpCheck(f, NOW, DEFAULTS);
    expect(c.value).toBe("2, 2K");
    expect(c.note).toContain("not modified for 2 h");
    expect(c.status).toBe("ok");
    expect(tmpCheck(f, NOW, { ...DEFAULTS, tmpOldCount: 1 }).status).toBe("trip");
    expect(tmpCheck({ dir: "/t", entries: null, error: "EACCES" }, NOW, DEFAULTS).status).toBe("unknown");
  });
  test("tmpfs and root percent", () => {
    expect(pctCheck("tmp-fs", { usedPct: 60, fstype: "tmpfs" }, 50, true).status).toBe("trip");
    expect(pctCheck("tmp-fs", { usedPct: 60, fstype: "xfs" }, 50, true)).toMatchObject({ status: "info", limit: "report" });
    expect(pctCheck("disk-root", { usedPct: 20 }, 80).status).toBe("ok");
    expect(pctCheck("disk-root", { usedPct: null, error: "df timed out" }, 80).status).toBe("unknown");
    expect(parseDf("Type Use% Mounted on\nxfs   20% /\n")).toEqual({ fstype: "xfs", usedPct: 20, target: "/" });
  });
  test("stale worktrees: clean, merged and idle only", () => {
    const w = (merged: boolean | null, clean: boolean | null, idleHours: number | null) => ({ path: "p", merged, clean, idleHours });
    const ws = [w(true, true, 30), w(true, true, 30), w(true, false, 30), w(false, true, 30), w(true, true, 2), w(true, null, 30)];
    expect(worktreeCheck({ worktrees: ws }, DEFAULTS)).toMatchObject({ value: "2 of 6", status: "ok" });
    expect(worktreeCheck({ worktrees: ws }, { ...DEFAULTS, staleWorktrees: 1 }).status).toBe("trip");
    expect(worktreeCheck({ worktrees: null, error: "not a git repo" }, DEFAULTS).status).toBe("unknown");
    const bad = [...ws, { ...w(null, null, 30), unreadable: true }];
    expect(worktreeCheck({ worktrees: bad }, DEFAULTS)).toMatchObject({ status: "unknown", note: expect.stringContaining("1 unreadable") });
    expect(worktreeCheck({ worktrees: bad }, { ...DEFAULTS, staleWorktrees: 1 }).status).toBe("trip");
  });
});

describe("disk", () => {
  test("paseo.db plus wal against the limit", () => {
    expect(dbCheck({ home: "~/.paseo", db: 1.5 * G, wal: 40 * M }, DEFAULTS).status).toBe("ok");
    expect(dbCheck({ home: "~/.paseo", db: 2 * G, wal: 1 }, DEFAULTS).status).toBe("trip");
    expect(dbCheck({ home: "~/.paseo", db: null, wal: null }, DEFAULTS)).toMatchObject({ value: "absent", status: "info" });
    expect(dbCheck({ home: "~/.paseo", db: null, wal: null, error: "EACCES" }, DEFAULTS).status).toBe("unknown");
  });
  test("a worktrees folder is a count of entries, reported only", () => {
    expect(paseoWorktreesCheck({ home: "h", db: null, wal: null, worktrees: 3 })).toMatchObject({ value: "3 entries", status: "info" });
    expect(paseoWorktreesCheck({ home: "h", db: null, wal: null })).toBeNull();
  });
  test("journal lines per unit", () => {
    const counts = countJournal("a.service\na.service\n\nb.service\n");
    expect(counts).toEqual({ "a.service": 2, "(none)": 1, "b.service": 1 });
    expect(journalCheck({ counts }, DEFAULTS)).toMatchObject({ value: "2 a.service", status: "ok" });
    expect(journalCheck({ counts }, { ...DEFAULTS, journalLinesPerHour: 1 }).status).toBe("trip");
    expect(journalCheck({ counts: null, error: "journalctl timed out" }, DEFAULTS).status).toBe("unknown");
    expect(pickUnits({ "a.service": 9, "noise.service": 99, "lead-1.scope": 3 }, ["a.service"], ["lead-1.scope"])).toEqual({ "a.service": 9, "lead-1.scope": 3 });
  });
});

describe("exit code", () => {
  const c = (status: Check["status"]): Check => ({ name: "x", value: "", limit: "", status });
  test("trip wins, then unknown, then ok", () => {
    expect(exitCode([c("ok"), c("info")])).toBe(0);
    expect(exitCode([c("ok"), c("unknown")])).toBe(2);
    expect(exitCode([c("unknown"), c("trip")])).toBe(1);
  });
});

describe("defaults", () => {
  test("PASEO_HOME adds a home, it never hides the default ones", () => {
    const fake = mkdtempSync(join(tmpdir(), "health-home-"));
    try {
      const env = { HOME: fake, XDG_CONFIG_HOME: join(fake, ".config"), XDG_DATA_HOME: join(fake, "data") };
      const other = join(fake, "scratch-paseo");
      expect(defaultHomes({ ...env, PASEO_HOME: other })).toEqual([other, join(fake, ".paseo"), join(fake, "data", "mission-daemon", "home")]);
      expect(defaultHomes(env)).toEqual([join(fake, ".paseo"), join(fake, "data", "mission-daemon", "home")]);
      expect(defaultHomes({ ...env, PASEO_HOME: join(fake, ".paseo") })).toEqual([join(fake, ".paseo"), join(fake, "data", "mission-daemon", "home")]);
    } finally { rmSync(fake, { recursive: true, force: true }); }
  });
  test("the default limits file is under XDG_CONFIG_HOME, else ~/.config", () => {
    expect(defaultLimitsPath({ XDG_CONFIG_HOME: "/c" }, "/h")).toBe(join("/c", "mission", "health.json"));
    expect(defaultLimitsPath({}, "/h")).toBe(join("/h", ".config", "mission", "health.json"));
  });
});

describe("the script", () => {
  const root = mkdtempSync(join(tmpdir(), "health-test-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  test("trips on an old mission- temp dir and names that check in the JSON", async () => {
    const tmp = join(root, "tmp"), home = join(root, "paseo-home"), repo = join(root, "repo");
    for (const d of [tmp, home, repo]) mkdirSync(d);
    const old = join(tmp, "mission-x");
    mkdirSync(old);
    const t = (Date.now() - 3 * H) / 1000;
    utimesSync(old, t, t);
    const limits = join(root, "limits.json");
    writeFileSync(limits, JSON.stringify({
      tmpOldCount: 0, tmpfsPct: 101, staleWorktrees: 1e9, rootPct: 101, paseoDbBytes: "1024G", journalLinesPerHour: 1e12,
    }));
    const p = Bun.spawn({ cmd: ["bun", join(import.meta.dir, "..", "scripts", "health.ts"), "--json", "--limits", limits, "--paseo-home", home, "--repo", repo, "--no-systemd"],
      env: { ...process.env, TMPDIR: tmp }, stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    expect(code).toBe(1);
    const r = JSON.parse(out) as { exit: number; checks: Check[] };
    expect(r.exit).toBe(1);
    const trips = r.checks.filter((x) => x.status === "trip").map((x) => x.name);
    expect(trips).toEqual(["tmp-old"]);
    expect(r.checks.find((x) => x.name.startsWith("paseo-db"))).toMatchObject({ value: "absent", status: "info" });
    expect(r.checks.some((x) => x.name.startsWith("memory ") || x.name === "journal-1h")).toBe(false);
  }, 20_000);
  test("a flag with no value exits 2", async () => {
    const p = Bun.spawn({ cmd: ["bun", join(import.meta.dir, "..", "scripts", "health.ts"), "--limits"], stdout: "pipe", stderr: "pipe" });
    expect(await p.exited).toBe(2);
  });
});
