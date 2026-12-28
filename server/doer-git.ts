// The git folder of a doer's box (server/doer-box.ts). The doer works on a git folder of its own in the place of the repository's: branches, config,
// hooks and reflogs that git changes in there are changed for the doer alone, whole and lasting. Its objects borrow from the real ones. Outside, one step
// after each command takes over what is meant to come out: the new objects, and the one branch that the worktree is on. The step reads nothing of that
// folder as a repository outside a box: a box gives it the branch and one pack, and git outside checks each object of it.
// (A plain folder, no overlayfs: the end of a box with one that can be written waits until the whole disk is written, seconds on a busy machine.)
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Ran { code: number | null; out: Buffer; err: string; over?: boolean }
/** Runs a program to its end. most: more bytes of output than this end it (over). */
export const ranIn = (env: NodeJS.ProcessEnv, cmd: readonly string[], input?: string | Buffer, most = Infinity): Promise<Ran> => new Promise((ok, no) => {
  const c = spawn(cmd[0]!, cmd.slice(1), { stdio: ["pipe", "pipe", "pipe"], env }), out: Buffer[] = [], err: Buffer[] = [];
  let size = 0, over = false;
  c.on("error", no); c.stderr.on("data", (d: Buffer) => err.push(d)); c.stdin.on("error", () => { /* it ended before it read all */ }); c.stdin.end(input);
  c.stdout.on("data", (d: Buffer) => { size += d.length; if (size > most) { over = true; out.length = 0; c.kill("SIGKILL"); } else out.push(d); });
  c.on("close", (code) => ok({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString(), over }));
});

/** What one step takes over at most. */
export const MOST = { bytes: 256 * 1024 * 1024, objects: 200_000 };
const MARK = "mission-layer", REAL = "/run/repo", EXPORT = "/run/real", ID = /^[0-9a-f]{16}$/;
/** refs: what each branch and tag was outside when the layer took it; own: the branches that are the doer's; head: the one it was on; rest: the other files
 *  of the real git folder, as they were taken. */
interface State { refs: Record<string, string>; own: string[]; head: string; rest: string }
export interface Place { top: string; own: string; common: string }
export interface Layer { args: (exporting?: boolean) => string[]; lock: string; before: () => Promise<void>; after: () => Promise<string>; open: () => boolean }
/** Into the layer, in a box. $2 not empty: config, hooks and the like as they are outside; what is large there is only shown. Then each line is a branch.
 *  p, l: the first time; u, d: as it is outside; c, x: the same, when the doer did not move it. */
const TAKE_IN = `export GIT_DIR="$0"; cd "$0"; if [ -n "$2" ]; then for f in ${REAL}/*; do n=\${f##*/}; case $n in objects|refs|packed-refs|worktrees|*.lock) ;; logs) [ -z "$1" ] || cp -r "$f" .;; modules|lfs) [ -e $n ] || ln -s "$f" $n;; *) rm -rf "./$n"; cp -r "$f" .;; esac; done; [ -e ${REAL}/shallow ] || rm -f shallow; fi
if [ "$1" = new ]; then rm -rf refs; mkdir -p refs/heads refs/tags; exec 3> packed-refs; fi
while read -r k r n o; do case $k in p) echo "$n $r" >&3;; l) git symbolic-ref "$r" "$n";; u) git update-ref "$r" "$n";; d) git update-ref -d "$r";; c) git update-ref "$r" "$n" "$o" && echo "$r";; x) git update-ref -d "$r" "$n" && echo "$r";; esac; done; true`;
/** Out of it: a line with the commit and the branch, then one pack of the objects that the real folder does not have. */
const GIVE_OUT = `set -o pipefail; echo "$(git rev-parse -q --verify HEAD) $(git symbolic-ref -q HEAD)"
git cat-file --batch-all-objects --batch-check='%(objectname)' 2>/dev/null | GIT_OBJECT_DIRECTORY=${EXPORT}/objects git cat-file --batch-check='%(objectname)' | sed -n 's/ missing$//p' | git pack-objects -q --stdout`;
const words = (f: string): string => { try { return readFileSync(f, "utf8").replace(/\n$/, ""); } catch { return ""; } };

/** Where the layers lie: in the home, which no box shows. */
export const layersIn = (env: NodeJS.ProcessEnv): string => join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "mission", "doer-git");
/** Takes the layers away whose worktree is gone. The worktree's own git folder names its layer, so a new worktree with an old name gets a new one. */
export function sweep(root: string): void {
  for (const id of existsSync(root) ? readdirSync(root).filter((n) => ID.test(n)) : [])
    if (words(join(words(join(root, id, "of")), MARK)) !== id) rmSync(join(root, id), { recursive: true, force: true });
}

/** The layer of this worktree, made when there is none. box: what bwrap is given for a command with these binds in the place of the git folder. */
export function layerOf(at: Place, root: string, box: (git: string[]) => string[]): Layer {
  let id = words(join(at.own, MARK));
  if (!ID.test(id)) writeFileSync(join(at.own, MARK), (id = randomBytes(8).toString("hex")) + "\n");
  const dir = join(root, id), file = join(dir, "state.json"), cut = join(dir, "open");
  if (!existsSync(dir)) {
    // whole at once, or a sweep beside it takes it for one whose worktree is gone
    const part = dir + ".new";
    rmSync(part, { recursive: true, force: true });
    for (const d of ["git/objects", "git/worktrees", "objects/info", "objects/pack"]) mkdirSync(join(part, d), { recursive: true });
    writeFileSync(join(part, "of"), at.own + "\n"); writeFileSync(join(part, "objects", "info", "alternates"), REAL + "/objects\n");
    renameSync(part, dir);
  }
  const read = (): State | null => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
  // written only when it says something new: a file that takes the place of another waits for the disk
  const save = (s: State, open: boolean): void => {
    if (JSON.stringify(s) !== words(file)) { writeFileSync(file + ".new", JSON.stringify(s)); renameSync(file + ".new", file); }
    if (open) mkdirSync(cut, { recursive: true }); else rmSync(cut, { recursive: true, force: true });
  };
  const restNow = (): string => readdirSync(at.common).filter((f) => !/^(objects|refs|packed-refs|worktrees|logs|modules|lfs|index|COMMIT_EDITMSG|ORIG_HEAD|FETCH_HEAD|.*\.lock)$/.test(f)).sort().map((f) => { const s = statSync(join(at.common, f), { throwIfNoEntry: false }); return s ? `${f} ${s.mtimeMs} ${s.size}` : ""; }).join();
  // where the real one is not at its place, git sees the doer's own objects alone: so the step knows which they are
  const args = (exporting = false): string[] => ["--bind", join(dir, "git"), at.common, "--bind", join(dir, "objects"), join(at.common, "objects"), "--ro-bind", at.common, exporting ? EXPORT : REAL,
    // held: where the binds go may not be the doer's to move between two boxes. What it changes of other worktrees lives for one command
    "--overlay-src", join(at.common, "worktrees"), "--tmp-overlay", join(at.common, "worktrees"), "--bind", at.own, at.own, "--ro-bind", join(at.own, MARK), join(at.own, MARK)];
  const lock = join(dir, "lock"), inBox = (cmd: string, a: string[], input?: string, exporting = false) => ranIn({ PATH: "/usr/bin:/bin" }, ["flock", "-F", lock, "bwrap", ...box(args(exporting)), "--", "bash", "-c", cmd, ...a], input, MOST.bytes);
  const git = (a: string[], input?: Buffer) => ranIn({ PATH: "/usr/bin:/bin", HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1" }, ["git", "-c", "core.hooksPath=/dev/null", "--git-dir", at.common, ...a], input);
  const refsNow = async (): Promise<{ refs: Record<string, string>; links: [string, string][] }> => {
    const r = await git(["for-each-ref", "--format=%(objectname) %(refname) %(symref)"]);
    if (r.code !== 0) throw new Error("git does not read the branches: " + r.err.trim().slice(0, 200));
    // these are of one worktree alone, and in its own folder
    const all = r.out.toString().split("\n").map((l) => l.split(" ")).filter((x) => x.length === 3 && !/^refs\/(bisect|worktree|rewritten)\//.test(x[1]!));
    return { refs: Object.fromEntries(all.filter((x) => x[2] === "").map((x) => [x[1]!, x[0]!])), links: all.filter((x) => x[2] !== "").map((x) => [x[1]!, x[2]!]) };
  };
  const headNow = async (): Promise<string> => (await ranIn({ PATH: "/usr/bin:/bin" }, ["git", "-C", at.top, "symbolic-ref", "-q", "HEAD"])).out.toString().trim();

  /** What moved outside since the last time comes in. A branch of the doer only when the doer did not move it too: after() says so then. */
  const before = async (): Promise<void> => {
    const { refs, links } = await refsNow(), head = await headNow(), had = read(), rest = restNow(), s: State = had ?? { refs, own: [], head: "", rest };
    // another branch than the doer left it on: somebody outside put the worktree there. Not known when the last step did not end
    if (head !== "" && head !== s.head && !existsSync(cut) && !s.own.includes(head)) s.own.push(head);
    s.head = head;
    const todo = had === null ? [...Object.entries(refs).map(([r, now]) => `p ${r} ${now}`), ...links.map(([r, to]) => `l ${r} ${to}`)]
      : [...new Set([...Object.keys(refs), ...Object.keys(s.refs)])].flatMap((r) => { const now = refs[r], was = s.refs[r]; return now === was || (r === head && !s.own.includes(r)) ? [] : s.own.includes(r) && was !== undefined ? [now === undefined ? `x ${r} ${was}` : `c ${r} ${now} ${was}`] : [now === undefined ? `d ${r}` : `u ${r} ${now}`]; });
    if (had === null || todo.length > 0 || s.rest !== rest) {
      const r = await inBox(TAKE_IN, [at.common, had === null ? "new" : "", had === null || s.rest !== rest ? "rest" : ""], todo.join("\n") + "\n");
      if (r.code !== 0) throw new Error("the box does not start: " + r.err.trim().slice(0, 200));
      const did = new Set(r.out.toString().split("\n"));
      for (const l of todo) { const [k, r] = l.split(" ") as [string, string]; if ((k === "c" || k === "x") && !did.has(r)) continue; if (refs[r] === undefined) delete s.refs[r]; else s.refs[r] = refs[r]; }
    }
    save({ ...s, rest }, true);
  };

  /** What the doer did comes out. "" when all of it is outside, else what the doer has to know. */
  const not = (why: string): string => `Mission: what git did here is not outside yet: ${why}`;
  const after = async (): Promise<string> => {
    const s = read();
    if (s === null) return "";
    const r = await inBox(GIVE_OUT, [], undefined, true), end = r.out.indexOf(10), m = /^([0-9a-f]{40,64}|) (refs\/heads\/\S+|)$/.exec(r.out.subarray(0, Math.max(end, 0)).toString()), pack = r.out.subarray(end + 1);
    if (r.over === true) return not(`more than ${MOST.bytes / 1024 / 1024} MB of new objects`);
    if (r.code !== 0 || m === null || pack.subarray(0, 4).toString() !== "PACK") return not(r.err.trim().split("\n")[0]!.slice(0, 200) || "its git does not answer");
    const count = pack.readUInt32BE(8);
    if (count > MOST.objects) return not(`${count} new objects, more than ${MOST.objects}`);
    if (count > 0) {
      const got = await git(count > 100 ? ["index-pack", "--stdin", "--strict"] : ["unpack-objects", "-q", "--strict"], pack);
      if (got.code !== 0) return not(got.err.trim().split("\n")[0]!.slice(0, 200));
    }
    const [, sha, ref] = m as unknown as [string, string, string];
    let say = "";
    if (sha !== "" && ref !== "") {
      const now = (await refsNow()).refs[ref], was = s.refs[ref], name = ref.slice("refs/heads/".length);
      if (now !== sha) {
        const onIt = now !== undefined && (now === was || (await git(["merge-base", "--is-ancestor", now, sha])).code === 0);
        if (!(now === undefined && was === undefined) && !s.own.includes(ref)) say = `Mission: there is a branch ${name} outside that is not yours, so it stays as it is, and your commits on it are in this box alone. Make one of your own for them: git switch -c <name>`;
        else if (now === undefined ? was !== undefined : !onIt) say = now === undefined ? `Mission: somebody deleted your branch ${name} outside. It stays so. For your commits make another: git switch -c <name>` : `Mission: somebody moved your branch ${name} outside too, to ${now}. It stays there, without your last commits, until yours come after it: git rebase ${now}`;
        else {
          const did = await git(["update-ref", "-m", "from the doer's box", ref, sha, now ?? "0".repeat(sha.length)]);
          if (did.code !== 0) say = not(did.err.trim().split("\n")[0]!.slice(0, 200));
          else { s.refs[ref] = sha; if (!s.own.includes(ref)) s.own.push(ref); }
        }
      } else s.refs[ref] = sha;
    }
    save({ ...s, head: ref }, false);
    return say;
  };
  return { args, lock, before, after: () => after().catch((e: unknown) => not(e instanceof Error ? e.message : String(e))), open: () => existsSync(cut) };
}
