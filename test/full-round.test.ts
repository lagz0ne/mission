// The end check of the app check in parts (scripts/full-round.sh, part app-proof): every listed test file ran once, in one
// of the kept parts. It reads kept files only and takes no lock.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", "scripts", "full-round.sh");
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

/** A clean repo at one commit and an out folder with three kept parts of one test file each. */
function kept() {
  const dir = mkdtempSync(join(tmpdir(), "round-"));
  roots.push(dir);
  const repo = join(dir, "repo"), out = join(dir, "out"), parts = join(out, "app-parts");
  mkdirSync(join(repo, "app"), { recursive: true });
  const git = (...a: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo }).stdout.toString().trim();
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "start");
  const files = { server: "tests/a.test.ts", "shard-1": "tests/browser/b.test.tsx", "shard-2": "tests/browser/c.test.tsx" };
  for (const [part, file] of Object.entries(files)) {
    mkdirSync(join(parts, part), { recursive: true });
    writeFileSync(join(parts, part, "run.json"), JSON.stringify({ testResults: [{ name: join(repo, "app", file) }], numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0 }));
  }
  writeFileSync(join(parts, "all"), Object.values(files).sort().join("\n") + "\n");
  const proof = () => {
    const r = Bun.spawnSync(["bash", script, repo, git("rev-parse", "HEAD"), out, "app-proof"], { env: { ...process.env, HOME: dir } });
    return { code: r.exitCode, said: r.stdout.toString() };
  };
  // the script keeps the times of its parts here
  mkdirSync(join(dir, ".cache"), { recursive: true });
  return { parts, proof };
}

test("the app check in parts passes when every listed test file ran once", () => {
  const r = kept().proof();
  expect([r.code, r.said.includes("files listed 3, run 3"), r.said.includes("6 tests, 6 pass, 0 fail"), r.said.includes("each once")]).toEqual([0, true, true, true]);
});

test("it fails when one part is taken away, and names the file that did not run", () => {
  const w = kept();
  rmSync(join(w.parts, "shard-2"), { recursive: true });
  const r = w.proof();
  expect([r.code, r.said.includes("files listed 3, run 2"), r.said.includes("> tests/browser/c.test.tsx"), r.said.includes("each once")]).toEqual([1, true, true, false]);
});
