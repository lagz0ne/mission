// Conflicts by git merge-tree (better-retrieval, docs/research/conflicts.md, the human's yes 12-16): in a worktree of a
// live mission, who and claim name where its commits really conflict with origin/main and with the other live
// worktrees, at the caller's own line numbers. Generated files print nothing; nothing new prints with no conflict.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { conflictText, mergeOut, rangesOf } from "../server/core/claims.ts";
import { runCli } from "../server/core/cli.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const K = "gamma/wtm", K2 = "gamma/two", G = join(ROOT, "proj", "gamma"), WT = `${G}.worktrees/m-wtm`, WT2 = `${G}.worktrees/m-two`;
const git = (dir: string, ...a: string[]): string => {
  const g = spawnSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@invalid", ...a], { encoding: "utf8" });
  if (g.status !== 0) throw new Error(`git ${a.join(" ")}: ${g.stderr}`);
  return g.stdout;
};
const lines = (n: number, f: (i: number) => string = (i) => `l${i}`): string => Array.from({ length: n }, (_, i) => f(i + 1)).join("\n") + "\n";
/** Writes files in a checkout and commits them. */
const commit = (dir: string, files: Record<string, string | null>, msg = "c"): void => {
  for (const [f, body] of Object.entries(files)) {
    if (body === null) { git(dir, "rm", "-q", f); continue; }
    mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), body); git(dir, "add", f);
  }
  git(dir, "commit", "-q", "-m", msg);
};
type Run = (env: Record<string, string>, argv: string[], cwd?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
/** gamma on origin/main with base files, and two live missions in their worktrees: gamma/wtm and gamma/two. */
async function two(run: Run, base: Record<string, string>): Promise<Record<string, string>> {
  buildWorld();
  writeFileSync(join(G, "docs", "handoff", "wtm.md"), "# Handoff: wtm\n");
  mkdirSync(join(G, "docs", "missions"), { recursive: true });
  writeFileSync(join(G, "docs", "missions", "wtm.md"), "# m: wtm\n\nLead: x. State: open.\n");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", join(ROOT, "origin.git")]);
  git(G, "init", "-q", "-b", "main"); git(G, "add", "."); git(G, "commit", "-q", "-m", "init");
  commit(G, base, "base");
  git(G, "remote", "add", "origin", join(ROOT, "origin.git")); git(G, "push", "-q", "origin", "main"); git(G, "fetch", "-q", "origin");
  const cfg = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
  writeFileSync(join(ROOT, "config-wt.json"), JSON.stringify({ ...cfg, worktrees: { gamma: { setup: "" } } }));
  const env = { MISSION_CONFIG: join(ROOT, "config-wt.json") };
  expect((await run(env, ["start", K])).code).toBe(0);
  const st = JSON.parse(readFileSync(STATE, "utf8"));
  for (const a of st.agents) if (a.labels?.mission === "wtm") { a.status = "idle"; writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", a.id + ".json"), JSON.stringify({ id: a.id, labels: a.labels })); }
  writeFileSync(STATE, JSON.stringify(st, null, 1));
  git(G, "worktree", "add", "-q", "-b", "m-two", WT2, "origin/main");
  writeFileSync(join(ROOT, "ledgers", "gamma", "two.jsonl"), JSON.stringify({ t: "2026-12-11T08:00:00Z", by: "human", stream: "-", kind: "step", text: `worktree: ${WT2} on m-two` }) + "\n");
  writeFileSync(join(ROOT, "home", ".paseo", "agents", "d1", "twolead0001.json"), JSON.stringify({ id: "twolead0001", labels: { role: "lead", project: "gamma", mission: "two" } }));
  return env;
}

describe("conflicts: the parts that read git's output", () => {
  test("rangesOf reads the caller's lines from diff-tree -U0, also with lines added above, CRLF and an empty side", () => {
    const d = ["diff --git a/a.txt b/a.txt", "index 1..2 100644", "--- a/a.txt", "+++ b/a.txt",
      "@@ -21,0 +22 @@ x", "+<<<<<<< mine", "@@ -22,0 +24,3 @@ y", "+=======", "+two20", "+>>>>>>> two", "@@ -32 +36 @@ z", "-30", "+two30",
      "diff --git a/b.txt b/b.txt", "--- a/b.txt", "+++ b/b.txt", "@@ -4,0 +5,4 @@", "+<<<<<<< mine\r", "+=======\r", "+theirs\r", "+>>>>>>> two\r",
      "diff --git a/c.txt b/c.txt", "--- a/c.txt", "+++ b/c.txt", "@@ -1,2 +1,5 @@", "-++ old", "-x", "+<<<<<<< mine", "+=======", "+y", "+>>>>>>> two"].join("\n");
    expect([...rangesOf(d)]).toEqual([["a.txt", [[22, 22]]], ["b.txt", [[5, 5]]], ["c.txt", [[3, 3]]]]);
  });
  test("mergeOut takes the conflicts, one a file, without generated files; conflictText says the lines or the kind", () => {
    const z = ["0a0f00cd5a93c5237c1d92f140bc736aacff5a99", "a.txt", "b.txt", "tinker.graph", "", "1", "a.txt", "Auto-merging", "Auto-merging a.txt\n",
      "1", "a.txt", "CONFLICT (contents)", "CONFLICT (content): Merge conflict in a.txt\n", "1", "b.txt", "CONFLICT (modify/delete)", "b.txt deleted\n",
      "1", "tinker.graph", "CONFLICT (contents)", "x\n", ""].join("\0");
    const m = mergeOut(z, new Set(["a.txt"]));
    expect(m.tree).toBe("0a0f00cd5a93c5237c1d92f140bc736aacff5a99");
    expect(m.conflicts).toEqual([{ file: "a.txt", kind: "contents", ranges: [] }, { file: "b.txt", kind: "modify/delete", ranges: [] }]);
    expect(conflictText({ file: "a", kind: "contents", ranges: [[12, 30], [88, 88], [31, 31]] }, "gamma/two")).toBe("conflicts with gamma/two at your lines 12-31 88 (git merge-tree, commits only).");
    expect(conflictText({ file: "a", kind: "contents", ranges: [[1, 1], [3, 3], [5, 5], [7, 7]] }, "origin/main")).toBe("conflicts with origin/main at your lines 1 3 5 and 1 more (git merge-tree, commits only). Rebase.");
    expect(conflictText({ file: "b", kind: "modify/delete", ranges: [] }, "gamma/two")).toBe("conflicts with gamma/two: modify/delete (git merge-tree, commits only).");
  });
});

describe("conflicts: who and claim in a worktree name what git would really conflict on", () => {
  const runners = [
    ["the binary", (env, argv, cwd) => runApp({ argv, env, cwd }, NOW)],
    ["the plugin core", (env, argv, cwd) => runCli(argv, { cfg: worldConfig(env), cwd, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) } as Parameters<typeof runCli>[1])],
  ] as const satisfies readonly (readonly [string, Run])[];
  for (const [name, run] of runners) {
    test(`${name}: other hunks of one file: touched by, and no conflict line`, async () => {
      const env = await two(run, { "src/x.txt": lines(40) });
      commit(WT, { "src/x.txt": lines(40, (i) => (i === 5 ? "wtm5" : `l${i}`)) });
      commit(WT2, { "src/x.txt": lines(40, (i) => (i === 35 ? "two35" : `l${i}`)) });
      const w = await run(env, ["who"], WT2);
      expect(w.code).toBe(0);
      expect(w.stdout).toMatch(/^src\/x\.txt +touched by gamma\/two gamma\/wtm/m);
      expect(w.stdout).not.toContain("conflicts with");
      expect(w.stderr).not.toContain("merge-tree");
    });

    test(`${name}: the same lines: who, who <path> and claim give the caller's own line numbers; the lead's index is untouched`, async () => {
      const env = await two(run, { "src/x.txt": lines(40), "tinker.graph": "g\n", "app/tinker.graph": "g\n", "src/gone.txt": "a\n" });
      // wtm adds two lines on top (a clean change) and changes line 20; two changes line 20 too, and both touch tinker.graph
      commit(WT, { "src/x.txt": "top1\ntop2\n" + lines(40, (i) => (i === 20 ? "wtm20" : `l${i}`)), "tinker.graph": "wtm\n", "app/tinker.graph": "wtm\n", "src/gone.txt": null });
      commit(WT2, { "src/x.txt": lines(40, (i) => (i === 20 ? "two20" : `l${i}`)), "tinker.graph": "two\n", "app/tinker.graph": "two\n", "src/gone.txt": "b\n" });
      // status first, without optional locks: a plain git status refreshes the index and would move its mtime itself
      const idx = join(G, ".git", "worktrees", "m-two", "index"), st = (): string => git(WT2, "--no-optional-locks", "status", "--porcelain");
      const before = [st(), statSync(idx).mtimeMs, readFileSync(idx).toString("hex")];
      const w = await run(env, ["who"], WT2);
      expect(w.code).toBe(0);
      const mine = w.stdout.split("\n").filter((l) => l.includes("conflicts with"));
      expect(mine).toEqual([
        "src/gone.txt                                     conflicts with gamma/wtm: modify/delete (git merge-tree, commits only).",
        "src/x.txt                                        conflicts with gamma/wtm at your lines 20 (git merge-tree, commits only).",
      ]);
      expect([st(), statSync(idx).mtimeMs, readFileSync(idx).toString("hex")]).toEqual(before);
      // from wtm's side: its line 20 is now its line 22
      const w1 = await run(env, ["who", "src/x.txt"], WT);
      expect(w1.stdout).toContain("src/x.txt: src/x.txt conflicts with gamma/two at your lines 22 (git merge-tree, commits only).\n");
      const c = await run(env, ["claim", K2, `${WT2}/src`], WT2);
      expect(c.code).toBe(0);
      expect(c.stdout).toContain("src: src/x.txt conflicts with gamma/wtm at your lines 20 (git merge-tree, commits only).\n");
      expect(c.stdout).toContain("src: src/gone.txt conflicts with gamma/wtm: modify/delete (git merge-tree, commits only).\n");
      expect(w.stdout + w1.stdout + c.stdout).not.toContain("tinker.graph conflicts");
      // the main folder names another worktree's path: no caller there, so no "your lines"
      const far = await run(env, ["who", `${WT}/src/x.txt`], G);
      expect(far.code).toBe(0);
      expect(far.stdout).not.toContain("conflicts with");
    });

    test(`${name}: lookback: under a conflict with a mission, its notes and legs that name the file, newest first, 3 at most`, async () => {
      const env = await two(run, { "src/x.txt": lines(40) });
      commit(WT, { "src/x.txt": lines(40, (i) => (i === 20 ? "wtm20" : `l${i}`)) });
      commit(WT2, { "src/x.txt": lines(40, (i) => (i === 20 ? "two20" : `l${i}`)) });
      appendFileSync(join(ROOT, "ledgers", "gamma", "wtm.jsonl"), [
        { t: "2026-12-16T03:09:00Z", by: "x", kind: "note", leg: "b-x", text: "found: older, src/x.txt" },
        { t: "2026-12-16T03:10:00Z", by: "x", kind: "leg", leg: "b-x", state: "next", text: "rename the parts of src/x.txt" },
        { t: "2026-12-16T03:11:00Z", by: "x", kind: "leg", leg: "b-x", state: "now", text: "rename the parts of src/x.txt" },
        { t: "2026-12-16T04:48:00Z", by: "x", kind: "note", leg: "b-x", text: "found: src/x.txt line 20 is the new name\nsecond line" },
        { t: "2026-12-16T05:00:00Z", by: "x", kind: "note", leg: "b-x", text: "found: nothing about that file" },
        { t: "2026-12-16T05:01:00Z", by: "x", kind: "note", leg: "b-y", text: `${"x".repeat(170)} src/x.txt` },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n");
      const w = await run(env, ["who"], WT2);
      const at = w.stdout.split("\n"), i = at.findIndex((l) => l.startsWith("src/x.txt ") && l.includes("conflicts with gamma/wtm"));
      expect(i).toBeGreaterThan(-1);
      expect(at.slice(i + 1, i + 4)).toEqual([
        expect.stringMatching(new RegExp(`^  gamma/wtm \\(lead \\S+, live\\), 12-16 05:01 note on b-y: x{160}…$`)),
        expect.stringMatching(/^  gamma\/wtm \(lead \S+, live\), 12-16 04:48 note on b-x: found: src\/x\.txt line 20 is the new name second line$/),
        expect.stringMatching(/^  gamma\/wtm \(lead \S+, live\), 12-16 03:11 leg b-x: rename the parts of src\/x\.txt$/),
      ]);
      expect(at[i + 4] ?? "").not.toMatch(/^  gamma\/wtm/);
      // the other side: gamma/two's record names nothing
      const w1 = await run(env, ["who", "src/x.txt"], WT);
      expect(w1.stdout).toContain("src/x.txt: src/x.txt conflicts with gamma/two at your lines 20 (git merge-tree, commits only).\n  gamma/two (lead twolead, live): no note or leg names src/x.txt.\n");
    });

    test(`${name}: lookback: the full path only; claim prints it once a conflict, also when two paths cover it; the first 5 conflicts only`, async () => {
      const six = [1, 2, 3, 4, 5, 6], at20 = (who: string): Record<string, string> => Object.fromEntries(six.map((n) => [`src/f${n}.txt`, lines(40, (i) => (i === 20 ? `${who}20` : `l${i}`))]));
      const env = await two(run, Object.fromEntries(six.map((n) => [`src/f${n}.txt`, lines(40)])));
      commit(WT, at20("wtm"));
      commit(WT2, at20("two"));
      appendFileSync(join(ROOT, "ledgers", "gamma", "wtm.jsonl"), [
        { t: "2026-12-16T03:09:00Z", by: "x", kind: "note", leg: "b-x", text: "found: src/f1.txt.bak, lib/src/f1.txt and src/f1.txtx" },
        { t: "2026-12-16T03:10:00Z", by: "x", kind: "note", leg: "b-x", text: "found: src/f2.txt: line 20." },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n");
      const c = await run(env, ["claim", K2, `${WT2}/src`, `${WT2}/src/f2.txt`], WT2);
      expect(c.code).toBe(0);
      const out = c.stdout.split("\n"), i = out.indexOf("src: src/f1.txt conflicts with gamma/wtm at your lines 20 (git merge-tree, commits only).");
      expect(i).toBeGreaterThan(-1);
      expect(out[i + 1]).toMatch(/^  gamma\/wtm \(lead \S+, live\): no note or leg names src\/f1\.txt\.$/);
      expect(out.filter((l) => /^  gamma\/wtm \(lead \S+, live\), 12-16 03:10 note on b-x: found: src\/f2\.txt: line 20\.$/.test(l))).toHaveLength(1);
      expect(out.filter((l) => l.startsWith("  gamma/wtm "))).toHaveLength(5);
      expect(out.filter((l) => l === "  (lookback for the first 5 conflicts only)")).toHaveLength(1);
      const j = out.indexOf("src/f2.txt: src/f2.txt conflicts with gamma/wtm at your lines 20 (git merge-tree, commits only).");
      expect(j).toBeGreaterThan(i);
      expect(out[j + 1] ?? "").not.toMatch(/^  /);
    });

    test(`${name}: lookback: a ledger that cannot be read says so, not that it names nothing`, async () => {
      const env = await two(run, { "src/x.txt": lines(40) });
      commit(WT, { "src/x.txt": lines(40, (i) => (i === 20 ? "wtm20" : `l${i}`)) });
      commit(WT2, { "src/x.txt": lines(40, (i) => (i === 20 ? "two20" : `l${i}`)) });
      appendFileSync(join(ROOT, "ledgers", "gamma", "two.jsonl"), "not json\n");
      const w = await run(env, ["who", "src/x.txt"], WT);
      expect(w.stdout).toContain("src/x.txt: src/x.txt conflicts with gamma/two at your lines 20 (git merge-tree, commits only).\n  gamma/two (lead twolead, live): its ledger cannot be read.\n");
    });

    test(`${name}: a stale branch that conflicts with origin/main is not blamed on the pair; it is told to rebase`, async () => {
      const env = await two(run, { "src/x.txt": lines(40) });
      // wtm changed line 7 from the old main; main changed it since; two starts from the new main and changes it again
      commit(WT, { "src/x.txt": lines(40, (i) => (i === 7 ? "wtm7" : `l${i}`)) });
      commit(G, { "src/x.txt": lines(40, (i) => (i === 7 ? "main7" : `l${i}`)) }, "main"); git(G, "push", "-q", "origin", "main"); git(G, "fetch", "-q", "origin");
      git(WT2, "reset", "-q", "--hard", "origin/main");
      commit(WT2, { "src/x.txt": lines(40, (i) => (i === 7 ? "two7" : `l${i}`)) });
      const w = await run(env, ["who"], WT2);
      expect(w.stdout).not.toContain("conflicts with");
      const w1 = await run(env, ["who"], WT);
      expect(w1.stdout.split("\n").filter((l) => l.includes("conflicts with"))).toEqual(["src/x.txt                                        conflicts with origin/main at your lines 7 (git merge-tree, commits only). Rebase."]);
    });

    test(`${name}: a conflict with origin/main says Rebase, and is not blamed on the pair; the main folder runs no merge`, async () => {
      const env = await two(run, { "src/x.txt": lines(40) });
      commit(WT, { "src/x.txt": lines(40, (i) => (i === 7 ? "wtm7" : `l${i}`)) });
      commit(WT2, { "src/x.txt": lines(40, (i) => (i === 7 ? "two7" : `l${i}`)) });
      commit(G, { "src/x.txt": lines(40, (i) => (i === 7 ? "main7" : `l${i}`)) }, "main"); git(G, "push", "-q", "origin", "main"); git(G, "fetch", "-q", "origin");
      const w = await run(env, ["who"], WT2);
      const mine = w.stdout.split("\n").filter((l) => l.includes("conflicts with"));
      expect(mine).toEqual(["src/x.txt                                        conflicts with origin/main at your lines 7 (git merge-tree, commits only). Rebase."]);
      const m = await run(env, ["who"], G);
      expect(m.stdout).not.toContain("conflicts with");
    });
  }
  test("both cores print the same bytes for who, who <path> and claim on one world", async () => {
    const [, bin] = runners[0], [, core] = runners[1];
    const env = await two(bin, { "src/x.txt": lines(40), "src/gone.txt": "a\n" });
    commit(WT, { "src/x.txt": "top\n" + lines(40, (i) => (i === 20 ? "wtm20" : `l${i}`)), "src/gone.txt": null });
    commit(WT2, { "src/x.txt": lines(40, (i) => (i === 20 ? "two20" : `l${i}`)), "src/gone.txt": "b\n" });
    for (const [argv, cwd] of [[["who"], WT2], [["who", "src"], WT], [["who"], G]] as const) {
      const a = await bin(env, [...argv], cwd), b = await core(env, [...argv], cwd);
      expect(b.stdout).toBe(a.stdout);
      expect(b.stderr).toBe(a.stderr);
    }
    expect((await bin(env, ["who"], WT2)).stdout).toContain("conflicts with gamma/wtm");
  });
});
