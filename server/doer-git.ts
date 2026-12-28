// The git folder of a doer's box (server/doer-box.ts). The doer works on a git folder of its own in the place of the repository's, and what git changes in
// there is changed for the doer alone. Its objects borrow from the real ones. It goes one way each: before a command the branches in there are those outside,
// whatever they were; after it one step takes over what is meant to come out: the new objects, and the one branch that the worktree is on. Outside always
// wins, and what the doer had else is kept in there under a name of its own (refs/mission/kept), as its stash is. The step reads nothing of that folder as a
// repository outside a box: a box gives it the branch and one pack, and git outside checks each object of it.
// (A plain folder, no overlayfs: the end of a box with one that can be written waits until the whole disk is written, seconds on a busy machine.)
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
 *  first command; rest: the other files of the real git folder, as they were taken; importing: the layer is being made as outside, so what it has says
 *  nothing; wish: the branch that is about to be made outside. After a cut nobody knows who made or deleted a branch meanwhile, so then the doer owns less. */
interface State { seen: string; own: string[] | null; rest: string; importing?: true; wish?: string }
export interface Place { top: string; own: string; common: string }
/** hold: one command of this worktree at a time, whichever session asks. before: throws when the command must not run. Both say what the doer has to know. */
export interface Layer { args: (exporting?: boolean) => string[]; lock: string; hold: <T>(f: () => Promise<T>) => Promise<T>; before: () => Promise<string>; after: () => Promise<string>; open: () => boolean }
// what no side takes: refs of one worktree alone, in its own folder; and the doer's own in the layer, its stash and what is kept
const APART = "refs/(bisect|worktree|rewritten)/", OURS = "refs/(stash|mission/kept/[0-9TZ]+-[0-9a-f]+-[0-9]+)";
// what is not taken as it is: the first have ways of their own, the others are of the main checkout alone
const SKIP = ["objects", "refs", "packed-refs", "worktrees", "logs", "index", "COMMIT_EDITMSG", "ORIG_HEAD", "FETCH_HEAD", "*.lock"], LARGE = ["modules", "lfs"];
/** Into the layer, in a box: its branches and tags become those of the lines that come in, all in one file. $1: also config, hooks and the like as they are
 *  outside; what is large there is only shown. $2: for the names of what is kept. $3: where the doer's branch was, if it is gone outside. $4: name also what
 *  was kept before. Cut anywhere, it can be done again. */
const TAKE_IN = `export LC_ALL=C GIT_NO_REPLACE_OBJECTS=1; w=$PWD; cd "$0" || exit 1; mkdir -p refs; rm -f ./*.lock; git() { command git -C "$w" "$@"; }
if [ -n "$1" ]; then for f in *; do case $f in ${[...SKIP, ...LARGE].join("|")}) ;; *) rm -rf "./$f";; esac; done
  for f in ${REAL}/*; do n=\${f##*/}; case $n in ${SKIP.join("|")}) ;; ${LARGE.join("|")}) [ -e $n ] || ln -s "$f" $n;; *) cp -r "$f" .;; esac; done; fi
all=$(cat); out=$(sed -n 's/ $//p' <<<"$all"); had=$(git for-each-ref '${FORMAT}' | grep -Ev ' ${APART}' | sed -n 's/ $//p'); ours=$(grep -E ' ${OURS}$' <<<"$had")
h=$(git symbolic-ref -q HEAD); if [ -n "$h" ] && ! cut -d' ' -f2 <<<"$all" | grep -qxF -- "$h"; then
  v=$3; while read -r a b; do [ "$b" != "$h" ] || v=$a; done <<<"$had"; [ -z "$v" ] || { git update-ref --no-deref -m "mission: no such branch outside" HEAD "$v" || exit 1; echo "off $v"; }; fi
[ -z "$4" ] || sed -n 's/^[0-9a-f]* \\(refs.mission.kept.*\\)$/again \\1/p' <<<"$ours"
not=$(printf '%s\n' "$out" "$ours" | sed -nE 's/^([0-9a-f]+) .*/^\\1/p'; git symbolic-ref -q HEAD >/dev/null || echo "^$(git rev-parse HEAD)")
n=0; kept=; while read -r a b; do [ -n "$a" ] || continue
  if [ "$(git cat-file -t "$a")" = commit ]; then u=$(printf '%s\n' "$a" "$not" | git rev-list -n1 --ignore-missing --stdin) || u=x; [ -n "$u" ] || continue; elif grep -qxF -- "^$a" <<<"$not"; then continue; fi
  k=refs/mission/kept/$2-$((++n)); kept=$(printf '%s\n' "$kept" "$a $k"); not=$(printf '%s\n' "$not" "^$a"); echo "kept $k $b"; done < <(grep -vxF -f <(printf '%s\n' "$out" "$ours") <<<"$had")
rm -rf packed-refs.new; [ ! -d packed-refs ] || rm -rf packed-refs; printf '%s\n' "$out" "$ours" "$kept" | sed '/^$/d' > packed-refs.new && mv -f packed-refs.new packed-refs || exit 1
find refs -mindepth 1 -delete; mkdir -p refs/heads refs/tags; find logs/refs -mindepth 1 ! -path logs/refs/stash -delete 2>/dev/null
while read -r a b c; do [ -z "$c" ] || { mkdir -p "\${b%/*}"; echo "ref: $c" > "$b"; }; done <<<"$all"; true`;
/** Out of it: the commit and the branch it is on (the commit counts when it is on none: a branch has its own in the list); whether config, hooks and the like are other than outside; its branches and tags; an empty
 *  line; then one pack of the objects that the real folder does not have. */
const GIVE_OUT = `set -o pipefail; export GIT_NO_REPLACE_OBJECTS=1; echo "$(git rev-parse -q --verify HEAD) $(git symbolic-ref -q HEAD)"
diff -rq --no-dereference ${[...SKIP, ...LARGE].map((x) => `-x '${x}'`).join(" ")} "$0" ${EXPORT} >/dev/null 2>&1 && echo same || echo other; git for-each-ref '${FORMAT}'; echo
git cat-file --batch-all-objects --batch-check='%(objectname)' 2>/dev/null | GIT_OBJECT_DIRECTORY=${EXPORT}/objects git cat-file --batch-check='%(objectname)' | sed -n 's/ missing$//p' | git pack-objects -q --stdout`;
const words = (f: string): string => { try { return readFileSync(f, "utf8").replace(/\n$/, ""); } catch { return ""; } };
// git's names are bytes: each sign here is one of them, so a name goes back as it came
const raw = (b: Buffer): string => b.toString("latin1").replace(/\n$/, ""), shown = (ref: string): string => Buffer.from(ref.replace(/^refs\/heads\//, ""), "latin1").toString(), first = (s: string): string => s.trim().split("\n")[0]!.slice(0, 200);
const HIS = new RegExp(` (${APART}|${OURS} )`), both = (list: string): string => list.split("\n").filter((l) => l !== "" && !HIS.test(l)).join("\n"), of = (list: string, ref: string): string | undefined => list.split("\n").find((l) => l.split(" ")[1] === ref)?.split(" ")[0];

/** Where the layers lie: in the home, which no box shows. */
export const layersIn = (env: NodeJS.ProcessEnv): string => join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "mission", "doer-git");

/** The layer of this worktree, made when there is none. box: what bwrap is given for a command with these binds in the place of the git folder. */
export function layerOf(at: Place, root: string, box: (git: string[]) => string[]): Layer {
  // each is made whole under a name of its own, then put at its place once: of two sessions that open at the same time both have the first one's
  const mark = join(at.own, MARK), part = (f: string): string => `${f}.${randomBytes(4).toString("hex")}.new`;
  const once = (f: () => void): void => { try { f(); } catch (e) { if (!["EEXIST", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e; } };
  if (!existsSync(mark)) { const p = part(mark); writeFileSync(p, randomBytes(8).toString("hex") + "\n"); once(() => linkSync(p, mark)); rmSync(p); }
  const id = words(mark), dir = join(root, id), file = join(dir, "state.json"), cut = join(dir, "open");
  if (!ID.test(id)) throw new Error(`${mark} does not name the git folder of a doer: look at it, then remove it`);
  // written only when it says something new: a file that takes the place of another waits for the disk
  const put = (f: string, s: string): void => { if (s !== words(f)) { const p = part(f); writeFileSync(p, s + "\n"); renameSync(p, f); } };
  if (!existsSync(dir)) {
    const p = part(dir);
    for (const d of ["git/objects", "git/worktrees", "objects/info", "objects/pack"]) mkdirSync(join(p, d), { recursive: true });
    writeFileSync(join(p, "objects", "info", "alternates"), REAL + "/objects\n"); writeFileSync(join(p, "state.json"), JSON.stringify({ seen: "", own: null, rest: "" }) + "\n");
    once(() => renameSync(p, dir)); rmSync(p, { recursive: true, force: true });
  }
  // for the person who takes layers away (nothing here does): the worktree it is of, and which repository that was, also when another one comes to its place
  const { ino, birthtimeMs } = statSync(at.common);
  put(join(dir, "of"), at.own); put(join(dir, "repository"), `${ino} ${birthtimeMs}`);
  const read = (): State | null => { try { return JSON.parse(words(file)); } catch { return null; } }, save = (s: State): void => put(file, JSON.stringify(s));
  const inside = (d: string): string[] => { try { return readdirSync(join(at.common, d)); } catch { return []; } };
  const restNow = (): string => [...inside("").filter((f) => ![...SKIP, ...LARGE].includes(f) && !f.endsWith(".lock")), ...inside("hooks").map((f) => "hooks/" + f)].sort().map((f) => { const s = (f.startsWith("hooks/") ? lstatSync : statSync)(join(at.common, f), { throwIfNoEntry: false }); return s ? `${f} ${s.ctimeMs} ${s.size}` : ""; }).join();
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
  // the layer's branches and tags become those outside; what it had else is kept. has: those it has now, null when nobody knows. again: name all that is
  // kept, once for each session, as one that was cut may not have told it. off: the doer's branch is gone
  let off = false, named = false;
  const takeIn = async (s: State, has: string | null, again: boolean): Promise<string> => {
    const now = await outside(), rest = restNow(), head = await headNow();
    off = false;
    let say = "";
    if (now !== has || rest !== s.rest || again) {
      save({ seen: s.seen, own: [], rest: s.rest, importing: true });
      const name = new Date().toISOString().replace(/[-:]|\.\d+/g, "") + "-" + randomBytes(3).toString("hex"), r = await inBox(TAKE_IN, [at.common, has === null || rest !== s.rest || again ? "rest" : "", name, of(s.seen, head) ?? "", again ? "again" : ""], now + "\n");
      const all: string[] = [];
      if (r.code !== 0) throw new Error("git in the box cannot be made as it is outside: " + first(r.err));
      for (const [what, k = "", ref = ""] of raw(r.out).split("\n").map((l) => l.split(" "))) {
        if (what === "off") { off = true; say += `\nMission: there is no branch ${shown(head)} outside any more, and it stays so. You are on its last commit, ${k}, and on no branch: go on with git switch -c <new name>`; }
        else if (what === "again") all.push(k);
        else if (what === "kept") say += `\nMission: what you had on ${shown(ref)} is not outside. It is kept here as ${k}: go on from it with git switch -c <new name> ${k}`;
      }
      if (all.length > 0) say += `\nMission: kept here from before: ${all.join(", ")}`;
    }
    // a branch that went away outside is nobody's: who makes it again may be another
    save({ seen: now, own: (s.own ?? []).filter((x) => of(now, x) !== undefined), rest });
    return say.trim();
  };

  const before = async (): Promise<string> => {
    // the last command was cut before its step, or the step could not do it: first that. When it still cannot, the layer stays as the doer has it
    off = false;
    const told = existsSync(cut) ? await after() : "", gone = off;
    if (existsSync(cut)) { if (read()?.importing) throw new Error(told + "\nThis command did not run."); return told; }
    const s = read(), say = [told, await takeIn({ seen: s?.seen ?? "", rest: s?.rest ?? "", own: s === null ? [] : s.own ?? [await headNow()] }, s?.own && !s.importing ? s.seen : null, !named)].filter((x) => x !== "").join("\n");
    named = true;
    if (gone || off) throw new Error(say + "\nThis command did not run.");
    mkdirSync(cut, { recursive: true });
    return say;
  };

  /** What the doer did comes out: its objects, and the branch it is on. "" when there is nothing to say. */
  const not = (why: string): string => `Mission: what git did here is not outside yet: ${why}`;
  const step = async (s: State): Promise<string> => {
    // what the last command did was taken over before that import began
    if (s.importing) { const say = await takeIn(s, null, false); rmSync(cut, { recursive: true, force: true }); return say; }
    const r = await inBox(GIVE_OUT, [at.common], "", true), end = r.out.indexOf("\n\n"), pack = r.out.subarray(end + 2), [head = "", rest = "", ...list] = r.out.subarray(0, Math.max(end, 0)).toString("latin1").split("\n"), [detached = "", on = ""] = head.split(" "), sha = on === "" ? detached : of(list.join("\n"), on) ?? "";
    if (r.over === true) return not(`more than ${MOST.bytes / 1024 / 1024} MB of new objects`);
    if (r.code !== 0 || !/^([0-9a-f]{40,64})?$/.test(sha) || pack.subarray(0, 4).toString() !== "PACK") return not(first(r.err) || "its git does not answer");
    const count = pack.readUInt32BE(8);
    if (count > MOST.objects) return not(`${count} new objects, more than ${MOST.objects}`);
    if (count > 0) {
      const got = await git(count > 100 ? ["index-pack", "--stdin", "--strict"] : ["unpack-objects", "-q", "--strict"], pack);
      if (got.code !== 0) return not(first(got.err));
    }
    const ref = await headNow(), out = await outside(), was = of(s.seen, ref), now = of(out, ref), name = shown(ref), own = s.own ?? [];
    let say = "", next: State = { seen: s.seen, own, rest: rest === "same" ? s.rest : "" };
    // somebody put the worktree on another branch since the box looked: its commits are not for that one. A step that was cut around the making of this branch: it
    // was made and is gone again, or it was not; nothing makes it now
    if (sha !== "" && ref === on && !(s.wish === ref && now === undefined) && ref.startsWith("refs/heads/") && sha !== now && !(sha === was && now === undefined)) {
      const elsewhere = raw((await git(["worktree", "list", "--porcelain"])).out).split("\n\n").some((t) => t.split("\n").includes("branch " + ref) && t.split("\n")[0] !== "worktree " + Buffer.from(at.top).toString("latin1"));
      if (now !== was) say = now === undefined ? "" : `Mission: somebody moved ${name} outside, to ${now}. It stays there`;
      else if (elsewhere) say = `Mission: another worktree is on ${name}, so it stays there as it is`;
      else if (was !== undefined && !own.includes(ref) && (await git(["merge-base", "--is-ancestor", was, sha])).code !== 0) say = `Mission does not know ${name} as yours alone, so it takes only commits that come after its last one`;
      else {
        if (was === undefined) save({ ...s, wish: ref });
        const did = await git(["update-ref", "-m", "from the doer's box", "--stdin"], Buffer.from(`update ${ref} ${sha} ${was ?? "0".repeat(sha.length)}\n`, "latin1"));
        if (did.code !== 0) say = `Mission: git outside did not take ${name}: ${first(did.err)}`;
        else if (was === undefined) next = { ...next, own: [...own, ref] };
      }
    }
    const kept = await takeIn(next, both(list.join("\n")), false);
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
