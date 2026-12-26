// The branch of a mission in the worktree a start gives its lead (shared/branch.ts), with real git: a bare origin, the clone with the
// worktree, and another machine's clone that pushes.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BRANCH_SYNC, branchNow, branchSays, freeBranch, notOurs, ownerOf, unseen } from "../shared/branch.ts";
import { farTrees } from "../shared/far-lead.ts";

const TOP = realpathSync(mkdtempSync(join(tmpdir(), "mission-branch-")));
afterAll(() => rmSync(TOP, { recursive: true, force: true }));
let n = 0, root = "", repo = "", far = "", wt = "";
const git = (dir: string, ...a: string[]): string => {
  const g = spawnSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@invalid", ...a], { encoding: "utf8" });
  if (g.status !== 0) throw new Error(`git ${a.join(" ")}: ${g.stderr}`);
  return g.stdout.trim();
};
const commit = (dir: string, file: string, text = file): string => { writeFileSync(join(dir, file), text + "\n"); git(dir, "add", file); git(dir, "commit", "-q", "-m", file); return git(dir, "rev-parse", "HEAD"); };
const sync = (how: "made" | "there" | "name" = "made", dir = wt) => {
  const r = spawnSync("sh", ["-c", BRANCH_SYNC, "sh", "m-x", how], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@invalid", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@invalid" } });
  return branchNow(r.stdout + r.stderr);
};
const at = (dir = wt) => ({ branch: "m-x", dir, repo, key: "p/x", made: true });
const head = (dir = wt): string => git(dir, "rev-parse", "HEAD");
beforeEach(() => {
  root = join(TOP, String(n++)); repo = join(root, "clone"); far = join(root, "far"); wt = join(root, "home", "worktrees", "a1", "m-x");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  spawnSync("git", ["clone", "-q", join(root, "origin.git"), repo]);
  git(repo, "checkout", "-q", "-B", "main"); commit(repo, "first"); git(repo, "push", "-q", "origin", "main");
  spawnSync("git", ["clone", "-q", join(root, "origin.git"), far]);
  git(far, "checkout", "-q", "-b", "m-x", "origin/main");
});
const tree2 = (): void => { git(repo, "worktree", "remove", "-f", wt); git(repo, "branch", "-D", "m-x"); tree(); };
const tree = (from = "origin/main"): void => { git(repo, "worktree", "add", "-q", "-b", "m-x", wt, from); };

describe("the branch of a mission, in the worktree of its new lead", () => {
  test("origin has work of another machine: the worktree goes to that commit, and it is said", () => {
    tree(); commit(far, "a"); const sha = commit(far, "b"); git(far, "push", "-q", "origin", "m-x");
    const r = sync("there");
    expect(r).toMatchObject({ on: "m-x", origin: "yes", tip: sha, did: "moved", own: 0, more: 2, dirty: 0 });
    expect(head()).toBe(sha);
    expect(branchSays(r, at())).toEqual({ stop: "", say: `m-x is at origin's ${sha.slice(0, 8)} now: 2 commits that this worktree did not have` });
  });

  test("the worktree is made from a newer main, with nothing of its own: it goes to origin's branch as well", () => {
    const sha = commit(far, "a"); git(far, "push", "-q", "origin", "m-x");
    commit(repo, "main2"); git(repo, "push", "-q", "origin", "main");
    tree();
    expect(sync()).toMatchObject({ did: "moved", own: 0 });
    expect(head()).toBe(sha);
  });

  test("origin has no such branch: the worktree stays, and nothing is said", () => {
    tree(); const was = head(), r = sync();
    expect(r).toMatchObject({ origin: "none", tip: "-", did: "none", own: 0 });
    expect(head()).toBe(was);
    expect(branchSays(r, at())).toEqual({ stop: "", say: "" });
  });

  test("the worktree is further than origin: it goes on, and what is not at origin is named in one line", () => {
    const sha = commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); git(repo, "fetch", "-q");
    tree("origin/m-x"); const mine = commit(wt, "mine"); writeFileSync(join(wt, "loose"), "x");
    const r = sync("there");
    expect(r).toMatchObject({ did: "has", tip: sha, own: 1, dirty: 1 });
    expect(head()).toBe(mine);
    expect(branchSays(r, at())).toEqual({ stop: "", say: `m-x: only in ${wt}, not at origin: 1 commit and 1 uncommitted file` });
  });

  test("both have work of their own: the start stops, nothing is moved, and both sides are named", () => {
    const sha = commit(far, "a"); git(far, "push", "-q", "origin", "m-x");
    tree(); const mine = commit(wt, "mine"), r = sync("there");
    expect(r).toMatchObject({ did: "split", own: 1, more: 1 });
    expect(head()).toBe(mine);
    const { stop } = branchSays(r, at());
    expect(stop).toContain(`m-x went two ways: ${wt} has 1 commit that origin does not have, and origin's m-x (${sha.slice(0, 8)}) has 1 commit`);
    expect(stop).toContain("git merge origin/m-x");
    expect(stop).toEndWith("then: mission start p/x");
    expect(branchSays(r, { ...at(), host: "b" }).stop).toEndWith("then: mission start p/x --host b");
  });

  test("a file that is not committed is in the way: the start stops and the file stays", () => {
    commit(far, "a", "theirs"); git(far, "push", "-q", "origin", "m-x");
    tree(); writeFileSync(join(wt, "a"), "mine");
    const r = sync("there"), was = head();
    expect(r).toMatchObject({ did: "blocked", dirty: 1, more: 1 });
    expect(head()).toBe(was);
    expect(readFileSync(join(wt, "a"), "utf8")).toBe("mine");
    expect(branchSays(r, at()).stop).toContain("files there that are not committed are in the way (a, not in git)");
  });

  test("an ignored file where origin has one is in the way too: git itself would write over it", () => {
    writeFileSync(join(repo, ".gitignore"), "keep*\n"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "ignore"); git(repo, "push", "-q", "origin", "main");
    git(far, "pull", "-q", "origin", "main");
    for (const [i, name] of ["keep.env", "keep dir/é.env"].entries()) {
      if (i === 1) git(far, "reset", "-q", "--hard", "HEAD~1");
      spawnSync("mkdir", ["-p", join(far, "keep dir")]); writeFileSync(join(far, name), "theirs\n"); git(far, "add", "-f", name); git(far, "commit", "-q", "-m", name); git(far, "push", "-q", "-f", "origin", "m-x");
      // at main as it is, and one commit further, where the branch does not simply go forward
      for (const further of [false, true]) {
        if (further) { commit(repo, "more" + i); git(repo, "push", "-q", "origin", "main"); }
        git(repo, "fetch", "-q"); tree();
        const mine = i === 1 ? join(wt, "keep dir") : join(wt, name);  // the second: a file where origin has a folder
        writeFileSync(mine, "mine"); const was = head(), r = sync("there");
        expect(r).toMatchObject({ did: "blocked", dirty: 0, at: i === 1 ? "keep dir" : name });
        expect(head()).toBe(was);
        expect(readFileSync(mine, "utf8")).toBe("mine");
        expect(branchSays(r, at()).stop).toContain(`(${r.at}, not in git). Commit them or take them away`);
        git(repo, "worktree", "remove", "-f", wt); git(repo, "branch", "-D", "m-x");
      }
    }
  });

  test("main came on top would write over an ignored file: it waits, and the file stays", () => {
    writeFileSync(join(repo, ".gitignore"), "keep*\n"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "ignore"); git(repo, "push", "-q", "origin", "main");
    git(far, "pull", "-q", "origin", "main"); commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); git(repo, "fetch", "-q"); tree("origin/m-x");
    commit(repo, "a"); writeFileSync(join(repo, "keep.env"), "theirs"); git(repo, "add", "-f", "keep.env"); git(repo, "commit", "-q", "-m", "keep"); git(repo, "push", "-q", "origin", "main");
    writeFileSync(join(wt, "keep.env"), "mine");
    expect(sync("there")).toMatchObject({ did: "has", own: 0 });
    expect(readFileSync(join(wt, "keep.env"), "utf8")).toBe("mine");
  });

  test("git gives no answer about the commits: nothing is moved, and the start stops", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x");
    tree(); let mine = "";
    // a git that fails to count, as one does with a broken object
    const bin = join(root, "bin"), real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim(); spawnSync("mkdir", ["-p", bin]);
    commit(wt, "gone"); git(wt, "revert", "--no-edit", "HEAD"); mine = head();
    const why = "fatal: a broken object";
    for (const word of ["rev-list", "status", "merge-tree", "merge-base", "diff", "rev-parse"]) {
      writeFileSync(join(bin, "git"), `#!/bin/sh\n[ "$1" = ${word} ] && { echo "${why}" >&2; exit 128; }\nexec ${real} "$@"\n`); spawnSync("chmod", ["+x", join(bin, "git")]);
      const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
      let r; try { r = sync("there"); } finally { process.env.PATH = was; }
      expect(r).toMatchObject({ did: "error" });
      if (word !== "rev-parse") expect(branchSays(r, at()).stop).toBe(`git gives no answer about m-x in ${wt}: git ${word}: ${why}. Look there, then: mission start p/x`);
      expect(head()).toBe(mine);
    }
  });

  test("a commit that was taken back here is on no branch after the move: it has a ref of its own, and that is said", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x");
    tree(); const mine = commit(wt, "mine"); git(wt, "revert", "--no-edit", "HEAD"); const was = head(), r = sync("there"), ref = `refs/mission/kept/m-x/${was}`;
    expect(r).toMatchObject({ did: "moved", kept: ref }); expect(git(repo, "rev-parse", ref)).toBe(was); expect(git(repo, "merge-base", ref, mine)).toBe(mine);
    expect(branchSays(r, at()).say).toEndWith(`. Commits that no other branch has are kept: ${ref}`);
    // with nothing lost the ref is there too, and nothing is said of it
    tree2(); const old = head(), s = sync("there"); expect(s).toMatchObject({ did: "moved", kept: "-" }); expect(git(repo, "rev-parse", `refs/mission/kept/m-x/${old}`)).toBe(old);
  });

  test("the ref cannot be written: nothing moves", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); tree(); const was = head();
    mkdirSync(join(repo, ".git", "refs", "mission")); chmodSync(join(repo, ".git", "refs", "mission"), 0o500);
    const r = sync("there"); expect(r).toMatchObject({ did: "error" }); expect(r.at).toStartWith("git update-ref: "); expect(head()).toBe(was);
  });

  test("a merge, rebase, cherry-pick, revert or bisect that is open stays as it is; the start stops when origin has more", () => {
    const open: Record<string, () => void> = {
      merge: () => { git(wt, "merge", "-q", "--no-commit", "--no-ff", "side"); },
      rebase: () => { fails("rebase", "clash"); }, "cherry-pick": () => { fails("cherry-pick", "clash"); }, revert: () => { commit(wt, "z"); writeFileSync(join(wt, "z"), "other"); git(wt, "commit", "-qam", "z2"); fails("revert", "--no-edit", "HEAD~1"); },
      bisect: () => { git(wt, "bisect", "start", "HEAD", "HEAD~1"); },
    };
    const fails = (...a: string[]): void => { expect(() => git(wt, ...a)).toThrow(); };
    for (const [what, begin] of Object.entries(open)) for (const more of [false, true]) {
      git(repo, "worktree", "add", "-q", "-b", "m-x", wt, "origin/main"); git(repo, "branch", "side", "origin/main"); git(repo, "branch", "clash", "origin/main");
      for (const [b, f] of [["side", "s"], ["clash", "c"]] as const) { const d = join(root, b); git(repo, "worktree", "add", "-q", d, b); commit(d, f, b); git(repo, "worktree", "remove", d); }
      commit(wt, "c", "mine"); git(wt, "push", "-q", "-f", "origin", "m-x"); begin();
      if (more) { git(far, "fetch", "-q"); git(far, "reset", "-q", "--hard", "origin/m-x"); commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); }
      const state = (): string => [git(wt, "status"), git(wt, "rev-parse", "HEAD", "m-x"), git(wt, "diff", "HEAD")].join("\n").replace(/^Your branch.*$/m, ""), was = state(), r = sync("there"), { stop, say } = branchSays(r, at());
      expect([what, more, r.busy, r.did]).toEqual([what, more, what, more ? "busy" : "has"]); expect(state()).toBe(was);
      if (more) expect(stop).toContain(`that ${wt} does not have, and a ${what} is open there: nothing is changed. Finish or abort it, then: mission start p/x`); else expect(say).toContain(`a ${what} is open in ${wt}: it stays as it is`);
      git(repo, "worktree", "remove", "-f", "-f", wt); git(repo, "branch", "-D", "m-x", "side", "clash");
    }
  }, 60_000);

  test("a file that git was told not to look at: the move does not write over it", () => {
    writeFileSync(join(far, "first"), "theirs"); git(far, "commit", "-qam", "x"); git(far, "push", "-q", "origin", "m-x"); commit(repo, "main2"); git(repo, "push", "-q", "origin", "main");
    tree(); git(wt, "update-index", "--assume-unchanged", "first"); writeFileSync(join(wt, "first"), "mine"); const was = head();
    const r = sync("there"); expect(r).toMatchObject({ did: "error" }); expect(r.at).toContain("git reset: "); expect(readFileSync(join(wt, "first"), "utf8")).toBe("mine"); expect(head()).toBe(was);
  });

  test("a file that changes between the look and the move: the move itself does not write over it", () => {
    for (const further of [false, true]) {
      git(repo, "fetch", "-q"); git(far, "checkout", "-q", "-B", "m-x", "origin/main"); writeFileSync(join(far, "first"), "theirs" + further); git(far, "commit", "-qam", "x"); git(far, "push", "-q", "-f", "origin", "m-x"); if (further) { commit(repo, "main2"); git(repo, "push", "-q", "origin", "main"); }
      tree(); const was = head(), bin = join(root, "bin"), path = process.env.PATH; mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "git"), `#!/bin/sh\ncase $1 in reset | merge) echo mine >first ;; esac\nexec ${Bun.which("git")} "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${path}`; let r; try { r = sync("there"); } finally { process.env.PATH = path; }
      expect(r).toMatchObject({ did: "error" }); expect(r.at).toStartWith(further ? "git reset: " : "git merge: "); expect([head(), readFileSync(join(wt, "first"), "utf8")]).toEqual([was, "mine\n"]);
      git(repo, "worktree", "remove", "-f", wt); git(repo, "branch", "-D", "m-x");
    }
  });

  test("a file name that reads as a pattern is that file only: an ignored one is in the way of origin's and of main's", () => {
    git(repo, "checkout", "-q", "main"); writeFileSync(join(repo, ".git", "info", "exclude"), "fir\\[s\\]t\n");
    for (const main of [false, true]) {
      const from = main ? repo : far; writeFileSync(join(from, "fir[s]t"), "theirs"); git(from, "--literal-pathspecs", "add", "-f", "fir[s]t"); git(from, "commit", "-q", "-m", "pattern"); git(from, "push", "-q", "origin", main ? "main" : "m-x");
      if (main) { git(repo, "push", "-q", "origin", "--delete", "m-x"); tree("origin/main~1"); } else tree();
      writeFileSync(join(wt, "fir[s]t"), "mine"); const was = head(), r = sync("there");
      expect(r).toMatchObject(main ? { did: "none", main: "blocked" } : { did: "blocked", at: "fir[s]t" }); expect([head(), readFileSync(join(wt, "fir[s]t"), "utf8")]).toEqual([was, "mine"]);
      git(repo, "worktree", "remove", "-f", wt); git(repo, "branch", "-D", "m-x");
    }
  });

  test("an ignored file that comes between the look and the move: the move itself does not write over it", () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), "late\n"); commit(far, "late", "theirs"); git(far, "push", "-q", "origin", "m-x"); tree(); const was = head(), bin = join(root, "bin"), path = process.env.PATH; mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\n[ "$1" = merge ] && echo mine >late\nexec ${Bun.which("git")} "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${path}`; let r; try { r = sync("there"); } finally { process.env.PATH = path; }
    expect(r).toMatchObject({ did: "error" }); expect(r.at).toStartWith("git merge: "); expect([head(), readFileSync(join(wt, "late"), "utf8")]).toEqual([was, "mine\n"]);
  });

  test("a change that is staged and changed again is in the way: the index stays too", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); commit(repo, "main2"); git(repo, "push", "-q", "origin", "main");
    tree(); writeFileSync(join(wt, "first"), "staged"); git(wt, "add", "first"); writeFileSync(join(wt, "first"), "later"); const was = head();
    expect(sync("there")).toMatchObject({ did: "blocked", dirty: 1 }); expect([head(), git(wt, "show", ":first"), readFileSync(join(wt, "first"), "utf8")]).toEqual([was, "staged", "later"]);
  });

  test("origin's change was applied here and taken back: it is not here, and the start stops", () => {
    const sha = commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); tree(); git(wt, "fetch", "-q");
    commit(wt, "own"); git(wt, "cherry-pick", sha); expect(sync("there")).toMatchObject({ did: "has", own: 2 });
    git(wt, "revert", "--no-edit", "HEAD"); commit(wt, "more"); expect(sync("there")).toMatchObject({ did: "split" });
  });

  test("a clone of one branch gets main too, and a main that cannot come on top is said in one line", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); commit(repo, "a"); commit(repo, "handoff"); git(repo, "push", "-q", "origin", "main");
    const one = join(root, "one"); spawnSync("git", ["clone", "-q", "--single-branch", "-b", "m-x", join(root, "origin.git"), one]);
    writeFileSync(join(one, ".git", "info", "exclude"), "handoff\n"); writeFileSync(join(one, "handoff"), "mine");
    const r = sync("there", one); expect(r).toMatchObject({ did: "has", own: 0, main: "blocked" }); expect(readFileSync(join(one, "handoff"), "utf8")).toBe("mine");
    expect(branchSays(r, at()).say).toBe("main could not come on top of m-x: the lead merges it");
    rmSync(join(one, "handoff")); expect(sync("there", one)).toMatchObject({ did: "has", main: "no" }); expect(readFileSync(join(one, "handoff"), "utf8")).toBe("handoff\n");
  });

  test("a worktree with nothing of its own gets main as it is now", () => {
    tree(); const sha = commit(repo, "handoff"); git(repo, "push", "-q", "origin", "main"); const was = head();
    expect(sync("there")).toMatchObject({ did: "none", own: 0, main: "no", kept: "-" }); expect(head()).toBe(sha); expect(git(repo, "rev-parse", `refs/mission/kept/m-x/${was}`)).toBe(was);
  });

  test("a file that is not committed and not in the way: the branch moves and the file stays", () => {
    const sha = commit(far, "a"); git(far, "push", "-q", "origin", "m-x");
    tree(); writeFileSync(join(wt, "loose"), "mine");
    expect(sync("there")).toMatchObject({ did: "moved", dirty: 1 });
    expect(head()).toBe(sha);
    expect(readFileSync(join(wt, "loose"), "utf8")).toBe("mine");
  });

  test("the branch landed squashed and main went on: main comes on top, and a push still goes", () => {
    commit(far, "a"); commit(far, "b"); git(far, "push", "-q", "origin", "m-x");
    writeFileSync(join(repo, "a"), "a\n"); writeFileSync(join(repo, "b"), "b\n"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "a and b"); commit(repo, "handoff"); git(repo, "push", "-q", "origin", "main");
    tree("origin/main~2");
    const r = sync();
    expect(r).toMatchObject({ did: "moved", own: 0 });
    expect(existsSync(join(wt, "handoff"))).toBe(true);
    git(wt, "push", "-q", "origin", "m-x");
    // and again: what is there now is all at origin
    expect(sync("there")).toMatchObject({ did: "has", own: 0 });
  });

  test("the branch moves and then main comes on top: each of the two commits that were there has its ref", () => {
    commit(far, "a"); const sha = commit(far, "b"); git(far, "push", "-q", "origin", "m-x"); writeFileSync(join(repo, "a"), "a\n"); writeFileSync(join(repo, "b"), "b\n"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "a and b"); commit(repo, "handoff"); git(repo, "push", "-q", "origin", "main");
    tree("origin/main~2"); const was = head();
    expect(sync("there")).toMatchObject({ did: "moved", main: "no" }); expect(git(wt, "rev-parse", "HEAD^1", "HEAD^2")).toBe(sha + "\n" + git(repo, "rev-parse", "main"));
    for (const x of [was, sha]) expect(git(repo, "rev-parse", `refs/mission/kept/m-x/${x}`)).toBe(x);
  });

  test("the merge of main stops half way: it is taken back, and the worktree is as it was", () => {
    commit(far, "a"); const sha = commit(far, "b"); git(far, "push", "-q", "origin", "m-x"); writeFileSync(join(repo, "a"), "a\n"); writeFileSync(join(repo, "b"), "b\n"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "a and b"); commit(repo, "handoff"); git(repo, "push", "-q", "origin", "main");
    git(repo, "fetch", "-q"); tree("origin/m-x"); writeFileSync(join(repo, ".git", "hooks", "prepare-commit-msg"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const files = (): string => [git(wt, "status", "--porcelain"), git(wt, "ls-files", "-s"), git(wt, "rev-parse", "HEAD", "m-x")].join("\n"), was = files(), r = sync("there");
    expect(r).toMatchObject({ did: "has", main: "blocked" }); expect(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"))).toBe(false); expect([files(), existsSync(join(wt, "handoff")), head()]).toEqual([was, false, sha]);
  });

  test("the squashed branch is not pushed after its merge with main, and main went on again: still nothing of its own", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x");
    commit(repo, "a"); commit(repo, "two"); git(repo, "push", "-q", "origin", "main");
    tree("origin/main~2"); sync();
    commit(repo, "three"); git(repo, "push", "-q", "origin", "main");
    expect(sync("there")).toMatchObject({ did: "has", own: 0 });
    expect(existsSync(join(wt, "three"))).toBe(true);
  });

  test("origin does not answer: the copy from before counts, and that is said", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); git(repo, "fetch", "-q"); tree();
    git(repo, "remote", "set-url", "origin", join(root, "not-there.git"));
    const r = sync();
    expect(r).toMatchObject({ origin: "old", did: "moved" });
    expect(branchSays(r, at()).say).toStartWith("origin does not answer: m-x is as the last fetch left it");
  });

  test("a clone with no remote goes on without a word", () => {
    tree(); git(repo, "remote", "remove", "origin"); commit(wt, "mine");
    const r = sync();
    expect(r.origin).toBe("no-remote");
    expect(branchSays(r, at())).toEqual({ stop: "", say: "" });
  });
});

describe("a worktree that came back on another name", () => {
  const taken = (): void => { git(repo, "worktree", "add", "-q", "-b", "m-x-1", wt, "m-x"); };

  test("the numbered branch has commits that no other branch has: they are kept, and that is said", () => {
    const other = join(root, "beside", "worktrees", "b2", "m-x");
    git(repo, "worktree", "add", "-q", "-b", "m-x", other, "origin/main"); taken(); const sha = commit(wt, "old work");
    const r = sync();
    expect(r).toMatchObject({ on: "m-x-1", did: "other", own: 1 });
    expect(git(repo, "rev-parse", `refs/mission/kept/m-x-1/${sha}`)).toBe(sha); expect(git(repo, "branch", "--list", "m-x-1")).toBe("");
    expect(branchSays(r, at()).stop).toContain(`That worktree is gone again. Commits that no other branch has are kept: refs/mission/kept/m-x-1/${sha}. Push what counts there`);
  });

  test("a commit comes on the numbered branch after the look: the branch stays, and the start stops with git's words", () => {
    git(repo, "branch", "m-x", "origin/main"); taken(); const was = head(), bin = join(root, "bin"), path = process.env.PATH, real = Bun.which("git"); mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\n[ "$1" = checkout ] && ${real} commit -q --allow-empty -m between\nexec ${real} "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${path}`; let r; try { r = sync(); } finally { process.env.PATH = path; }
    expect(git(repo, "log", "-1", "--format=%s", "m-x-1")).toBe("between"); expect(git(repo, "rev-parse", "m-x-1^")).toBe(was);
    expect(r).toMatchObject({ on: "m-x-1", did: "error" }); expect(r.at).toStartWith("git update-ref: "); expect(branchSays(r, at()).stop).toContain("Look there, then: mission start p/x");
  });

  test("another worktree has the branch: its folder is named with the command that frees it; the numbered branch goes", () => {
    const other = join(root, "beside", "worktrees", "b2", "m-x");
    git(repo, "worktree", "add", "-q", "-b", "m-x", other, "origin/main"); taken();
    const r = sync();
    expect(r).toMatchObject({ on: "m-x-1", did: "other", at: other, gone: "no" });
    expect(git(repo, "branch", "--list", "m-x-1")).toBe("");
    const { stop } = branchSays(r, at());
    expect(stop).toContain(`m-x is taken: ${other} has it, so Paseo made m-x-1. That worktree is gone again.`);
    expect(branchSays(r, { ...at(), stays: "no route" }).stop).toContain(`That worktree, ${wt}, could not be taken away (no route): archive it.`);
    expect(stop).toContain(`paseo worktree archive '${other}' --cwd '${repo}' --home '${join(root, "beside")}', then: mission start p/x`);
  });

  test("the main folder of the clone has it", () => {
    git(repo, "checkout", "-q", "-b", "m-x"); taken();
    const r = sync("name");
    expect(r).toMatchObject({ did: "other", at: repo, gone: "main" });
    expect(branchSays(r, at()).stop).toContain(`git -C '${repo}' switch main`);
  });

  test("a locked worktree whose folder is gone has it", () => {
    const other = join(root, "elsewhere");
    git(repo, "worktree", "add", "-q", "-b", "m-x", other, "origin/main"); git(repo, "worktree", "lock", other); rmSync(other, { recursive: true }); taken();
    const r = sync();
    expect(r).toMatchObject({ did: "other", at: other, gone: "yes" });
    // the command that it names frees the branch
    const cmd = freeBranch({ at: r.at, repo, gone: r.gone }).split("gone for good: ")[1] ?? ""; expect(cmd).not.toContain("-f");
    expect(spawnSync("sh", ["-c", cmd]).status).toBe(0);
    expect(git(repo, "worktree", "list")).not.toContain(other);
  });

  test("the name is free again by now: nobody is named", () => {
    git(repo, "branch", "m-x", "origin/main"); taken();
    expect(sync()).toMatchObject({ did: "other", at: "", gone: "no" });
  });

  test("a worktree from before on another branch stays as it is, and it is said", () => {
    git(repo, "branch", "m-x", "origin/main"); taken();
    const r = sync("there");
    expect(r).toMatchObject({ did: "other", on: "m-x-1" });
    expect(git(repo, "branch", "--list", "m-x-1")).not.toBe("");
    expect(branchSays(r, { ...at(), made: false })).toEqual({ stop: "", say: `The worktree ${wt} is on m-x-1, not on m-x. It stays as it is` });
  });

  test("name looks at the name only: a migrate moves the branch itself", () => {
    commit(far, "a"); git(far, "push", "-q", "origin", "m-x"); tree();
    const was = head();
    expect(sync("name")).toMatchObject({ on: "m-x", did: "none", own: 0 });
    expect(head()).toBe(was);
  });
});

test("an answer that does not read is an error with its last line; one nobody could look at says nothing", () => {
  expect(() => branchNow("sh: git: not found\n")).toThrow("sh: git: not found");
  expect(() => branchNow("")).toThrow("no answer");
  expect(branchSays(unseen("m-x"), at())).toEqual({ stop: "", say: "" });
});

test("whose a worktree on m-<slug> is: by its path first, then by what the ledger and the workspaces say", () => {
  const o = (x: Partial<Parameters<typeof ownerOf>[0]>) => ownerOf({ dir: "/n/worktrees/a1/m-x", home: "/own", beside: "", mine: false, names: [], ...x });
  // of the other Paseo of this machine, whatever is known of it
  expect(o({ beside: "/n" })).toBe("");
  expect(o({ beside: "/n", mine: true, names: ["", "sm"] })).toBe("sm");
  // of a host that is a third Paseo here: only when something says so, and this one has no workspace there
  expect(o({ names: ["sm"] })).toBe("sm");
  expect(o({ names: [""] })).toBe("");
  expect(o({ names: ["sm"], mine: true })).toBeNull();
  expect(o({})).toBeNull();
  // in this Paseo's home, or in no Paseo's: a host on another machine can have the very same path
  expect(o({ dir: "/own/worktrees/a1/m-x", beside: "/n", names: ["sm"] })).toBeNull();
  expect(o({ dir: "/n/proj.worktrees/m-x", names: ["sm"] })).toBeNull();
  const words = { branch: "m-x", dir: "/n/worktrees/a1/m-x", repo: "/r", key: "p/x" };
  expect(notOurs({ ...words, host: "" })).toStartWith("m-x is taken: the worktree /n/worktrees/a1/m-x of the other Paseo of this machine has it, on this same clone.");
});

test("the ledger names the worktrees on other hosts", () => {
  const step = (text: string) => ({ stream: "-", kind: "step", text });
  expect(farTrees([step("host: here"), step("host: b (worktree /h/worktrees/a b/m-x there; gen 2)"), step("host: c (main folder /h/x there; gen 3)"), { stream: "s1", kind: "step", text: "host: d (worktree /q there; gen 1)" }])).toEqual([{ name: "b", dir: "/h/worktrees/a b/m-x" }]);});
