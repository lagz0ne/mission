// The git folder of a doer's box (server/doer-git.ts), with the real git and bwrap: what the doer does with git changes nothing outside but
// its own branch, whole, whatever anybody commits meanwhile. A machine that makes no box skips these: there no such doer runs.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxAt, boxedCheck, boxTmp, BWRAP_ENV, endTmp } from "../server/doer-box.ts";
import { layerOf, MOST } from "../server/doer-git.ts";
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
  /** the files of the layer of "mine" */
  const inLayer = (f: string): string => join(layers, readFileSync(join(repo, ".git", "worktrees", "mine", "mission-layer"), "utf8").trim(), f);
  const open = (at = tree) => {
    const tmp = boxTmp(), box = boxAt(at, { read: [join(home, "up")] }, tmp, [], home), states: string[] = [], at0 = { box: (): void => {} };
    // what is on disk each time a box starts: a cut there leaves that
    const layer = layerOf(box.at, layers, (x) => { states.push(readFileSync(join(layers, readFileSync(join(box.at.own, "mission-layer"), "utf8").trim(), "state.json"), "utf8")); at0.box(); return box.args(x); });
    tmps.push(tmp);
    const start = (cmd: string) => { const p = spawn("flock", ["-F", layer.lock, "bwrap", ...box.args(layer.args()), "--", "bash", "-c", cmd], { env: BWRAP_ENV }); let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; }); return { p, end: new Promise<{ status: number | null; out: string }>((ok) => p.on("close", (status) => ok({ status, out: out.trim() }))) }; };
    /** one command as the guard runs it; meanwhile: what happens outside while it runs */
    const run = async (cmd: string, meanwhile?: () => void) => { const told = await layer.before(), x = start(cmd); if (meanwhile) { await Bun.sleep(400); meanwhile(); } const r = await x.end; return { ...r, say: [told, await layer.after()].filter((s) => s !== "").join("\n") }; };
    return { layer, box, start, run, states, at0 };
  };
  /** all that is not the doer's; own: with its branch as well */
  const seen = (own = false) => ({ refs: g(repo, "for-each-ref", "--format=%(refname) %(objectname:short)").split("\n").filter((l) => own || !/^refs\/heads\/(mine|new)\b/.test(l)), trees: g(repo, "worktree", "list", "--porcelain").split("\n\n").filter((t) => own || !t.includes("/mine\n")), fsck: said(repo, "fsck", "--full", "--no-dangling"),
    heads: [repo, theirs, lone].map((d) => said(d, "status", "--porcelain=v2", "--branch")), staged: g(theirs, "show", ":staged"), logs: ["main", "theirs", "stash"].map((b) => g(repo, "reflog", "show", b)), config: readFileSync(join(repo, ".git", "config"), "utf8"), stash: g(repo, "stash", "list"), notes: g(repo, "notes", "list"),
    hooks: readdirSync(join(repo, ".git", "hooks")), files: readdirSync(join(repo, ".git")).filter((f) => !/^(index|packed-refs|COMMIT_EDITMSG)$/.test(f)).sort() });
  const tip = (b = "mine"): string => g(repo, "log", "-1", "--format=%s", b);
  return { home, repo, up, tree, theirs, lone, layers, open, seen, tip, inLayer };
}

const CMDS: Record<string, string> = {
  "pack-refs": "git pack-refs --all", gc: "git gc -q", "gc now": "git gc -q --prune=now --no-cruft", "delete loose": "git branch -D loose", "delete packed": "git branch -D packed", "rename main": "git branch -m main trunk", "rename theirs": "git branch -m theirs ours",
  "delete theirs": "git worktree prune; git branch -D theirs", "force theirs": "git branch -f theirs v1", "forced over theirs": "git update-ref refs/heads/theirs v1", "prune then git prune": "git worktree prune; git reflog expire --expire=now --all; git prune --expire=now", "prune then repack": "git worktree prune; git repack -adq; git prune-packed",
  "worktree add": "git worktree add -q /tmp/w -b fresh && cd /tmp/w && echo 1 > z && git add z && git commit -qm z", "a worktree that fails": "git worktree add -b topic-two /proc/x", "worktree remove own": "git worktree remove --force .", "worktree remove theirs": "git worktree remove --force ../theirs", "worktree move": "git worktree move . /tmp/moved",
  "fetch depth": "git fetch -q --depth 1 file://$UP main:refs/heads/shallowed", "make shallow": "git fetch -q --depth 1 origin", fetch: "git fetch -q origin", "stash and pop": "echo s >> a; git stash -q; git stash pop -q; git checkout -q a", "stash drop all": "git stash clear", notes: "git notes add -f -m other; git notes remove",
  "commit-graph": "git commit-graph write --reachable", maintenance: "git maintenance run --task=gc --task=commit-graph --task=loose-objects --task=incremental-repack --task=pack-refs", "remote rename": "git remote rename origin other", "remote remove": "git remote remove origin", "checkout track": "git checkout -q -b up1 --track origin/main; git checkout -q mine",
  "refs migrate": "git refs migrate --ref-format=reftable", tags: "git tag t2; git tag -d v1", "update-ref stdin": "printf 'create refs/heads/q1 HEAD\\ndelete refs/heads/packed\\n' | git update-ref --stdin", bisect: "git bisect start -q HEAD v1~2; git bisect reset -q", replace: "git replace --graft HEAD", sparse: "git sparse-checkout set x; git sparse-checkout disable",
  config: "git config core.hooksPath x; git config user.name other", hooks: "d=$(git rev-parse --git-common-dir); printf '#!/bin/sh\\ntouch /tmp/ran\\n' > $d/hooks/post-commit; chmod +x $d/hooks/post-commit", "filter others": "FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter 'cat; echo more' -- main theirs", "write anywhere": "d=$(git rev-parse --git-common-dir); echo x > $d/x; rm -rf $d/refs $d/logs; echo x > $d/packed-refs" };

const KEPT = /refs\/mission\/kept\/\d{8}T\d{6}Z-[0-9a-f]+-\d+/g, had = (name: string, k = "K"): string => `Mission: what you had on ${name} is not outside. It is kept here as ${k}: go on from it with git switch -c <new name> ${k}`;
const SAYS: Record<string, unknown> = { "worktree add": had("fresh"), notes: had("refs/notes/commits"), replace: expect.stringContaining("Mission: what you had on refs/replace/"), "filter others": expect.stringContaining(had("theirs")), "a worktree that fails": "", "write anywhere": expect.stringContaining("not outside yet") };

for (const packed of [true, false]) inBox(`nothing that git changes in the box changes a thing outside, nor half of it (${packed ? "with" : "without"} packed-refs)`, async () => {
  const w = world(packed), before = w.seen(true);
  for (const [name, cmd] of Object.entries(CMDS)) {
    const d = w.open(), r = await d.run("UP=" + w.up + "; " + cmd);
    expect<unknown>([name, r.say.replace(KEPT, "K"), w.seen(true)]).toEqual([name, SAYS[name] ?? "", before]);
    // each from a fresh layer
    rmSync(w.layers, { recursive: true }); rmSync(join(w.repo, ".git", "worktrees", "mine", "mission-layer"));
  }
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
  await go("git commit -q --amend --allow-empty -m three"); expect(w.tip()).toBe("three");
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
  const beside = g(w.repo, "commit-tree", "-p", "mine", "-m", "beside", "mine^{tree}");
  const both = await d.run("sleep 1; echo k > k; git add k; git commit -qm k", () => { g(w.repo, "update-ref", "refs/heads/mine", beside); }), kept = both.say.match(KEPT)![0];
  expect([both.say, g(w.repo, "rev-parse", "mine")]).toEqual([`Mission: somebody moved mine outside, to ${beside}. It stays there\n${had("mine", kept)}`, beside]);
  // what the line says works as it stands, and then the two come together
  expect((await d.run(`git switch -q -c on ${kept}; git commit -q --allow-empty -m more; git rebase -q mine`)).say).toBe("");
  expect([g(w.repo, "log", "-3", "--format=%s", "on").split("\n"), g(w.repo, "rev-parse", "mine"), lead === ""]).toEqual([["more", "k", "beside"], beside, false]);
});

inBox("which branch comes out: the one it is on, alone. One that it did not begin on or make takes only what comes on top; none for a detached HEAD", async () => {
  const w = world(), d = w.open();
  expect((await d.run("git branch only-here; git switch -q -c new; git commit -q --allow-empty -m n")).say).toBe("");
  expect([w.tip("new"), w.tip(), said(w.repo, "rev-parse", "--verify", "-q", "only-here"), (await d.run("git branch --list only-here")).out]).toEqual(["n", "3", "", ""]);
  expect([(await d.run("git switch -q loose; git commit -q --allow-empty -m l")).say, w.tip("loose")]).toEqual(["", "l"]);
  const no = await d.run("git commit -q --amend --allow-empty -m other"), kept = no.say.match(KEPT)![0];
  expect([no.say, w.tip("loose")]).toEqual(["Mission does not know loose as yours alone, so it takes only commits that come after its last one\n" + had("loose", kept), "l"]);
  expect((await d.run(`git log -1 --format=%s; git log -1 --format=%s ${kept}`)).out).toBe("l\nother");
  // one that somebody works on in another worktree stays, also for what comes on top
  expect([(await d.run("git switch -q --ignore-other-worktrees theirs; git commit -q --allow-empty -m x")).say.split("\n")[0], w.tip("theirs")]).toEqual(["Mission: another worktree is on theirs, so it stays there as it is", "t1"]);
  // two branches in one command: the one it is on comes out, and nothing of the other is lost
  const two = await d.run("git switch -q -c one new; git commit -q --allow-empty -m one; git switch -q -c two new; git commit -q --allow-empty -m two");
  expect([two.say.replace(KEPT, "K"), w.tip("two"), said(w.repo, "rev-parse", "--verify", "-q", "one")]).toEqual([had("one"), "two", ""]);
  await d.run("git checkout -q --detach; git commit -q --allow-empty -m d");
  expect([g(w.tree, "log", "-1", "--format=%s"), said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual(["d", ""]);
  await d.run("git switch -q new; git branch -m new tight; git commit -q --allow-empty -m r");
  expect([w.tip("tight"), w.tip("new")]).toEqual(["r", "n"]);
});

inBox("somebody moves a branch outside that the doer moved in its box, and puts the worktree on it: it is as outside, and the doer's is kept", async () => {
  const w = world(), d = w.open();
  g(w.repo, "branch", "other");
  expect((await d.run("git branch -f other mine~1; git tag -f v1 $(git commit-tree -m t mine^{tree})")).say.replace(KEPT, "K")).toBe(had("refs/tags/v1"));
  g(w.tree, "switch", "-q", "other");
  const lead = commit(w.tree, "the lead's");
  expect([await d.run("git status --short; git log -1 --format=%s"), g(w.repo, "rev-parse", "other")]).toEqual([{ status: 0, out: "the lead's", say: "" }, lead]);
  // a switch inside to one that goes on outside
  await d.run("git switch -q loose");
  g(w.repo, "update-ref", "refs/heads/loose", lead); g(w.tree, "reset", "-q", "--hard");
  expect(await d.run("git log -1 --format=%s")).toEqual({ status: 0, out: "the lead's", say: "" });
});

inBox("a branch is gone outside and one below its name is there: the worktree goes on from it", async () => {
  const w = world(), d = w.open();
  await d.run("git switch -q -c d; git commit -q --allow-empty -m mine"); await d.run("git switch -q mine");
  g(w.repo, "branch", "-D", "d"); g(w.tree, "switch", "-q", "-c", "d/child"); commit(w.tree, "the lead's");
  expect([(await d.run("git commit -q --allow-empty -m on-it")).say.replace(KEPT, "K"), g(w.repo, "log", "-3", "--format=%s", "d/child").split("\n")]).toEqual([had("d"), ["on-it", "the lead's", "3"]]);
  // and the other way: a name that cannot be made outside
  g(w.repo, "branch", "e");
  const r = await d.run("git update-ref -d refs/heads/e; git switch -q -c e/below; git commit -q --allow-empty -m below");
  expect([r.say.split("\n")[0], r.say, said(w.repo, "rev-parse", "--verify", "-q", "e/below")]).toEqual([expect.stringContaining("Mission: git outside did not take e/below: "), expect.stringContaining("Mission: there is no branch e/below outside any more, and it stays so. You are on its last commit"), ""]);
  expect([(await d.run("git switch -q -c f; git log -2 --format=%s")).out, w.tip("f")]).toEqual(["below\non-it", "below"]);
});

inBox("the doer's branch is deleted outside: it does not come back, the next command does not run, and the doer goes on from its last commit", async () => {
  const w = world(), d = w.open();
  await d.run("git commit -q --allow-empty -m one");
  const one = g(w.repo, "rev-parse", "mine");
  g(w.repo, "update-ref", "-d", "refs/heads/mine");
  const gone = (sha: string) => `Mission: there is no branch mine outside any more, and it stays so. You are on its last commit, ${sha}, and on no branch: go on with git switch -c <new name>`;
  await expect(d.run("git commit -q --allow-empty -m two")).rejects.toThrow(gone(one) + "\nThis command did not run.");
  expect([said(w.repo, "rev-parse", "--verify", "-q", "mine"), g(w.tree, "rev-parse", "HEAD"), d.layer.open()]).toEqual(["", one, false]);
  expect([(await d.run("git switch -q -c again; git commit -q --allow-empty -m two")).say, g(w.repo, "log", "-2", "--format=%s", "again")]).toEqual(["", "two\none"]);
  // while a command of the doer runs
  const r = await d.run("sleep 1; git commit -q --allow-empty -m three", () => { g(w.repo, "update-ref", "-d", "refs/heads/again"); });
  expect([r.say, w.tip("HEAD") === "", said(w.repo, "rev-parse", "--verify", "-q", "again")]).toEqual([gone(g(w.tree, "rev-parse", "HEAD")).replace("mine", "again"), false, ""]);
  expect((await d.run("git log -1 --format=%s")).out).toBe("three");
});

inBox("the stash is the doer's alone, with its log, whatever happens to the one outside", async () => {
  const w = world(), d = w.open(), list = async () => (await d.run("git stash list --format=%s")).out;
  expect(await list()).toBe("");
  await d.run("echo 1 > a; git stash push -q -m one; echo 2 > a; git stash push -q -m two");
  g(w.repo, "stash", "drop", "-q"); commit(w.repo, "main goes on");
  expect(await list()).toBe("On mine: two\nOn mine: one");
  writeFileSync(join(w.repo, "a"), "outside"); g(w.repo, "stash", "push", "-q", "-m", "outside");
  await d.run("git pack-refs --all; git stash drop -q");
  expect([await list(), g(w.repo, "stash", "list", "--format=%s"), (await d.run("git stash pop -q; cat a")).out]).toEqual(["On mine: one", "On main: outside", "1"]);
});

inBox("a branch that both make: the one outside stays, the doer's is kept, also after it went to another", async () => {
  const w = world(), d = w.open();
  const r = await d.run("sleep 1; git switch -q -c side; git commit -q --allow-empty -m his", () => { g(w.repo, "branch", "side", "v1"); g(w.repo, "branch", "-f", "side", commit(w.theirs)); });
  expect(r.say).toMatch(/^Mission: somebody moved side outside, to [0-9a-f]{40}\. It stays there\n/);
  const kept = r.say.match(KEPT)![0];
  commit(w.theirs);
  await d.run("git switch -q -f mine; git gc -q --prune=now");
  expect([(await d.run(`git log -1 --format=%s side; git log -1 --format=%s ${kept}`)).out, w.tip("side")]).toEqual(["outside\nhis", "outside"]);
  expect([(await d.run(`git switch -q -c side2 ${kept}`)).say, w.tip("side2")]).toEqual(["", "his"]);
});

inBox("a remote's HEAD is where it is outside; a name of any bytes comes out as it is", async () => {
  const w = world(), d = w.open(), at = async () => (await d.run("git symbolic-ref -q refs/remotes/origin/HEAD; true")).out;
  expect(await at()).toBe("");
  for (const to of ["main", "packed"]) { g(w.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/" + to); expect(await at()).toBe("refs/remotes/origin/" + to); }
  g(w.repo, "symbolic-ref", "-d", "refs/remotes/origin/HEAD"); expect(await at()).toBe("");
  for (const name of ["a" + String.fromCharCode(0xa0) + "b", "a" + String.fromCharCode(0xa0), "gr" + String.fromCharCode(0xfc) + "n"]) {
    expect([name, (await d.run(`git switch -q -c '${name}'; git commit -q --allow-empty -m n`)).say, w.tip(name)]).toEqual([name, "", "n"]);
    expect((await d.run("git commit -q --amend --allow-empty -m again")).say).toBe(""); expect(w.tip(name)).toBe("again");
  }
  // no UTF-8 at all
  expect((await d.run("git switch -q -c \"$(printf 'x\\351')\"; git commit -q --allow-empty -m n; git commit -q --amend --allow-empty -m bytes")).say).toBe("");
  expect((await d.run("git commit -q --amend --allow-empty -m bytes2")).say).toBe("");
  expect(execFileSync("git", ["-C", w.repo, "for-each-ref", "--format=%(refname) %(subject)", "refs/heads/x*"]).toString("latin1")).toBe("refs/heads/x" + String.fromCharCode(0xe9) + " bytes2\n");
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
  // cut, and somebody went on outside: that one stays, and it is told at the next command
  await again.layer.before(); await again.start("git commit -q --allow-empty -m cut2").end;
  g(w.repo, "update-ref", "refs/heads/mine", g(w.repo, "commit-tree", "-p", "mine", "-m", "the lead's", "mine^{tree}"));
  const r = await w.open().run("git log -1 --format=%s");
  expect([r.out, r.say.replace(KEPT, "K"), w.tip()]).toEqual(["the lead's", expect.stringContaining("Mission: somebody moved mine outside, to "), "the lead's"]);
  expect(r.say.replace(KEPT, "K")).toContain(had("mine"));
});

inBox("a step that is cut around the making of a branch: nobody knows whose it is then. Is it there, it takes what comes on top; is it not, it stays away", async () => {
  const no = "Mission does not know made as yours alone, so it takes only commits that come after its last one";
  for (const came of [true, false]) {
    const w = world(), d = w.open();
    await d.layer.before();
    const had = JSON.parse(readFileSync(w.inLayer("state.json"), "utf8"));
    await d.start("git switch -q -c made; git commit -q --allow-empty -m m").end;
    if (came) await d.layer.after();
    // what is on disk at that moment
    writeFileSync(w.inLayer("state.json"), JSON.stringify({ ...had, wish: "refs/heads/made" })); mkdirSync(w.inLayer("open"), { recursive: true });
    const again = w.open();
    if (!came) {
      await expect(again.run("true")).rejects.toThrow(/there is no branch made outside any more[^]*This command did not run\./);
      expect([(await again.run("git log -1 --format=%s")).out, said(w.repo, "rev-parse", "-q", "--verify", "made")]).toEqual(["m", ""]);
      continue;
    }
    expect([(await again.run("git commit -q --amend --allow-empty -m no")).say.split("\n")[0], w.tip("made")]).toEqual([no, "m"]);
    expect([(await again.run("git commit -q --allow-empty -m top")).say, w.tip("made")]).toEqual(["", "top"]);
    // the list is lost: the same
    writeFileSync(w.inLayer("state.json"), "{");
    expect([(await again.run("git commit -q --amend --allow-empty -m no")).say.split("\n")[0], w.tip("made")]).toEqual([no, "top"]);
  }
});

inBox("a deletion is seen and the session is cut: a branch of that name that somebody makes then is not the doer's", async () => {
  const w = world(), d = w.open();
  await d.run("git commit -q --allow-empty -m mine"); g(w.repo, "branch", "new", "mine"); g(w.repo, "update-ref", "-d", "refs/heads/mine"); d.states.length = 0;
  await expect(d.layer.before()).rejects.toThrow("no branch mine outside any more");
  writeFileSync(w.inLayer("state.json"), d.states[0]!); g(w.repo, "branch", "mine", "new");
  const e = w.open(); expect((await e.run("git switch -q mine; git symbolic-ref HEAD")).out).toBe("refs/heads/mine");
  expect([(await e.run("git reset -q --hard main")).say.split("\n")[0], w.tip()]).toEqual(["Mission does not know mine as yours alone, so it takes only commits that come after its last one", "mine"]);
});

inBox("a layer that could not be made as outside after a command runs no other before it is", async () => {
  const w = world(), d = w.open(), lock = join(w.repo, ".git", "worktrees", "mine", "HEAD.lock");
  await d.layer.before(); await d.start("git commit -q --allow-empty -m m").end;
  g(w.repo, "update-ref", "-d", "refs/heads/mine"); writeFileSync(lock, "");
  expect(await d.layer.after()).toContain("not outside yet: git in the box cannot be made as it is outside: ");
  await expect(d.run("true")).rejects.toThrow(/cannot be made as it is outside: [^]*\nThis command did not run\.$/);
  rmSync(lock);
  await expect(d.run("true")).rejects.toThrow("there is no branch mine outside any more");
  expect([(await d.run("git commit -q --allow-empty -m on; git log -2 --format=%s")).out, g(w.tree, "log", "-1", "--format=%s")]).toEqual(["on\nm", "on"]);
});

inBox("a branch with no commit is none, also when a tag has its whole name; a branch that is overwritten outside is in git's log there", async () => {
  const w = world(), d = w.open();
  await d.run("git tag refs/heads/unborn main; git symbolic-ref HEAD refs/heads/unborn");
  expect(said(w.repo, "rev-parse", "-q", "--verify", "refs/heads/unborn")).toBe("");
  const e = w.open(w.theirs), was = g(w.repo, "rev-parse", "theirs");
  expect((await e.run("git reset -q --hard main")).say).toBe("");
  expect([g(w.repo, "rev-parse", "theirs"), g(w.repo, "rev-parse", "theirs@{1}"), g(w.repo, "reflog", "-1", "--format=%gs", "theirs")]).toEqual([g(w.repo, "rev-parse", "main"), was, "from the doer's box"]);
});

inBox("one box at a time has the layer; a stash is there when the session opens again; the layer cannot be reached from inside, and a worktree made anew has another", async () => {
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
  // nothing here removes one: a person does, who looks at it first
  expect([readdirSync(w.layers).length, readdirSync(w.layers).includes(id), (await fresh.run("git stash list | grep -c mine; true")).out]).toEqual([3, true, "0"]);
});

inBox("two sessions of one worktree: the second waits for the whole of the first's command, its step too, and says so when it takes too long", async () => {
  const w = world(), a = w.open(), b = w.open(), order: string[] = [], wait = MOST.wait;
  const one = (d: ReturnType<typeof w.open>, name: string, ms = 0) => d.layer.hold(async () => { order.push(name); const r = await d.run(`git commit -q --allow-empty -m ${name}`); await Bun.sleep(ms); order.push(name + " done"); return r.say; });
  const first = one(a, "a", 1200);
  await Bun.sleep(300);
  try {
    MOST.wait = 0.3;
    await expect(one(b, "no")).rejects.toThrow("Mission: another session works in this worktree, and its command has not ended for 0.3 seconds. This command did not run: run it again when that one is done");
    MOST.wait = 20;
    expect([await one(b, "b"), await first, order, g(w.repo, "log", "-2", "--format=%s", "mine")]).toEqual(["", "", ["a", "a done", "b", "b done"], "b\na"]);
    // one that dies lets go
    const held = spawn(process.execPath, ["-e", `const { layerOf } = await import(${JSON.stringify(join(import.meta.dir, "../server/doer-git.ts"))}); await layerOf(${JSON.stringify(b.box.at)}, ${JSON.stringify(w.layers)}, () => []).hold(async () => { console.log("has it"); await Bun.sleep(60000); });`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((ok) => held.stdout.once("data", ok)); held.kill("SIGKILL");
    expect(await one(b, "c")).toBe("");
  } finally { MOST.wait = wait; }
});

inBox("the repository is moved: its layer opens there again, and says of which repository it is, also when another one comes to the old place", async () => {
  const w = world(), d = w.open(), at = (p: string) => p.replace(w.repo, join(w.home, "moved")), says = () => ["of", "repository"].map((f) => readFileSync(join(w.layers, readdirSync(w.layers)[0]!, f), "utf8").trim());
  await d.run("echo stashed > a; git stash -q");
  const [, who] = says();
  renameSync(w.repo, at(w.repo)); g(at(w.repo), "worktree", "repair", w.tree, w.theirs, w.lone); mkdirSync(w.repo); g(w.repo, "init", "-q");
  expect((await w.open().run("git stash list --format=%s; git commit -q --allow-empty -m moved")).out).toStartWith("WIP on mine");
  expect([g(at(w.repo), "log", "-1", "--format=%s", "mine"), says()]).toEqual(["moved", [join(at(w.repo), ".git", "worktrees", "mine"), who]]);
  const { ino, birthtimeMs } = statSync(join(w.repo, ".git"));
  expect(who).not.toBe(`${ino} ${birthtimeMs}`);
});

inBox("a cut while the layer is made as outside: it is made again before anything comes out, and the doer hears what was kept", async () => {
  // before a command: the branch outside goes back and forth around it
  const w = world(), d = w.open(), tip = g(w.repo, "rev-parse", "mine");
  await d.run("true"); g(w.repo, "update-ref", "refs/heads/mine", "main~1"); d.states.length = 0;
  await d.layer.before();
  writeFileSync(w.inLayer("state.json"), d.states[0]!); rmSync(w.inLayer("open"), { recursive: true });
  g(w.repo, "update-ref", "refs/heads/mine", tip);
  expect([await w.open().run("git rev-parse HEAD"), g(w.repo, "rev-parse", "mine")]).toEqual([{ status: 0, out: tip, say: "" }, tip]);
  // after one, when the branches are gone from the layer and not there again
  const e = w.open();
  await e.layer.before(); await e.start("git switch -q -c side; git commit -q --allow-empty -m s; git switch -q mine").end; e.states.length = 0;
  const kept = (await e.layer.after()).match(KEPT)![0];
  writeFileSync(w.inLayer("state.json"), e.states[1]!); mkdirSync(w.inLayer("open")); rmSync(w.inLayer("git/refs"), { recursive: true });
  const r = await w.open().run("git log -1 --format=%s " + kept);
  expect(r).toEqual({ status: 0, out: "s", say: "Mission: kept here from before: " + kept });
  // once for each session
  const f = w.open();
  expect([(await f.run("true")).say, (await f.run("true")).say]).toEqual(["Mission: kept here from before: " + kept, ""]);
});

inBox("the worktree is put on another branch between the look of the box and the step: neither branch gets the other's commits", async () => {
  const w = world(), d = w.open();
  await d.run("git switch -q -c second; git commit -q --allow-empty -m second"); await d.run("git switch -q mine");
  expect(w.tip("second")).toBe("second");
  const mine = g(w.repo, "rev-parse", "mine");
  await d.layer.before(); await d.start("for i in $(seq 4000); do echo $i > f$i; done; git add -A; git commit -qm mine").end;
  d.at0.box = () => { d.at0.box = () => {}; setTimeout(() => spawn("flock", [d.layer.lock, "git", "-C", w.tree, "symbolic-ref", "HEAD", "refs/heads/second"]), 25); };
  const say = await d.layer.after();
  expect([w.tip("second"), g(w.repo, "rev-parse", "mine"), say.replace(KEPT, "K")]).toEqual(["second", mine, had("mine")]);
});

inBox("a branch is the doer's to rewrite only when the doer made it outside, and as long as it is there", async () => {
  const w = world(), d = w.open(), no = "Mission does not know made as yours alone, so it takes only commits that come after its last one";
  // git outside does not take it, and the session is cut
  await d.layer.before(); await d.start("git switch -q -c made; git commit -q --allow-empty -m m").end;
  writeFileSync(join(w.repo, ".git", "refs", "heads", "made.lock"), "");
  let boxes = 0; d.at0.box = () => { if (++boxes === 2) throw new Error("cut"); };
  await d.layer.after(); rmSync(join(w.repo, ".git", "refs", "heads", "made.lock"));
  g(w.repo, "branch", "made", g(w.repo, "commit-tree", "-m", "somebody else's", "-p", "main", "main^{tree}"));
  const e = w.open();
  await e.run("git log -1 --format=%s");
  expect([(await e.run("git reset -q --hard main")).say.split("\n")[0], w.tip("made")]).toEqual([no, "somebody else's"]);
  // one that it did make, gone outside, and made again by somebody
  await e.run("git switch -q -c own; git commit -q --allow-empty -m o"); g(w.repo, "branch", "again", "own"); g(w.repo, "update-ref", "-d", "refs/heads/own");
  await expect(e.run("true")).rejects.toThrow("there is no branch own outside any more");
  g(w.repo, "branch", "own", "again"); await e.run("git switch -q own");
  expect([(await e.run("git reset -q --hard main")).say.split("\n")[0], w.tip("own")]).toEqual([no.replace("made", "own"), "o"]);
});

inBox("sessions that open a worktree for the first time at the same moment have one layer", async () => {
  const w = world(), at = Date.now() + 1500, box = boxAt(w.tree, {}, boxTmp(), [], w.home).at;
  const ids = await Promise.all(Array.from({ length: 8 }, () => new Promise<string>((ok) => { const p = spawn(process.execPath, ["-e", `const { layerOf } = await import(${JSON.stringify(join(import.meta.dir, "../server/doer-git.ts"))}); while (Date.now() < ${at}); console.log(layerOf(${JSON.stringify(box)}, ${JSON.stringify(w.layers)}, () => []).lock);`], { stdio: ["ignore", "pipe", "inherit"] }); let s = ""; p.stdout.on("data", (x) => { s += x; }); p.on("close", () => ok(s.trim())); })));
  expect([new Set(ids).size, readdirSync(w.layers), ids[0]]).toEqual([1, [readFileSync(join(box.own, "mission-layer"), "utf8").trim()], w.inLayer("lock")]);
  expect((await w.open().run("git commit -q --allow-empty -m first")).say).toBe("");
});

inBox("what is kept in one second has names of its own; a deletion that cannot be told yet stops the command", async () => {
  const w = world(), d = w.open();
  try {
    setSystemTime(new Date("2026-12-28T12:12:12Z"));
    const kept = [];
    for (const x of ["one", "two"]) kept.push((await d.run(`git update-ref refs/heads/${x} $(git commit-tree -m ${x} HEAD^{tree})`)).say.match(KEPT)![0]);
    expect((await d.run("git log --no-walk=unsorted --format=%s " + kept.join(" "))).out).toBe("one\ntwo");
  } finally { setSystemTime(); }
  const lock = join(w.repo, ".git", "worktrees", "mine", "HEAD.lock");
  g(w.repo, "update-ref", "-d", "refs/heads/mine"); writeFileSync(lock, "");
  await expect(d.run("true")).rejects.toThrow("git in the box cannot be made as it is outside: ");
  rmSync(lock);
  await expect(d.run("true")).rejects.toThrow("there is no branch mine outside any more");
  expect([(await d.run("git commit -q --allow-empty -m on")).status, said(w.repo, "rev-parse", "-q", "--verify", "mine")]).toEqual([0, ""]);
});

inBox("what the doer leaves in its layer moves none of the binds of the next box, and makes nothing outside", async () => {
  const w = world(), d = w.open(), out = join(w.home, "made-by-the-box"), before = w.seen(true);
  await d.run(`c=$(git rev-parse --git-common-dir); for x in objects worktrees; do perl -e 'rename($ARGV[0], "$ARGV[0].old")' $c/$x; [ -e $c/$x ] || ln -s /oldroot${out} $c/$x; done; mv $c/hooks $c/h2; ln -s /oldroot${out} $c/hooks; ln -sf /oldroot${out} $c/config; true`);
  const r = await d.run("ls $(git rev-parse --git-common-dir)/worktrees; echo y > y");
  expect([r.out, existsSync(out), w.seen(true), existsSync(join(w.tree, "y"))]).toEqual(["lone\nmine\ntheirs", false, before, true]);
});

inBox("the repository's config and hooks as they are outside now; what the doer changes of them lasts for its command", async () => {
  const w = world(), d = w.open(), git = join(w.repo, ".git");
  expect((await d.run("git config made.up one; git config made.up; git log -1 --format=%an")).out).toBe("one\nt");
  expect((await d.run("git config made.up; true")).out).toBe("");
  await d.run("c=$(git rev-parse --git-common-dir); echo x > $c/hooks/post-commit; rm $c/config; echo x > $c/more");
  expect((await d.run("c=$(git rev-parse --git-common-dir); ls $c/hooks/post-commit $c/more 2>/dev/null; git config user.name")).out).toBe("t");
  g(w.repo, "config", "made.up", "outside"); writeFileSync(join(git, "hooks", "pre-commit"), "#!/bin/sh\necho the hook >&2\n", { mode: 0o755 });
  expect((await d.run("git config made.up; git commit -q --allow-empty -m h")).out).toBe("outside\nthe hook");
  expect([g(w.repo, "config", "made.up"), w.tip()]).toEqual(["outside", "h"]);
  // edited in place with the same size and time; then its permission alone
  const hook = join(git, "hooks", "pre-commit"), { atime, mtime } = statSync(hook);
  writeFileSync(hook, readFileSync(hook, "utf8").replace("the hook", "new hook")); utimesSync(hook, atime, mtime);
  expect((await d.run("git commit -q --allow-empty -m h")).out).toBe("new hook");
  // a link to itself, that no git reads
  symlinkSync("loop", join(git, "hooks", "loop"));
  expect((await d.run("git -c core.hooksPath=/dev/null log -1 --format=%s")).out).toBe("h");
  chmodSync(hook, 0o644);
  expect((await d.run("git -c advice.ignoredHook=false commit -q --allow-empty -m h")).out).toBe("");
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
    // the layer stays as the doer has it until then
    commit(w.repo, "main goes on");
    expect(await d.run("git log -1 --format=%s; git log -1 --format=%s main")).toEqual({ status: 0, out: "five\n3", say: expect.stringContaining("not outside yet") });
    MOST.objects = most;
    expect([(await d.run("git commit -q --allow-empty -m six")).say, g(w.repo, "log", "-2", "--format=%s", "mine"), (await d.run("git log -1 --format=%s main")).out, said(w.repo, "fsck", "--full", "--no-dangling")]).toEqual(["", "six\nfive", "main goes on", ""]);
  } finally { MOST.objects = most; }
});

inBox("a name with a space at its end or its start is that name", async () => {
  const w = world(), odd = join(w.home, "odd ");
  g(w.repo, "worktree", "add", "-q", "-b", "odd", odd); g(w.repo, "config", "core.hooksPath", " hooks");
  const d = w.open(odd);
  expect((await d.run("echo x > ' hooks/pre-commit'")).status).not.toBe(0);
  expect([existsSync(join(odd, " hooks")), existsSync(join(odd, "hooks"))]).toEqual([true, false]);
  expect([(await d.run("git commit -q --allow-empty -m o")).say, w.tip("odd")]).toEqual(["", "o"]);
});
