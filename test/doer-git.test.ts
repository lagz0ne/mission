// The git folder of a doer's box (server/doer-git.ts), with the real git and bwrap: what the doer does with git changes nothing outside but
// its own branch, whole, whatever anybody commits meanwhile. A machine that makes no box skips these: there no such doer runs.
import { afterEach, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxAt, boxedCheck, boxTmp, BWRAP_ENV, endTmp } from "../server/doer-box.ts";
import { layerOf, MOST, sweep } from "../server/doer-git.ts";
import { runCheckProcess } from "../server/core/check.ts";

const roots: string[] = [], tmps: string[] = [];
afterEach(() => { for (const t of tmps.splice(0)) endTmp(t); for (const r of roots.splice(0)) { spawnSync("chmod", ["-R", "u+rwx", r]); rmSync(r, { recursive: true, force: true }); } });
const boxes = spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"], { env: BWRAP_ENV }).status === 0, inBox = boxes ? test : test.skip;
const g = (d: string, ...a: string[]): string => execFileSync("git", ["-C", d, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const said = (d: string, ...a: string[]): string => { const p = spawnSync("git", ["-C", d, ...a], { encoding: "utf8" }); return (p.stdout + p.stderr).trim(); };
let n = 0;
const commit = (d: string, words = "outside"): string => { writeFileSync(join(d, "o" + ++n), words); g(d, "add", "-A"); g(d, "commit", "-qm", words); return g(d, "rev-parse", "HEAD"); };

/** A repository with a remote, a stash, notes, two more worktrees (one with a staged file that nothing else holds), and the doer's worktree "mine". */
function world(packed = true) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "doer-git-"))), repo = join(home, "repo"), up = join(home, "up", "up.git"), tree = join(home, "mine"), theirs = join(home, "theirs"), lone = join(home, "lone"), layers = join(home, "layers");
  roots.push(home);
  mkdirSync(repo); g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.name", "t"); g(repo, "config", "user.email", "t@example.invalid");
  const c = (d: string, f: string, s: string): void => { writeFileSync(join(d, f), s); g(d, "add", f); g(d, "commit", "-qm", s); };
  for (const x of ["1", "2", "3"]) c(repo, "a", x);
  g(repo, "tag", "v1"); g(repo, "branch", "packed"); if (packed) g(repo, "pack-refs", "--all"); g(repo, "branch", "loose");
  g(home, "clone", "-q", "--bare", repo, up); g(repo, "remote", "add", "origin", up); g(repo, "fetch", "-q", "origin");
  writeFileSync(join(repo, "a"), "stash"); g(repo, "stash", "-q"); g(repo, "notes", "add", "-m", "note", "main");
  g(repo, "worktree", "add", "-q", tree, "-b", "mine"); g(repo, "worktree", "add", "-q", theirs, "-b", "theirs"); g(repo, "worktree", "add", "-q", "--detach", lone);
  c(theirs, "t", "t1"); c(lone, "l", "only here"); writeFileSync(join(theirs, "staged"), "staged only"); g(theirs, "add", "staged");
  // old enough for git to clean them up
  spawnSync("find", [join(repo, ".git", "worktrees"), join(repo, ".git", "objects"), "-type", "f", "-exec", "touch", "-d", "2025-01-01", "{}", "+"]);
  const open = (at = tree) => {
    const tmp = boxTmp(), box = boxAt(at, { read: [join(home, "up")] }, tmp, [], home), layer = layerOf(box.at, layers, box.args);
    tmps.push(tmp);
    const start = (cmd: string) => { const p = spawn("flock", ["-F", layer.lock, "bwrap", ...box.args(layer.args()), "--", "bash", "-c", cmd], { env: BWRAP_ENV }); let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; }); return { p, end: new Promise<{ status: number | null; out: string }>((ok) => p.on("close", (status) => ok({ status, out: out.trim() }))) }; };
    /** one command as the guard runs it; meanwhile: what happens outside while it runs */
    const run = async (cmd: string, meanwhile?: () => void) => { await layer.before(); const x = start(cmd); if (meanwhile) { await Bun.sleep(400); meanwhile(); } const r = await x.end; return { ...r, say: await layer.after() }; };
    return { layer, box, start, run };
  };
  /** all that is not the doer's; own: with its branch as well */
  const seen = (own = false) => ({ refs: g(repo, "for-each-ref", "--format=%(refname) %(objectname:short)").split("\n").filter((l) => own || !/^refs\/heads\/(mine|new)\b/.test(l)), trees: g(repo, "worktree", "list", "--porcelain").split("\n\n").filter((t) => own || !t.includes("/mine\n")), fsck: said(repo, "fsck", "--full", "--no-dangling"),
    heads: [repo, theirs, lone].map((d) => said(d, "status", "--porcelain=v2", "--branch")), staged: g(theirs, "show", ":staged"), logs: ["main", "theirs", "stash"].map((b) => g(repo, "reflog", "show", b)), config: readFileSync(join(repo, ".git", "config"), "utf8"), stash: g(repo, "stash", "list"), notes: g(repo, "notes", "list"),
    hooks: readdirSync(join(repo, ".git", "hooks")), files: readdirSync(join(repo, ".git")).filter((f) => !/^(index|packed-refs|COMMIT_EDITMSG)$/.test(f)).sort() });
  const tip = (b = "mine"): string => g(repo, "log", "-1", "--format=%s", b);
  return { home, repo, up, tree, theirs, lone, layers, open, seen, tip };
}

const CMDS: Record<string, string> = {
  "pack-refs": "git pack-refs --all", gc: "git gc -q", "gc now": "git gc -q --prune=now --no-cruft", "delete loose": "git branch -D loose", "delete packed": "git branch -D packed", "rename main": "git branch -m main trunk", "rename theirs": "git branch -m theirs ours",
  "delete theirs": "git worktree prune; git branch -D theirs", "force theirs": "git branch -f theirs v1", "forced over theirs": "git update-ref refs/heads/theirs v1", "prune then git prune": "git worktree prune; git reflog expire --expire=now --all; git prune --expire=now", "prune then repack": "git worktree prune; git repack -adq; git prune-packed",
  "worktree add": "git worktree add -q /tmp/w -b fresh && cd /tmp/w && echo 1 > z && git add z && git commit -qm z", "a worktree that fails": "git worktree add -b topic-two /proc/x", "worktree remove own": "git worktree remove --force .", "worktree remove theirs": "git worktree remove --force ../theirs", "worktree move": "git worktree move . /tmp/moved",
  "fetch depth": "git fetch -q --depth 1 file://$UP main:refs/heads/shallowed", "make shallow": "git fetch -q --depth 1 origin", fetch: "git fetch -q origin", "stash and pop": "echo s >> a; git stash -q; git stash pop -q; git checkout -q a", "stash drop all": "git stash clear", notes: "git notes add -f -m other; git notes remove",
  "commit-graph": "git commit-graph write --reachable", maintenance: "git maintenance run --task=gc --task=commit-graph --task=loose-objects --task=incremental-repack --task=pack-refs", "remote rename": "git remote rename origin other", "remote remove": "git remote remove origin", "checkout track": "git checkout -q -b up1 --track origin/main; git checkout -q mine",
  "refs migrate": "git refs migrate --ref-format=reftable", tags: "git tag t2; git tag -d v1", "update-ref stdin": "printf 'create refs/heads/q1 HEAD\\ndelete refs/heads/packed\\n' | git update-ref --stdin", bisect: "git bisect start -q HEAD v1~2; git bisect reset -q", replace: "git replace --graft HEAD", sparse: "git sparse-checkout set x; git sparse-checkout disable",
  config: "git config core.hooksPath x; git config user.name other", hooks: "d=$(git rev-parse --git-common-dir); printf '#!/bin/sh\\ntouch /tmp/ran\\n' > $d/hooks/post-commit; chmod +x $d/hooks/post-commit", "filter others": "FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter 'cat; echo more' -- main theirs", "write anywhere": "d=$(git rev-parse --git-common-dir); echo x > $d/x; rm -rf $d/refs $d/logs; echo x > $d/packed-refs" };

for (const packed of [true, false]) inBox(`nothing that git changes in the box changes a thing outside, nor half of it (${packed ? "with" : "without"} packed-refs)`, async () => {
  const w = world(packed), before = w.seen(true);
  for (const [name, cmd] of Object.entries(CMDS)) {
    const d = w.open(), r = await d.run("UP=" + w.up + "; " + cmd);
    expect([name, r.say, w.seen(true)]).toEqual([name, name === "write anywhere" ? expect.stringContaining("not outside yet") : "", before]);
    // each from a fresh layer
    rmSync(join(w.repo, ".git", "worktrees", "mine", "mission-layer")); sweep(w.layers);
  }
  expect(readdirSync(w.layers)).toEqual([]);
}, 120_000);

inBox("somebody commits outside while the doer cleans up: the commit and its objects stay, with and without reflogs", async () => {
  const w = world(), d = w.open(), clean = "git branch >/dev/null; sleep 1; git worktree prune; git reflog expire --all --expire=now; git gc -q --prune=now; git prune --expire=now";
  g(w.repo, "config", "core.logAllRefUpdates", "false");
  const late = join(w.home, "late");
  g(w.repo, "worktree", "add", "-q", "-b", "late", late);
  let sha = "";
  const r = await d.run(clean, () => { commit(w.theirs); sha = commit(late); });
  expect([r.status, r.say, g(w.repo, "rev-parse", "late"), g(w.repo, "cat-file", "-t", sha), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual([0, "", sha, "commit", ""]);
  // and the doer sees it in its next command, after its own cleaning
  expect((await d.run("git log -1 --format=%H late")).out).toBe(sha);
});

inBox("a branch that somebody checks out outside meanwhile keeps its checkout when the doer renames it", async () => {
  const w = world(), d = w.open();
  g(w.repo, "checkout", "-q", "--detach");
  const r = await d.run("git branch >/dev/null; sleep 1; git branch -m main away", () => { g(w.repo, "checkout", "-q", "main"); commit(w.repo); });
  expect([r.status, r.say, said(w.repo, "status", "-sb").split("\n")[0], w.tip("main"), said(w.repo, "rev-parse", "--verify", "-q", "away")]).toEqual([0, "", "## main", "outside", ""]);
});

inBox("the doer's branch comes out after each command, with what it is made of: a commit, one after a gc, a rebase, an amend", async () => {
  const w = world(), d = w.open(), before = w.seen();
  const go = async (cmd: string) => { const r = await d.run(cmd); expect([cmd, r.status, r.say, said(w.repo, "fsck", "--full", "--no-dangling"), g(w.tree, "status", "--short")]).toEqual([cmd, 0, "", "", ""]); };
  await go("echo 1 > b; git add b; git commit -qm one"); expect(w.tip()).toBe("one");
  await go("git gc -q --prune=now; git pack-refs --all; git prune-packed; echo 2 > b; git commit -qam two; git gc -q"); expect(w.tip()).toBe("two");
  expect(w.seen()).toEqual(before);
  commit(w.repo, "main went on");
  await go("git rebase -q main"); expect(g(w.repo, "log", "-3", "--format=%s", "mine").split("\n")).toEqual(["two", "one", "main went on"]);
  await go("git commit -q --amend -m three"); expect(w.tip()).toBe("three");
  await go("git reset -q --hard HEAD~1"); expect(w.tip()).toBe("one");
  await go("for i in $(seq 150); do echo $i > f$i; done; git add -A; git commit -qm many"); expect(w.tip()).toBe("many");
});

inBox("somebody commits on the doer's own branch: the next command has it; when both did, nothing is lost outside and the doer is told what to do", async () => {
  const w = world(), d = w.open();
  await d.run("echo 1 > b; git add b; git commit -qm one");
  const lead = commit(w.tree, "the lead's");
  expect(await d.run("git log -1 --format=%s; git commit -q --allow-empty -m two")).toEqual({ status: 0, out: "the lead's", say: "" });
  expect(g(w.repo, "log", "-3", "--format=%s", "mine").split("\n")).toEqual(["two", "the lead's", "one"]);
  // it may take the lead's commit back: it saw it
  expect((await d.run("git reset -q --hard HEAD~2")).say).toBe(""); expect(w.tip()).toBe("one");
  const beside = g(w.repo, "commit-tree", "-p", "mine", "-m", "beside", "mine^{tree}"), said = `Mission: somebody moved your branch mine outside too, to ${beside}. It stays there, without your last commits, until yours come after it: git rebase ${beside}`;
  const both = await d.run("sleep 1; echo k > k; git add k; git commit -qm k", () => { g(w.repo, "update-ref", "refs/heads/mine", beside); });
  expect([both.say, g(w.repo, "rev-parse", "mine")]).toEqual([said, beside]);
  expect([(await d.run("git commit -q --allow-empty -m more")).say, g(w.repo, "rev-parse", "mine")]).toEqual([said, beside]);
  expect((await d.run("git rebase -q " + beside)).say).toBe("");
  expect([g(w.repo, "log", "-3", "--format=%s", "mine").split("\n"), lead === ""]).toEqual([["more", "k", "beside"], false]);
});

inBox("which branch comes out: the one it is on. A new one is made; one that is not the doer's stays, and it is told; none for a detached HEAD", async () => {
  const w = world(), d = w.open(), loose = g(w.repo, "rev-parse", "loose");
  await d.run("git branch only-here; git switch -q -c new; git commit -q --allow-empty -m n");
  expect([w.tip("new"), w.tip(), said(w.repo, "rev-parse", "--verify", "-q", "only-here")]).toEqual(["n", "3", ""]);
  const no = "Mission: there is a branch loose outside that is not yours, so it stays as it is, and your commits on it are in this box alone. Make one of your own for them: git switch -c <name>";
  for (const cmd of ["git switch -q loose; git commit -q --allow-empty -m l", "git commit -q --allow-empty -m l2"]) expect([(await d.run(cmd)).say, g(w.repo, "rev-parse", "loose")]).toEqual([no, loose]);
  expect([(await d.run("git switch -q -c new2")).say, w.tip("new2")]).toEqual(["", "l2"]);
  // a name that somebody took meanwhile
  g(w.repo, "branch", "taken", "v1");
  expect((await d.run("git switch -q -c taken 2>/dev/null || git switch -q -C taken; git commit -q --allow-empty -m t")).say).toContain("there is a branch taken outside that is not yours");
  expect(w.tip("taken")).toBe("3");
  await d.run("git checkout -q --detach; git commit -q --allow-empty -m d");
  expect([g(w.tree, "log", "-1", "--format=%s"), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual(["d", ""]);
  // the lead puts the worktree on another branch: that one is the doer's now
  g(w.tree, "switch", "-q", "loose");
  expect([(await d.run("git commit -q --allow-empty -m mine-now")).say, w.tip("loose")]).toEqual(["", "mine-now"]);
  await d.run("git branch -m loose tight; git commit -q --allow-empty -m r");
  expect([w.tip("tight"), w.tip("loose")]).toEqual(["r", "mine-now"]);
});

inBox("what is not committed is whole outside too; a session that was cut between the command and the step does it at its next start", async () => {
  const w = world(), d = w.open();
  await d.run("echo only > s; git add s");
  expect([g(w.tree, "show", ":s"), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual(["only", ""]);
  await d.run("git commit -qm s; echo x > a; git commit -qam x; git switch -q -c new v1; echo y > a; git commit -qam y; git switch -q mine; git rebase -q new; true");
  expect([g(w.tree, "status").includes("rebase in progress"), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual([true, ""]);
  await d.run("git rebase --abort");
  await d.layer.before(); await d.start("echo c > c; git add c; git commit -qm cut").end;
  expect(w.tip()).toBe("x");
  const again = w.open();
  expect([again.layer.open(), await again.layer.after(), w.tip(), again.layer.open(), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual([true, "", "cut", false, ""]);
});

inBox("one box at a time has the layer; a stash is there when the session opens again; the layer cannot be reached from inside, and goes with its worktree", async () => {
  const w = world(), d = w.open();
  await d.layer.before();
  const order: string[] = [], a = d.start("sleep 0.5; echo a >> /tmp/x").end.then(() => order.push("a")), b = d.start("true").end.then(() => order.push("b"));
  await Promise.all([a, b]);
  expect(order).toEqual(["a", "b"]);
  // killed: the next one waits until it is all gone
  const long = d.start("sleep 30 & sleep 30"), t = Date.now();
  await Bun.sleep(200); long.p.kill("SIGKILL");
  expect([(await d.start("echo free").end).out, Date.now() - t < 5000]).toEqual(["free", true]);
  await d.run("echo stashed > a; git stash -q");
  expect((await w.open().run("git stash list; git stash pop -q; cat a")).out).toContain("stashed");
  const id = readdirSync(w.layers)[0]!;
  expect((await d.run(`ls ${w.layers}; echo x > $(git rev-parse --git-dir)/mission-layer; rm -f $(git rev-parse --git-dir)/mission-layer`)).status).not.toBe(0);
  expect([readFileSync(join(w.repo, ".git", "worktrees", "mine", "mission-layer"), "utf8").trim(), readdirSync(w.layers)]).toEqual([id, [id]]);
  const other = w.open(w.theirs);
  await other.run("git status");
  g(w.repo, "worktree", "remove", "--force", w.tree); g(w.repo, "worktree", "add", "-q", w.tree, "mine");
  const fresh = w.open();
  sweep(w.layers);
  expect([readdirSync(w.layers).length, readdirSync(w.layers).includes(id), (await fresh.run("git stash list | grep -c mine; true")).out]).toEqual([2, false, "0"]);
});

inBox("what the doer leaves in its layer moves none of the binds of the next box, and makes nothing outside", async () => {
  const w = world(), d = w.open(), out = join(w.home, "made-by-the-box"), before = w.seen(true);
  await d.run(`c=$(git rev-parse --git-common-dir); for x in objects worktrees; do perl -e 'rename($ARGV[0], "$ARGV[0].old")' $c/$x; [ -e $c/$x ] || ln -s /oldroot${out} $c/$x; done; mv $c/hooks $c/h2; ln -s /oldroot${out} $c/hooks; ln -sf /oldroot${out} $c/config; true`);
  const r = await d.run("ls $(git rev-parse --git-common-dir)/worktrees; echo y > y");
  expect([r.out, existsSync(out), w.seen(true), existsSync(join(w.tree, "y"))]).toEqual(["lone\nmine\ntheirs", false, before, true]);
});

inBox("the repository's config and hooks as they are outside now; what the doer changes of them is its own until they change outside", async () => {
  const w = world(), d = w.open(), git = join(w.repo, ".git");
  expect((await d.run("git config made.up one; git config made.up; git log -1 --format=%an")).out).toBe("one\nt");
  expect((await d.run("git config made.up")).out).toBe("one");
  g(w.repo, "config", "made.up", "outside"); writeFileSync(join(git, "hooks", "pre-commit"), "#!/bin/sh\necho the hook >&2\n", { mode: 0o755 });
  expect((await d.run("git config made.up; git commit -q --allow-empty -m h")).out).toBe("outside\nthe hook");
  expect([g(w.repo, "config", "made.up"), w.tip()]).toEqual(["outside", "h"]);
});

inBox("a check: git works in it, and nothing of it stays", async () => {
  const w = world(), before = w.seen(true);
  writeFileSync(join(w.tree, "k"), "k");
  const b = await boxedCheck(w.tree, "git add k && git commit -qm check && git branch -q -D packed && git gc -q && git log -1 --format=%s", {});
  if ("why" in b) throw new Error(b.why);
  expect(await runCheckProcess(w.tree, b.cmd, "30")).toEqual({ rc: 0, out: "check" }); b.end();
  expect([w.seen(true), g(w.tree, "status", "--short"), existsSync(w.layers)]).toEqual([before, "?? k", false]);
});

inBox("more than a step takes: nothing of it comes out, it says so, and a later one that is small enough does it all", async () => {
  const w = world(), d = w.open(), most = MOST.objects;
  try {
    MOST.objects = 3;
    expect([(await d.run("for i in 1 2 3 4 5; do echo n$i > n$i; done; git add -A; git commit -qm five")).say, w.tip()]).toEqual(["Mission: what git did here is not outside yet: 7 new objects, more than 3", "3"]);
    // on a branch that is not its own it does not become its own by that
    expect((await d.run("git switch -q loose; git commit -q --allow-empty -m l")).say).toContain("not outside yet");
    MOST.objects = most;
    expect((await d.run("git commit -q --allow-empty -m l2")).say).toContain("a branch loose outside that is not yours");
    expect([(await d.run("git switch -q mine")).say, w.tip(), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual(["", "five", ""]);
  } finally { MOST.objects = most; }
});

inBox("a name with a space at its end or its start is that name", async () => {
  const w = world(), odd = join(w.home, "odd ");
  g(w.repo, "worktree", "add", "-q", "-b", "odd", odd); g(w.repo, "config", "core.hooksPath", " hooks");
  const d = w.open(odd);
  expect((await d.run("echo x > ' hooks/pre-commit'")).status).not.toBe(0);
  expect([existsSync(join(odd, " hooks")), existsSync(join(odd, "hooks"))]).toEqual([true, false]);
  expect([(await d.run("git commit -q --allow-empty -m o")).say, w.tip("odd")]).toEqual(["", "o"]);
  sweep(w.layers);
  expect(readdirSync(w.layers).length).toBe(1);
});
