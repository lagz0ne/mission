// The branch of a mission in the worktree a start gives its lead (shared/branch.ts), with real git: a bare origin, the clone with the
// worktree, and another machine's clone that pushes.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    expect(branchSays(r, at()).stop).toContain("files there that are not committed are in the way (1 file)");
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

  test("another worktree has the branch: its folder is named with the command that frees it; the numbered branch goes", () => {
    const other = join(root, "beside", "worktrees", "b2", "m-x");
    git(repo, "worktree", "add", "-q", "-b", "m-x", other, "origin/main"); taken();
    const r = sync();
    expect(r).toMatchObject({ on: "m-x-1", did: "other", at: other, gone: "no" });
    expect(git(repo, "branch", "--list", "m-x-1")).toBe("");
    const { stop } = branchSays(r, at());
    expect(stop).toContain(`m-x is taken: ${other} has it, so Paseo made m-x-1. That worktree is gone again.`);
    expect(branchSays(r, { ...at(), stays: "no route" }).stop).toContain(`That worktree, ${wt}, could not be taken away (no route): archive it.`);
    expect(stop).toContain(`paseo worktree archive ${other} --cwd ${repo} --home ${join(root, "beside")}, then: mission start p/x`);
  });

  test("the main folder of the clone has it", () => {
    git(repo, "checkout", "-q", "-b", "m-x"); taken();
    const r = sync("name");
    expect(r).toMatchObject({ did: "other", at: repo, gone: "main" });
    expect(branchSays(r, at()).stop).toContain(`git -C ${repo} switch main`);
  });

  test("a locked worktree whose folder is gone has it", () => {
    const other = join(root, "elsewhere");
    git(repo, "worktree", "add", "-q", "-b", "m-x", other, "origin/main"); git(repo, "worktree", "lock", other); rmSync(other, { recursive: true }); taken();
    const r = sync();
    expect(r).toMatchObject({ did: "other", at: other, gone: "yes" });
    // the command that it names frees the branch
    const cmd = freeBranch({ at: r.at, repo, gone: r.gone }).split("Free the branch: ")[1] ?? "";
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
