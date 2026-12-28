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
  // what becomes of the commit is the layer's (doer-git.test.ts)
  expect(w.run("echo x > new.txt && git add -A && git commit -qm x && git log -1 --format='%s %an'").stdout).toBe("x t\n");
  expect(readFileSync(join(w.tree, "new.txt"), "utf8")).toBe("x\n");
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
