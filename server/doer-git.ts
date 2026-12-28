// The git folder of a doer's box (server/doer-box.ts). The doer works on a git folder of its own in the place of the repository's, and what git changes in
// there is changed for the doer alone. Its objects borrow from the real ones. It goes one way each: before a command the branches in there are those outside,
// whatever they were; after it one step takes over what is meant to come out: the new objects, and the one branch that the worktree is on. Outside always
// wins, and what the doer had else is kept in there under a name of its own (refs/mission/kept), as its stash is. The step reads nothing of that folder as a
// repository outside a box: a box gives it the branch and one pack, and git outside checks each object of it.
// (A plain folder, no overlayfs: the end of a box with one that can be written waits until the whole disk is written, seconds on a busy machine.)
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Ran { code: number | null; out: Buffer; err: string; over?: boolean }
/** Runs a program to its end. most: more bytes of output than this end it (over). */
export const ranIn = (env: NodeJS.ProcessEnv, cmd: readonly string[], input?: string | Buffer, most = Infinity): Promise<Ran> => new Promise((ok, no) => {
  const c = spawn(cmd[0]!, cmd.slice(1), { stdio: ["pipe", "pipe", "pipe"], env }), out: Buffer[] = [], err: Buffer[] = [];
  let size = 0, over = false;
  c.on("error", no); c.stderr.on("data", (d: Buffer) => err.push(d)); c.stdin.on("error", () => { /* it ended before it read all */ }); c.stdin.end(input);
  c.stdout.on("data", (d: Buffer) => { size += d.length; if (size > most) { over = true; out.length = 0; c.kill("SIGKILL"); } else out.push(d); });
  c.on("close", (code) => ok({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString(), over }));
});

/** What one step takes over at most, and how many seconds a command waits for one of another session. */
export const MOST = { bytes: 256 * 1024 * 1024, objects: 200_000, wait: 60 };
const MARK = "mission-layer", REAL = "/run/repo", EXPORT = "/run/real", ID = /^[0-9a-f]{16}$/, FORMAT = "--format=%(objectname) %(refname) %(symref)", PLAIN = { PATH: "/usr/bin:/bin" };
/** seen: the branches and tags outside as the last command found them, a line of FORMAT each; own: those that are the doer's to rewrite, null before its
 *  first command; rest: the other files of the real git folder, as they were taken. */
interface State { seen: string; own: string[] | null; rest: string }
export interface Place { top: string; own: string; common: string }
/** hold: one command of this worktree at a time, whichever session asks. before: throws when the command must not run. Both say what the doer has to know. */
export interface Layer { args: (exporting?: boolean) => string[]; lock: string; hold: <T>(f: () => Promise<T>) => Promise<T>; before: () => Promise<string>; after: () => Promise<string>; open: () => boolean }
// what no side takes: refs of one worktree alone, in its own folder; and the doer's own in the layer, its stash and what is kept
const APART = "refs/(bisect|worktree|rewritten)/", OURS = "refs/(stash|mission/kept/[0-9TZ]+-[0-9]+)";
/** Into the layer, in a box: its branches and tags become those of the lines that come in, all in one file. $1: also config, hooks and the like as they are
 *  outside; what is large there is only shown. $2: the time, for the names of what is kept. $3: where the doer's branch was, if it is gone outside. */
const TAKE_IN = `export LC_ALL=C GIT_NO_REPLACE_OBJECTS=1; w=$PWD; cd "$0" || exit 1; mkdir -p refs; rm -f ./*.lock; git() { command git -C "$w" "$@"; }
if [ -n "$1" ]; then for f in ${REAL}/*; do n=\${f##*/}; case $n in objects|refs|packed-refs|worktrees|logs|*.lock) ;; modules|lfs) [ -e $n ] || ln -s "$f" $n;; *) rm -rf "./$n"; cp -r "$f" .;; esac; done; [ -e ${REAL}/shallow ] || rm -f shallow; fi
all=$(cat); out=$(sed -n 's/ $//p' <<<"$all"); had=$(git for-each-ref '${FORMAT}' | grep -Ev ' ${APART}' | sed -n 's/ $//p'); ours=$(grep -E ' ${OURS}$' <<<"$had")
h=$(git symbolic-ref -q HEAD); if [ -n "$h" ] && ! cut -d' ' -f2 <<<"$all" | grep -qxF -- "$h"; then
  v=$3; while read -r a b; do [ "$b" != "$h" ] || v=$a; done <<<"$had"; [ -z "$v" ] || { git update-ref --no-deref -m "mission: no such branch outside" HEAD "$v" && echo "off $v"; }; fi
not=$(printf '%s\n' "$out" "$ours" | sed -nE 's/^([0-9a-f]+) .*/^\\1/p'; git symbolic-ref -q HEAD >/dev/null || echo "^$(git rev-parse HEAD)")
n=0; kept=; while read -r a b; do [ -n "$a" ] || continue
  if [ "$(git cat-file -t "$a")" = commit ]; then u=$(printf '%s\n' "$a" "$not" | git rev-list -n1 --ignore-missing --stdin) || u=x; [ -n "$u" ] || continue; elif grep -qxF -- "^$a" <<<"$not"; then continue; fi
  k=refs/mission/kept/$2-$((++n)); kept=$(printf '%s\n' "$kept" "$a $k"); not=$(printf '%s\n' "$not" "^$a"); echo "kept $k $b"; done < <(grep -vxF -f <(printf '%s\n' "$out" "$ours") <<<"$had")
rm -rf packed-refs.new; [ ! -d packed-refs ] || rm -rf packed-refs; printf '%s\n' "$out" "$ours" "$kept" | sed '/^$/d' > packed-refs.new && mv -f packed-refs.new packed-refs || exit 1
rm -rf refs; mkdir -p refs/heads refs/tags; find logs/refs -mindepth 1 ! -path logs/refs/stash -delete 2>/dev/null
while read -r a b c; do [ -z "$c" ] || { mkdir -p "\${b%/*}"; echo "ref: $c" > "$b"; }; done <<<"$all"; true`;
/** Out of it: the commit it is on, its branches and tags, an empty line, then one pack of the objects that the real folder does not have. */
const GIVE_OUT = `set -o pipefail; export GIT_NO_REPLACE_OBJECTS=1; git rev-parse -q --verify HEAD || echo; git for-each-ref '${FORMAT}'; echo
git cat-file --batch-all-objects --batch-check='%(objectname)' 2>/dev/null | GIT_OBJECT_DIRECTORY=${EXPORT}/objects git cat-file --batch-check='%(objectname)' | sed -n 's/ missing$//p' | git pack-objects -q --stdout`;
const words = (f: string): string => { try { return readFileSync(f, "utf8").replace(/\n$/, ""); } catch { return ""; } };
// git's names are bytes: each sign here is one of them, so a name goes back as it came
const raw = (b: Buffer): string => b.toString("latin1").replace(/\n$/, ""), shown = (ref: string): string => Buffer.from(ref.replace(/^refs\/heads\//, ""), "latin1").toString(), first = (s: string): string => s.trim().split("\n")[0]!.slice(0, 200);
const HIS = new RegExp(` (${APART}|${OURS} )`), both = (list: string): string => list.split("\n").filter((l) => l !== "" && !HIS.test(l)).join("\n"), of = (list: string, ref: string): string | undefined => list.split("\n").find((l) => l.split(" ")[1] === ref)?.split(" ")[0];

/** Where the layers lie: in the home, which no box shows. */
export const layersIn = (env: NodeJS.ProcessEnv): string => join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "mission", "doer-git");
/** Takes the layers away whose worktree is gone: its repository is there and has no such worktree, or another under that name. The worktree's own git folder
 *  names its layer. All else stays, such as one whose repository was moved: it opens there again. */
export function sweep(root: string): void {
  for (const id of existsSync(root) ? readdirSync(root).filter((n) => ID.test(n)) : []) {
    const own = words(join(root, id, "of")), gone = (): boolean => { try { return readFileSync(join(own, MARK), "utf8").trim() !== id; } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; } };
    if (own !== "" && gone() && spawnSync("git", ["--git-dir", dirname(dirname(own)), "worktree", "list"], { env: PLAIN }).status === 0) rmSync(join(root, id), { recursive: true, force: true });
  }
}

/** The layer of this worktree, made when there is none. box: what bwrap is given for a command with these binds in the place of the git folder. */
export function layerOf(at: Place, root: string, box: (git: string[]) => string[]): Layer {
  let id = words(join(at.own, MARK));
  if (!ID.test(id)) writeFileSync(join(at.own, MARK), (id = randomBytes(8).toString("hex")) + "\n");
  const dir = join(root, id), file = join(dir, "state.json"), cut = join(dir, "open");
  // written only when it says something new: a file that takes the place of another waits for the disk
  const put = (f: string, s: string): void => { if (s !== words(f)) { writeFileSync(f + ".new", s + "\n"); renameSync(f + ".new", f); } };
  if (!existsSync(dir)) {
    // whole at once, or a sweep beside it takes it for one whose worktree is gone
    const part = dir + ".new";
    rmSync(part, { recursive: true, force: true });
    for (const d of ["git/objects", "git/worktrees", "objects/info", "objects/pack"]) mkdirSync(join(part, d), { recursive: true });
    writeFileSync(join(part, "of"), at.own + "\n"); writeFileSync(join(part, "objects", "info", "alternates"), REAL + "/objects\n"); writeFileSync(join(part, "state.json"), JSON.stringify({ seen: "", own: null, rest: "" }) + "\n");
    renameSync(part, dir);
  }
  // the repository was moved, and this is where it is now
  put(join(dir, "of"), at.own);
  const read = (): State | null => { try { return JSON.parse(words(file)); } catch { return null; } }, save = (s: State): void => put(file, JSON.stringify(s));
  const restNow = (): string => readdirSync(at.common).filter((f) => !/^(objects|refs|packed-refs|worktrees|logs|modules|lfs|index|COMMIT_EDITMSG|ORIG_HEAD|FETCH_HEAD|.*\.lock)$/.test(f)).sort().map((f) => { const s = statSync(join(at.common, f), { throwIfNoEntry: false }); return s ? `${f} ${s.mtimeMs} ${s.size}` : ""; }).join();
  // where the real one is not at its place, git sees the doer's own objects alone: so the step knows which they are
  const args = (exporting = false): string[] => ["--bind", join(dir, "git"), at.common, "--bind", join(dir, "objects"), join(at.common, "objects"), "--ro-bind", at.common, exporting ? EXPORT : REAL,
    // held: where the binds go may not be the doer's to move between two boxes. What it changes of other worktrees lives for one command
    "--overlay-src", join(at.common, "worktrees"), "--tmp-overlay", join(at.common, "worktrees"), "--bind", at.own, at.own, "--ro-bind", join(at.own, MARK), join(at.own, MARK)];
  const lock = join(dir, "lock"), inBox = (cmd: string, a: string[], input = "", exporting = false) => ranIn(PLAIN, ["flock", "-F", lock, "bwrap", ...box(args(exporting)), "--", "bash", "-c", cmd, ...a], Buffer.from(input, "latin1"), MOST.bytes);
  const git = (a: string[], input?: Buffer) => ranIn({ ...PLAIN, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1" }, ["git", "-c", "core.hooksPath=/dev/null", "--git-dir", at.common, ...a], input);
  const outside = async (): Promise<string> => {
    const r = await git(["for-each-ref", FORMAT]);
    if (r.code !== 0) throw new Error("git does not read the branches: " + first(r.err));
    return both(raw(r.out));
  };
  const headNow = async (): Promise<string> => raw((await ranIn(PLAIN, ["git", "-C", at.top, "symbolic-ref", "-q", "HEAD"])).out);
  // the layer's branches and tags become those outside; what it had else is kept. has: those it has now. off: the doer's branch is gone
  let off = false;
  const takeIn = async (s: State, has: string | null): Promise<string> => {
    const now = await outside(), rest = restNow(), head = await headNow();
    off = false;
    let say = "";
    if (now !== has || rest !== s.rest) {
      const time = new Date().toISOString().replace(/[-:]|\.\d+/g, ""), r = await inBox(TAKE_IN, [at.common, has === null || rest !== s.rest ? "rest" : "", time, of(s.seen, head) ?? ""], now + "\n");
      if (r.code !== 0) throw new Error("the box does not start: " + first(r.err));
      for (const [what, k = "", ref = ""] of raw(r.out).split("\n").map((l) => l.split(" "))) {
        if (what === "off") { off = true; say += `\nMission: there is no branch ${shown(head)} outside any more, and it stays so. You are on its last commit, ${k}, and on no branch: go on with git switch -c <new name>`; }
        else if (what === "kept") say += `\nMission: what you had on ${shown(ref)} is not outside. It is kept here as ${k}: go on from it with git switch -c <new name> ${k}`;
      }
    }
    save({ ...s, seen: now, rest });
    return say.trim();
  };

  const before = async (): Promise<string> => {
    // the last command was cut before its step, or the step could not do it: first that. When it still cannot, the layer stays as the doer has it
    off = false;
    const told = existsSync(cut) ? await after() : "", gone = off;
    if (existsSync(cut)) return told;
    const s = read(), say = [told, await takeIn({ seen: s?.seen ?? "", rest: s?.rest ?? "", own: s === null ? [] : s.own ?? [await headNow()] }, s?.own ? s.seen : null)].filter((x) => x !== "").join("\n");
    if (gone || off) throw new Error(say + "\nThis command did not run.");
    mkdirSync(cut, { recursive: true });
    return say;
  };

  /** What the doer did comes out: its objects, and the branch it is on. "" when there is nothing to say. */
  const not = (why: string): string => `Mission: what git did here is not outside yet: ${why}`;
  const step = async (s: State): Promise<string> => {
    const r = await inBox(GIVE_OUT, [], "", true), end = r.out.indexOf("\n\n"), pack = r.out.subarray(end + 2), [sha = "", ...list] = r.out.subarray(0, Math.max(end, 0)).toString("latin1").split("\n");
    if (r.over === true) return not(`more than ${MOST.bytes / 1024 / 1024} MB of new objects`);
    if (r.code !== 0 || !/^([0-9a-f]{40,64})?$/.test(sha) || pack.subarray(0, 4).toString() !== "PACK") return not(first(r.err) || "its git does not answer");
    const count = pack.readUInt32BE(8);
    if (count > MOST.objects) return not(`${count} new objects, more than ${MOST.objects}`);
    if (count > 0) {
      const got = await git(count > 100 ? ["index-pack", "--stdin", "--strict"] : ["unpack-objects", "-q", "--strict"], pack);
      if (got.code !== 0) return not(first(got.err));
    }
    const ref = await headNow(), was = of(s.seen, ref), now = of(await outside(), ref), name = shown(ref), own = s.own ?? [];
    let say = "", next = s;
    if (sha !== "" && ref.startsWith("refs/heads/") && sha !== now && !(sha === was && now === undefined)) {
      const elsewhere = raw((await git(["worktree", "list", "--porcelain"])).out).split("\n\n").some((t) => t.split("\n").includes("branch " + ref) && t.split("\n")[0] !== "worktree " + Buffer.from(at.top).toString("latin1"));
      if (now !== was) say = now === undefined ? "" : `Mission: somebody moved ${name} outside, to ${now}. It stays there`;
      else if (elsewhere) say = `Mission: another worktree is on ${name}, so it stays there as it is`;
      else if (was !== undefined && !own.includes(ref) && (await git(["merge-base", "--is-ancestor", was, sha])).code !== 0) say = `Mission: you did not begin on ${name} nor make it, so it takes only commits that come after its last one`;
      else {
        // written first: a step that is cut here knows at its next start that the branch is the doer's
        if (was === undefined) save(next = { ...s, own: [...own.filter((x) => x !== ref), ref] });
        const did = await git(["update-ref", "-m", "from the doer's box", "--stdin"], Buffer.from(`update ${ref} ${sha} ${was ?? "0".repeat(sha.length)}\n`, "latin1"));
        if (did.code !== 0) { say = `Mission: git outside did not take ${name}: ${first(did.err)}`; next = s; }
      }
    }
    const kept = await takeIn(next, both(list.join("\n")));
    rmSync(cut, { recursive: true, force: true });
    return [say, kept].filter((x) => x !== "").join("\n");
  };
  const after = async (): Promise<string> => { const s = read(); if (s !== null) return step(s).catch((e: unknown) => not(e instanceof Error ? e.message : String(e))); rmSync(cut, { recursive: true, force: true }); return ""; };
  // held by a process that ends with this one
  const hold = async <T>(f: () => Promise<T>): Promise<T> => {
    const c = spawn("flock", ["-F", "-w", String(MOST.wait), join(dir, "turn"), "sh", "-c", "echo; exec cat"], { stdio: ["pipe", "pipe", "ignore"], env: PLAIN });
    c.stdin.on("error", () => { /* it is gone */ });
    if (!await new Promise<boolean>((ok) => { c.stdout.once("data", () => ok(true)); c.on("error", () => ok(false)); c.on("close", () => ok(false)); })) throw new Error(`Mission: another session works in this worktree, and its command has not ended for ${MOST.wait} seconds. This command did not run: run it again when that one is done`);
    try { return await f(); } finally { c.stdin.end(); }
  };
  return { args, lock, hold, before, after, open: () => existsSync(cut) };
}
