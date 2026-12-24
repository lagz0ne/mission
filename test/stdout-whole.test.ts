// The command writes all it printed before it exits (server/disk.ts quit): a pipe holds 64 KB, and an exit dropped what
// the reader had not taken yet, so `mission road <key> --all` through a pipe lost its end.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const main = resolve(import.meta.dir, "..", "cmds", "mission.ts");
const LINES = 1500;
let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "stdout-whole-"));
  for (const d of ["proj", "home", join("led", "gamma")]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { gamma: join(dir, "proj") }, ledgerDir: join(dir, "led") }));
  writeFileSync(join(dir, "led", "gamma", "solo.jsonl"), Array.from({ length: LINES }, (_, i) =>
    JSON.stringify({ t: "2026-12-15T09:00:00Z", by: "human", stream: "s" + i, kind: "open", text: `line ${i} ${"x".repeat(150)}` }) + "\n").join(""));
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

/** the ledger, about 320 KB of text, printed into a pipe that this reader takes from; rc: the command's own exit code */
function through(reader: string): { out: string; rc: string; err: string } {
  const r = spawnSync("bash", ["-c", `("$1" "$2" ledger gamma/solo --all; echo "$?" > rc) | (${reader})`, "sh", process.execPath, main], { cwd: dir, encoding: "utf8", timeout: 30_000, maxBuffer: 1 << 24,
    env: { PATH: process.env.PATH ?? "", HOME: join(dir, "home"), MISSION_CONFIG: join(dir, "config.json"), MISSION_NOW: "1797382800" } });
  const rc = spawnSync("cat", [join(dir, "rc")], { encoding: "utf8" }).stdout.trim();
  return { out: r.stdout, rc, err: r.stderr };
}

test("a slow reader gets every line of an output longer than the pipe holds", () => {
  const { out, rc, err } = through("sleep 1; cat");
  expect(out.length).toBeGreaterThan(200_000);
  expect(out).toContain(`line ${LINES - 1} `);
  expect({ rc, err }).toEqual({ rc: "0", err: "" });
}, 30_000);

test("a reader that goes away early ends the command: no wait, no error, its own code", () => {
  const { out, rc, err } = through("head -n 1");
  expect(out).toBe("ledger gamma/solo, open streams:\n");
  expect({ rc, err }).toEqual({ rc: "0", err: "" });
}, 30_000);
