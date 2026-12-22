// The lock of the test world (test/world.ts): one run holds the world, the next waits, and a lock that a run left
// behind does not hold the world forever. 12-21: a run in a sandbox with a pid namespace of its own wrote pid 2 and was
// cut; on the host pid 2 is a thread of the kernel, alive forever, so each world test waited 10 minutes and failed.
// Each lock here is a folder of its own in the temp dir: the lock of the real world is never touched.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAR_MS, lockIsStale, selfHolder, takeLock } from "./world.ts";

const dir = mkdtempSync(join(tmpdir(), "world-lock-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** a lock folder as a holder left it: pid is the old file (a plain number), holder the new one */
const lock = (pid: string | null, holder: object | null, ageMs = 0): string => {
  const l = join(dir, "l" + ++n + ".lock");
  mkdirSync(l);
  if (pid !== null) writeFileSync(join(l, "pid"), pid);
  if (holder !== null) writeFileSync(join(l, "holder"), JSON.stringify(holder));
  if (ageMs > 0) { const t = (Date.now() - ageMs) / 1000; utimesSync(l, t, t); }
  return l;
};
const me = selfHolder(), PROC = existsSync("/proc/self/stat");
/** a pid that names no process: the highest pid the kernel gives is under 2^22 */
const DEAD = 4_194_303 + 1;

describe("a lock of the test world that its run left behind", () => {
  test("this run writes who it is: its pid, when it started, its pid namespace", () => {
    expect(me.pid).toBe(process.pid);
    if (PROC) { expect(me.start).toMatch(/^\d+$/); expect(me.ns).toMatch(/^pid:\[\d+\]$/); }
  });
  test("a holder that lives is not stale, however old the lock; a holder that is gone is stale at once", () => {
    expect(lockIsStale(lock(String(me.pid), me, 3_600_000))).toBe(false);
    expect(lockIsStale(lock(String(DEAD), { ...me, pid: DEAD }))).toBe(true);
  });
  test.skipIf(!PROC)("the pid lives, but it is another process now (it started at another time): stale", () => {
    expect(lockIsStale(lock(String(me.pid), { ...me, start: String(Number(me.start) + 1) }))).toBe(true);
  });
  test.skipIf(!PROC)("a pid from another pid namespace does not hold the lock forever: its lock is stale when nothing touched it for FAR_MS", () => {
    // the pid of the holder means nothing here (it names some other process, alive or not): only the age counts
    for (const pid of [me.pid, 2, DEAD]) {
      const far = { pid, start: "1", ns: "pid:[1]" };
      expect({ pid, stale: lockIsStale(lock(String(pid), far, FAR_MS - 5_000)) }).toEqual({ pid, stale: false });
      expect({ pid, stale: lockIsStale(lock(String(pid), far, FAR_MS + 5_000)) }).toEqual({ pid, stale: true });
    }
    expect(FAR_MS).toBeLessThan(600_000);  // under the 10 minutes a run waits for the world
  });
  test("review: the holder keeps its lock young and aborts if it disappears", () => {
    const l = join(dir, "beat.lock"), held = takeLock(l);
    utimesSync(l, 1, 1);
    held.beat();
    expect(Date.now() - statSync(l).mtimeMs).toBeLessThan(5_000);
    held.release();
    expect(existsSync(l)).toBe(false);
    expect(() => held.beat()).toThrow("lost");
  });
  test.skipIf(!PROC)("review: a lock of the old form (a pid alone): a pid that lives but is no test run does not hold it", async () => {
    expect(lockIsStale(lock(String(process.pid), null, 3_600_000))).toBe(false);
    expect(lockIsStale(lock(String(DEAD), null))).toBe(true);
    // a process that lives and is no bun, as pid 2 was on the host: it may be a run in a sandbox that still works, so
    // its lock stays for FAR_MS, and no longer
    const other = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      await new Promise((ok) => other.once("spawn", ok));
      // "spawn" can come before the exec: for some ms the child is still a copy of this bun (its cmdline says bun), or
      // its cmdline is empty, so wait until it is sleep (golden-tmp: two runs at once hit it)
      let cmd = "";
      for (const until = Date.now() + 2_000; !cmd.startsWith("sleep") && Date.now() < until; ) {
        try { cmd = readFileSync(`/proc/${other.pid}/cmdline`, "utf8"); } catch { cmd = ""; }
        if (!cmd.startsWith("sleep")) await new Promise((r) => setTimeout(r, 10));
      }
      expect(cmd).toStartWith("sleep");
      expect(lockIsStale(lock(String(other.pid), null, FAR_MS - 5_000))).toBe(false);
      expect(lockIsStale(lock(String(other.pid), null, FAR_MS + 5_000))).toBe(true);
      const l = lock(String(other.pid), null, FAR_MS + 5_000);
      takeLock(l, 1_000);
      expect(readFileSync(join(l, "pid"), "utf8")).toBe(String(me.pid));
    } finally { other.kill(); }
  });
  test("a lock with no pid yet: its holder writes it in a moment; after 5 seconds it is stale", () => {
    expect(lockIsStale(lock(null, null))).toBe(false);
    expect(lockIsStale(lock(null, null, 6_000))).toBe(true);
    expect(lockIsStale(lock("not a number", null, 6_000))).toBe(true);
    expect(lockIsStale(lock(String(me.pid), "not an object" as unknown as object, 3_600_000))).toBe(false);
    expect(lockIsStale(join(dir, "no-such.lock"))).toBe(false);
  });
});

describe("taking the lock", () => {
  // A contender must time out while we are checking a stale pid or writing the world.
  function contender(l: string) {
    return spawnSync(process.execPath, ["-e", `
      import { takeLock } from ${JSON.stringify(import.meta.dir + "/world.ts")};
      try { takeLock(${JSON.stringify(l)}, 100); }
      catch (e) { if (e.message.includes("held by process")) process.exit(0); throw e; }
      process.exit(1);
    `], { timeout: 3000 }).status;
  }
  test("review: two processes cannot both reclaim the same stale lock", () => {
    const l = lock(String(DEAD), null);
    const exits: (number | null)[] = [];
    // Pause the first reclaimer inside its liveness check while a second tries to take the lock.
    const kill = spyOn(process, "kill").mockImplementationOnce(() => {
      exits.push(contender(l));
      throw new Error("dead pid");
    });
    try { takeLock(l, 1_000).beat(); } finally { kill.mockRestore(); }
    expect(exits).toEqual([0]);
  });
  test("review: a second process cannot reclaim a stale lock in the middle of a world rebuild", () => {
    const l = lock(String(DEAD), null), held = takeLock(l, 1_000);
    held.use(() => {
      writeFileSync(join(l, "pid"), String(DEAD));
      expect(contender(l)).toBe(0);
      expect(readFileSync(join(l, "pid"), "utf8")).toBe(String(DEAD));
    });
    takeLock(l, 1_000).beat();
  });
  test("review: an expired holder cannot rebuild, beat or remove its successor, even with the same pid", () => {
    const l = join(dir, "expired.lock"), old = takeLock(l);
    writeFileSync(join(l, "pid"), String(DEAD));
    const next = takeLock(l, 1_000);
    utimesSync(l, 1, 1);
    let rebuilt = false;
    expect(() => old.use(() => { rebuilt = true; })).toThrow("lost");
    expect(rebuilt).toBe(false);
    expect(() => old.beat()).toThrow("lost");
    old.release();
    expect(statSync(l).mtimeMs).toBe(1_000);
    next.beat();
  });
  test("a free lock is taken: the pid file is a plain number, as a run with the old code reads it", () => {
    const l = join(dir, "free.lock");
    takeLock(l, 1_000);
    expect(readFileSync(join(l, "pid"), "utf8")).toBe(String(process.pid));
    expect(JSON.parse(readFileSync(join(l, "holder"), "utf8"))).toEqual(me);
    expect(lockIsStale(l)).toBe(false);
  });
  test("a lock that is held is waited for, then the run fails and says who holds it", () => {
    const l = lock(String(me.pid), me), t = Date.now();
    expect(() => takeLock(l, 600)).toThrow(`is held by process ${me.pid}`);
    expect(Date.now() - t).toBeGreaterThanOrEqual(600);
    expect(existsSync(join(l, "pid"))).toBe(true);
  });
  test.skipIf(!PROC)("review: a stale lock is taken over: of a run in another pid namespace, of a pid that is gone", () => {
    for (const l of [lock("2", { pid: 2, start: "1", ns: "pid:[1]" }, FAR_MS + 5_000), lock(String(DEAD), null)]) {
      takeLock(l, 1_000);
      expect(JSON.parse(readFileSync(join(l, "holder"), "utf8"))).toEqual(me);
    }
  });
});
