// The box of a doer whose harness has no limits of its own (server/doer-box.ts), with the real bwrap: what can be done in it, what
// cannot, and a check that runs in one. A machine that makes no box skips those: there Mission runs nothing of such a doer.
import { afterEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { boxAt, boxedCheck, boxTmp, BWRAP_ENV, endTmp } from "../server/doer-box.ts";

const roots: string[] = [], tmps: string[] = [];
afterEach(() => { for (const t of tmps.splice(0)) endTmp(t); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const boxes = spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"], { env: BWRAP_ENV }).status === 0, inBox = boxes ? test : test.skip;

function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "doer-box-"))), repo = join(home, "repo"), tree = join(home, "trees", "x");
  roots.push(home);
  const g = (d: string, ...a: string[]): string => execFileSync("git", ["-C", d, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  for (const d of [repo, join(home, "other"), join(home, "trees"), join(home, "tool")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, "login"), "made up"); writeFileSync(join(home, "tool", "t"), "a tool");
  g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.name", "t"); g(repo, "config", "user.email", "t@example.invalid");
  writeFileSync(join(repo, "a.txt"), "one\n"); g(repo, "add", "."); g(repo, "commit", "-qm", "a"); g(repo, "worktree", "add", "-q", "-b", "x", tree);
  const run = (cmd: string, read: string[] = []) => { const tmp = boxTmp(); tmps.push(tmp); return spawnSync("bwrap", [...boxAt(tree, { read }, tmp, [], home).args(), "--", "bash", "-c", cmd], { env: BWRAP_ENV, encoding: "utf8" }); };
  return { home, repo, tree, g, run };
}

inBox("in the box: the worktree and a commit; no login, no other folder, no network, and git's config and hooks stay as they are", async () => {
  const w = world(), at = (cmd: string) => w.run(cmd).status === 0;
  expect(at("echo x > new.txt && git add -A && git commit -qm x")).toBe(true);
  expect([readFileSync(join(w.tree, "new.txt"), "utf8"), w.g(w.tree, "log", "-1", "--format=%s %an").trim()]).toEqual(["x\n", "x t"]);
  symlinkSync(join(w.home, "other"), join(w.tree, "link"));
  for (const cmd of ["cat ../../login", `cat ${w.home}/login`, `cat ${w.home}/tool/t`, `echo x > ${w.home}/other/f`, "echo x > link/f", "echo gitdir: /x > .git", "rm .git"]) expect([cmd, at(cmd)]).toEqual([cmd, false]);
  expect(w.run(`cat ${w.home}/tool/t`, ["~/tool"]).stdout).toBe("a tool");
  expect(w.run(`echo x > ${w.home}/tool/t`, ["~/tool"]).status).not.toBe(0);
  const config = readFileSync(join(w.repo, ".git", "config"), "utf8");
  w.run(`git config user.name other; mkdir -p ${w.repo}/.git/hooks; echo x > ${w.repo}/.git/hooks/pre-commit; echo x > a-file-of-the-doer`);
  expect([readFileSync(join(w.repo, ".git", "config"), "utf8"), existsSync(join(w.repo, ".git", "hooks", "pre-commit")), existsSync(join(w.tree, "a-file-of-the-doer"))]).toEqual([config, false, true]);
  let calls = 0;
  const s = createServer((c) => { calls++; c.end(); });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const port = (s.address() as { port: number }).port;
  expect(at(`echo > /dev/tcp/127.0.0.1/${port}`)).toBe(false);
  await new Promise((ok) => s.close(ok));
  expect(calls).toBe(0);
});

inBox("a check in the box gives its own exit code and words, and its time ends it", async () => {
  const w = world();
  for (const [cmd, seconds, want] of [["echo 'it is so'; exit 3", "20", { rc: 3, out: "it is so" }], ["cat a.txt", "20", { rc: 0, out: "one" }], ["sleep 20", "1", { rc: 124, out: "" }]] as const) {
    const b = await boxedCheck(w.tree, cmd, {});
    if ("why" in b) throw new Error(b.why);
    expect(await runCheckProcess(w.tree, b.cmd, seconds)).toEqual(want);
    b.end();
  }
});

test("no box: a folder that is no worktree of its own, a config that opens the home or a file of keys, a repository with a config for each worktree", async () => {
  const w = world(), why = async (dir: string, words = {}) => { const b = await boxedCheck(dir, "true", words); return "why" in b ? b.why : ""; };
  expect(await why(w.repo)).toBe("it works in a git worktree only");
  expect(await why(w.home)).toBe("it works in a git worktree only");
  const keys = join(w.home, "keys", "auth.json"), args = (read: string[]) => () => boxAt(w.tree, { read }, "/tmp", [keys], w.home);
  for (const r of ["~", "/", "~/keys", "~/keys/auth.json", "tool", "~/tool/../keys", w.home + "/"]) expect(args([r])).toThrow("the config lets it read ");
  expect(args(["~/tool", "~/key"])).not.toThrow();
  mkdirSync(join(w.tree, "sub"));
  expect(await why(join(w.tree, "sub"))).toBe("it works in the top folder of a worktree only");
  w.g(w.repo, "config", "extensions.worktreeConfig", "true");
  expect(await why(w.tree)).toBe("extensions.worktreeConfig is on in this repository");
});

/** A repository with more in it: a branch that another worktree is on, one of its own commit only, a detached worktree and a staged file that nothing else holds. */
function busy(packed: boolean) {
  const w = world(), at = (d: string, f: string) => { writeFileSync(join(d, f), f); w.g(d, "add", "."); w.g(d, "commit", "-qm", f); };
  const other = join(w.home, "trees", "other"), lone = join(w.home, "trees", "lone");
  w.g(w.repo, "branch", "free"); w.g(w.repo, "tag", "v1");
  if (packed) w.g(w.repo, "pack-refs", "--all"); else if (existsSync(join(w.repo, ".git", "packed-refs"))) throw new Error("it is packed");
  w.g(w.repo, "worktree", "add", "-q", "-b", "other", other); at(other, "o");
  w.g(w.repo, "worktree", "add", "-q", "--detach", lone); at(lone, "l"); writeFileSync(join(lone, "staged"), "only here"); w.g(lone, "add", ".");
  const seen = (): Record<string, string> => ({ refs: w.g(w.repo, "for-each-ref"), trees: w.g(w.repo, "worktree", "list", "--porcelain"), fsck: w.g(w.repo, "fsck", "--full", "--no-dangling"), staged: w.g(lone, "show", ":staged"), config: w.g(w.repo, "config", "--list", "--local"),
    status: [w.repo, other, lone].map((d) => w.g(d, "status", "--short", "--branch")).join() });
  return { ...w, other, lone, seen };
}

for (const packed of [true, false]) inBox(`what git does half in the box does not happen at all: every branch, worktree and object outside stays (${packed ? "with" : "without"} packed-refs)`, () => {
  const w = busy(packed), before = w.seen();
  for (const cmd of ["git pack-refs --all", "git gc", "git gc --prune=now", "git maintenance run", "git branch -m other away", "git branch -m main away", "git worktree prune; git branch -D other", "git worktree prune; git reflog expire --expire=now --all; git prune --expire=now",
    "git worktree remove --force ../other", "git worktree prune; git repack -ad", "git config core.hooksPath x", "git fetch --depth 1 file://$PWD main"]) { w.run(cmd); expect([cmd, w.seen()]).toEqual([cmd, before]); }
  // and the daily work goes on
  const did = w.run("git branch new && git branch gone && git branch -D gone && echo y > y && git add y && git commit -qm y");
  expect([did.status, w.g(w.repo, "log", "-1", "--format=%s", "x").trim(), w.g(w.repo, "branch", "--format=%(refname:short)", "--list", "new", "gone").trim()]).toEqual([0, "y", "new"]);
});

inBox("a commit in a repository with so many loose objects that git would pack them by itself: no word of it, and every branch stays", () => {
  const w = busy(false), refs = () => w.g(w.repo, "for-each-ref", "--exclude=refs/heads/x");
  // it packs the branches only when many of them are files
  for (let i = 0; i < 40; i++) w.g(w.repo, "branch", "b" + i);
  const before = refs();
  const blobs = Array.from({ length: 9000 }, (_, i) => { const s = "made up " + i; return `blob\ndata ${s.length}\n${s}\n`; }).join("");
  execFileSync("git", ["-C", w.repo, "-c", "fastimport.unpackLimit=100000", "fast-import", "--quiet"], { input: blobs });
  // git guesses the number from this one folder: more than 27 there is more than 6700 in all
  expect(readdirSync(join(w.repo, ".git", "objects", "17")).length).toBeGreaterThan(27);
  const did = w.run("echo y > y && git add y && git commit -qm y; sleep 3");
  expect([did.stdout, did.stderr, refs(), w.g(w.repo, "log", "-1", "--format=%s", "x").trim(), readdirSync(join(w.repo, ".git", "objects", "17")).length > 27]).toEqual(["", "", before, "y", true]);
});

inBox("no file outside comes in by a link that the doer leaves for the next command", () => {
  const w = busy(true), secret = join(w.home, "login"), ref = join(w.repo, ".git", "refs", "heads", "other"), tmp = boxTmp();
  tmps.push(tmp);
  w.g(w.repo, "pack-refs", "--all");
  const box = boxAt(w.tree, {}, tmp, [], w.home), run = (cmd: string) => spawnSync("bwrap", [...box.args(), "--", "bash", "-c", cmd], { env: BWRAP_ENV, encoding: "utf8" });
  run(`ln -s ${secret} ${ref}; for f in /tmp/* /tmp/.[!.]*; do ln -sf ${secret} $f; done`);
  expect(run(`cat ${ref} ${w.repo}/.git/packed-refs /tmp/* /tmp/.[!.]* .git; true`).stdout).not.toContain("made up");
});

inBox("hooks that lie in the worktree (core.hooksPath) cannot be written, moved away or made: nothing of the doer runs with the lead's next commit", () => {
  for (const there of [true, false]) {
    const w = world(), mark = join(w.home, "ran"), hook = `#!/bin/sh\necho x >> ${mark}\n`;
    w.g(w.repo, "config", "core.hooksPath", ".tools/hooks");
    if (there) { mkdirSync(join(w.tree, ".tools", "hooks"), { recursive: true }); writeFileSync(join(w.tree, ".tools", "hooks", "note"), "the repository's own"); }
    for (const cmd of ["true", "mkdir -p .tools/hooks", "mv .tools t2; mkdir -p .tools/hooks", "rm -rf .tools; mkdir -p .tools/hooks"]) w.run(`${cmd}; printf '${hook}' > .tools/hooks/pre-commit; chmod +x .tools/hooks/pre-commit`);
    w.g(w.tree, "commit", "-q", "--allow-empty", "-m", "the lead's");
    expect([existsSync(mark), readdirSync(join(w.tree, ".tools", "hooks"))]).toEqual([false, there ? ["note"] : []]);
    expect(w.run("echo z > .tools/z && git add -A && git commit -qm z").status).toBe(0);
  }
  const w = world(), tmp = boxTmp(), why = (p: string) => { w.g(w.repo, "config", "core.hooksPath", p); return () => boxAt(w.tree, {}, tmp, [], w.home).args(); };
  tmps.push(tmp);
  symlinkSync(join(w.home, "other"), join(w.tree, "link"));
  expect(why("link/hooks")).toThrow(`core.hooksPath goes through ${w.tree}/link, which is no folder`);
  expect(why(".")).toThrow("core.hooksPath is the worktree itself");
  expect(why(join(w.home, "other"))).not.toThrow();
});
