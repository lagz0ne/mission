// The branch of a mission, m-<slug>, in the worktree that a start gives its new lead, here or on another host: at the commit that
// origin's m-<slug> has. Without this a lead went on without what the last one had pushed from another machine, and its first push was
// refused (the rehearsal of a move, 12-26). One script looks and moves, run by a shell in the worktree; both cores and a
// start on a host read its one line. It never throws work away: what cannot go together is said, and the start stops.

/** Its time: it asks origin twice, and a clone that nobody used for long has much to fetch. */
export const BRANCH_MS = 90_000;
/** $1: the branch asked for. $2: made (Paseo has just made this worktree), there, or name (made too, and only its name is looked at).
 *  Three rules: a look that git does not answer stops it, it is never "0" or "no"; the commit that is there gets a ref of its own before
 *  anything moves; and it moves only where no file is in the way. */
export const BRANCH_SYNC = [
  'b=$1 how=$2 me=refs/heads/$1 on= origin=none tip=- did=none own=0 more=0 dirty=0 gone=no busy=no main=no kept=- at=; GIT_TERMINAL_PROMPT=0 GIT_LITERAL_PATHSPECS=1; export GIT_TERMINAL_PROMPT GIT_LITERAL_PATHSPECS',
  'say() { echo "mission-branch on=${on:--} origin=$origin tip=$tip did=$did own=$own more=$more dirty=$dirty gone=$gone busy=$busy main=$main kept=$kept at=$at"; exit 0; }',
  'fail() { did=error at="git $1: $(git "$@" 2>&1 >/dev/null | tail -1)"; say; }',
  // ask: the answer in $out. is: yes or no by its exit. go: a change
  'ask() { out=$(git "$@" 2>/dev/null) || fail "$@"; }',
  'is() { git "$@" >/dev/null 2>&1; r=$?; [ $r -le 1 ] || fail "$@"; return $r; }',
  'go() { out=$(git "$@" 2>&1) || { did=error at="git $1: $(echo "$out" | tail -1)"; say; }; }',
  'ref() { out=; ! is rev-parse -q --verify "$1" || ask rev-parse "$1"; }',
  'keep() { ask rev-parse "$1"; k=refs/mission/kept/${1#refs/heads/}/$out; go update-ref "$k" "$out"; [ "$left" = 0 ] || kept=$k; }',
  // all that commit $2 brings is in $1 now: their merge changes nothing there. So it is with a branch that landed squashed
  'holds() { t=$(git merge-tree --write-tree "$1" "$2" 2>/dev/null); m=$?; [ $m -le 1 ] || fail merge-tree --write-tree "$1" "$2"; ask rev-parse "$1^{tree}"; [ $m = 0 ] && [ "$t" = "$out" ]; }',
  // the first file here, not in git, that has a name which commit $1 brings. git itself writes over an ignored one
  'way() { ask diff --name-only --no-renames --diff-filter=A "$me" "$1"; at=$(git diff --name-only --no-renames --diff-filter=A -z "$me" "$1" | xargs -0 sh -c \'for f; do d=$f; while :; do if [ -L "$d" ] || [ -f "$d" ] || { [ "$d" = "$f" ] && [ -e "$d" ]; }; then { [ ! -d "$d" ] && git ls-files --error-unmatch -- "$d" >/dev/null 2>&1; } || printf "%s\\n" "$d"; fi; case $d in */*) d=${d%/*} ;; *) break ;; esac; done; done\' sh | head -1); [ -n "$at" ]; }',
  'ask rev-parse --git-dir; g=$out; for f in MERGE_HEAD:merge CHERRY_PICK_HEAD:cherry-pick REVERT_HEAD:revert sequencer:cherry-pick BISECT_LOG:bisect rebase-merge:rebase rebase-apply:rebase; do [ ! -e "$g/${f%:*}" ] || busy=${f#*:}; done',
  '! is symbolic-ref -q HEAD || ask symbolic-ref HEAD; [ $r = 0 ] || out=$(cat "$g/rebase-merge/head-name" "$g/rebase-apply/head-name" "$g/BISECT_START" 2>/dev/null | head -1 | tr " " -); on=${out#refs/heads/}',
  // Paseo gives another name when the branch is taken. That name goes again, with the worktree (the caller archives it), but only at the
  // commit that was kept: one that came since is not lost
  'if [ "$on" != "$b" ]; then did=other; [ "$how" != there ] || say; git worktree prune 2>/dev/null; ask worktree list --porcelain',
  '  at=$(echo "$out" | awk -v b="branch $me" \'/^worktree /{d=substr($0,10)} $0==b{print d; exit}\')',
  '  if [ -z "$at" ]; then :; elif [ ! -d "$at" ]; then gone=yes; elif [ "$at" = "$(echo "$out" | sed -n "1s/^worktree //p")" ]; then gone=main; fi',
  '  case $on in "$b"-[0-9]*) ask rev-list --count "$on" --not --exclude="$on" --branches --remotes --tags; own=$out left=$out; keep "refs/heads/$on"; go checkout -q --detach; go update-ref -d "refs/heads/$on" "${k##*/}" ;; esac',
  '  say; fi',
  '[ "$how" != name ] || say',
  // both by their full names: a clone of one branch gets main too
  'if ! is config --get remote.origin.url; then origin=no-remote',
  'elif l=$(git ls-remote --heads origin "$me" refs/heads/main 2>/dev/null); then set --',
  '  for f in main "$b"; do case $l in *"refs/heads/$f"*) set -- "$@" "+refs/heads/$f:refs/remotes/origin/$f"; [ "$f" = main ] || origin=yes ;; esac; done',
  '  [ $# = 0 ] || git fetch -q origin "$@" 2>/dev/null || origin=old',
  'else origin=old; fi',
  'case $origin in yes|old) ref "refs/remotes/origin/$b"; tip=${out:--} ;; esac; ref refs/remotes/origin/main; base=$out',
  'not=$base; [ "$tip" = - ] || not="$not $tip"; ask rev-list --count "$me" --not $not; own=$out left=$out',
  'ask status --porcelain; dirty=$(printf %s "$out" | grep -c .); changed=$(printf %s "$out" | grep -c "^[^?]")',
  // landed squashed, it is on main in other commits
  'if [ "$own" != 0 ] && [ -n "$base" ] && holds "$base" "$me"; then own=0; fi',
  'if [ "$tip" = - ]; then :',
  'elif is merge-base --is-ancestor "$tip" "$me"; then did=has',
  'else ask rev-list --count "$tip" --not "$me"; more=$out',
  '  if [ $busy != no ]; then did=busy; say',
  '  elif [ "$own" = 0 ]; then if [ "$changed" != 0 ] || way "$tip"; then did=blocked; say; fi',
  '    keep "$me"; if is merge-base --is-ancestor "$me" "$tip"; then go merge -q --ff-only --no-overwrite-ignore "$tip"; else go reset -q --keep "$tip"; fi; did=moved',
  '  elif holds "$me" "$tip"; then did=has; else did=split; say; fi; fi',
  // nothing here that main does not have: main as it is now comes on top, with origin's commits kept under it, so a push still goes
  'if [ "$own$dirty$busy" = 00no ] && [ -n "$base" ] && ! is merge-base --is-ancestor "$base" "$me" && holds "$base" "$me"; then left=0',
  '  if way "$base"; then main=blocked; else keep "$me"; git merge -q --no-edit --no-verify --no-overwrite-ignore "$base" >/dev/null 2>&1 || { main=blocked; [ ! -e "$g/MERGE_HEAD" ] || git merge --abort >/dev/null 2>&1; }; fi; fi',
  'say',
].join("\n");

/** on: the branch of the worktree, "-" for none. origin: yes, asked now; none, it has no such branch; old, it did not answer, so the copy
 *  from before counts; no-remote. tip: its commit there. did: has (all of origin's is here); moved; blocked, files in the way;
 *  split, both sides have work of their own; busy, origin has more and a merge or the like is open here; other, another branch; none,
 *  nothing at origin to compare with; error, git gave no answer. own: commits that are not at origin (with other: on no other branch).
 *  more: commits of origin that are, or were, not here. busy: what is open here, no for nothing. main: blocked when it could not come on
 *  top. kept: the ref of commits that left the branch. at: the worktree that has the branch, the file in the way, or what git said; gone:
 *  yes when that worktree's folder is not there, main for the clone's main folder. */
export interface BranchNow { on: string; origin: string; tip: string; did: string; own: number; more: number; dirty: number; gone: string; busy: string; main: string; kept: string; at: string }

/** What BRANCH_SYNC said; an Error with its output when it said nothing that reads. */
export function branchNow(out: string): BranchNow {
  const m = /^mission-branch on=(\S+) origin=(\S+) tip=(\S+) did=(\S+) own=(\d+) more=(\d+) dirty=(\d+) gone=(\S+) busy=(\S+) main=(\S+) kept=(\S+) at=(.*)$/m.exec(out);
  if (!m) throw new Error(out.trim().split("\n").pop() || "no answer");
  const [, on = "", origin = "", tip = "", did = "", own, more, dirty, gone = "", busy = "", main = "", kept = "", at = ""] = m;
  return { on, origin, tip, did, own: Number(own), more: Number(more), dirty: Number(dirty), gone, busy, main, kept, at: at.trim() };
}

/** The same for a worktree that nobody could look into: nothing to stop for, nothing to say. */
export const unseen = (branch: string): BranchNow => ({ on: branch, origin: "none", tip: "-", did: "none", own: 0, more: 0, dirty: 0, gone: "no", busy: "no", main: "no", kept: "-", at: "" });

/** A path as a word for the shell. */
const q = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The home of the Paseo that made the worktree dir, by its path; "" when it reads as none's. */
const homeOf = (dir: string): string => /^(.+)\/worktrees\/.+/.exec(dir)?.[1] ?? "";
/** Whose the worktree x.dir is that git lists here, when it is another Paseo's on this same clone; null: ours. By its path: a host on
 *  another machine can have a worktree of the very path of one here, so what the ledger or a workspace says counts only for a folder that is
 *  not in this Paseo's home. beside: the home of the other Paseo of this machine, "" for none. names: what the ledger and the workspaces
 *  say of the folder; mine: this Paseo has a workspace there. */
export function ownerOf(x: { dir: string; home: string; beside: string; mine: boolean; names: readonly string[] }): string | null {
  const home = homeOf(x.dir), name = x.names.findLast((n) => n !== "") ?? "";
  if (home === "" || home === x.home) return null;
  return home === x.beside || (!x.mine && x.names.length > 0) ? name : null;
}

/** The way to free a branch that the folder at holds, in words that run as they are. Paseo's own archive keeps the branch and stops at
 *  work that is not committed. A folder that is not there and still listed is a locked one: that is for the person. */
export function freeBranch(x: { at: string; repo: string; gone: string }): string {
  if (x.gone === "main") return `That is the main folder of the clone. Free the branch: git -C ${q(x.at)} switch main`;
  if (x.gone === "yes") return `That folder is not there now, and git holds it as locked: its disk may only be away. When you know that it is gone for good: git -C ${q(x.repo)} worktree unlock ${q(x.at)} && git -C ${q(x.repo)} worktree prune`;
  const home = homeOf(x.at);
  return `Push what counts there; files that git ignores go with the folder. Then free the branch: ${home ? `paseo worktree archive ${q(x.at)} --cwd ${q(x.repo)} --home ${q(home)}` : `git -C ${q(x.repo)} worktree remove ${q(x.at)}`}`;
}

/** Why a start here does not take the worktree dir, which another Paseo made for this mission on this same clone. */
export const notOurs = (x: { branch: string; dir: string; repo: string; host: string; key: string }): string =>
  `${x.branch} is taken: the worktree ${x.dir} of ${x.host ? `host ${x.host}` : "the other Paseo of this machine"} has it, on this same clone. ${freeBranch({ at: x.dir, repo: x.repo, gone: "no" })}, then: mission start ${x.key} --host here`;

/** What a start does with it. stays: why Paseo did not take away the worktree on another name. stop: why it goes no further, "" to go on. say: the one line for the human, "" for nothing to say. */
export function branchSays(now: BranchNow, x: { branch: string; dir: string; repo: string; key: string; made: boolean; host?: string; stays?: string }): { stop: string; say: string } {
  const there = x.host ? ` on host ${x.host}` : "", then = `, then: mission start ${x.key}${x.host ? ` --host ${x.host}` : ""}`, tip = now.tip.slice(0, 8);
  const kept = now.kept === "-" ? "" : `Commits that no other branch has are kept: ${now.kept}`, stop = (text: string) => ({ say: "", stop: text }), further = `origin's ${x.branch} (${tip}) has ${count(now.more, "commit")} that ${x.dir}${there} does not have`;
  if (now.did === "error") return stop(`git gives no answer about ${x.branch} in ${x.dir}${there}: ${now.at || "nothing"}. Look there${then}${kept ? `. ${kept}` : ""}`);
  if (now.did === "other") {
    if (!x.made) return { stop: "", say: `The worktree ${x.dir}${there} is on ${now.on === "-" ? "no branch" : now.on}, not on ${x.branch}. It stays as it is` };
    return stop(`${x.branch} is taken${there}${now.at ? `: ${now.at} has it` : ""}, so Paseo made ${now.on}. ${x.stays ? `That worktree, ${x.dir}, could not be taken away (${x.stays}): archive it.` : "That worktree is gone again."} ${kept ? `${kept}. ` : ""}${now.at ? freeBranch({ at: now.at, repo: x.repo, gone: now.gone }) + then : "Start again"}`);
  }
  if (now.did === "split") return stop(`${x.branch} went two ways${there}: ${x.dir} has ${count(now.own, "commit")} that origin does not have, and origin's ${x.branch} (${tip}) has ${count(now.more, "commit")} that this worktree does not have. Bring them together there (git merge origin/${x.branch}) and push${then}`);
  if (now.did === "busy") return stop(`${further}, and a ${now.busy} is open there: nothing is changed. Finish or abort it${then}`);
  if (now.did === "blocked") return stop(`${further}, and files there that are not committed are in the way (${now.at ? `${now.at}, not in git` : count(now.dirty, "file")}). Commit them or take them away${then}`);
  const left = [now.own > 0 ? count(now.own, "commit") : "", now.dirty > 0 ? count(now.dirty, "uncommitted file") : ""].filter((t) => t !== "").join(" and ");
  return { stop: "", say: [
    now.origin === "old" ? `origin does not answer${there}: ${x.branch} is as the last fetch left it` : "",
    now.did === "moved" ? `${x.branch}${there} is at origin's ${tip} now: ${count(now.more, "commit")} that this worktree did not have` : "",
    kept,
    now.main === "blocked" ? `main could not come on top of ${x.branch}${there}: the lead merges it` : "",
    now.busy !== "no" ? `a ${now.busy} is open in ${x.dir}${there}: it stays as it is` : "",
    left !== "" && now.origin !== "no-remote" ? `${x.branch}${there}: only in ${x.dir}, not at origin: ${left}` : "",
  ].filter((t) => t !== "").join(". ") };
}

/** What is only in a worktree on a host, for a retire: its commits that no branch of origin has, by the last fetch there, and its
 *  files that are not committed. It changes nothing. */
export const ONLY_THERE = [
  "r=yes; git remote get-url origin >/dev/null 2>&1 || r=no",
  'c=$(git rev-list --count HEAD --not --remotes=origin 2>/dev/null) || c=unknown',
  's=$(git status --porcelain 2>/dev/null) && d=$(printf "%s" "$s" | grep -c .) || [ "$d" = 0 ] || d=unknown',
  "[ \"$r\" = no ] || git log --no-decorate --format='mission-only-commit %h %s' -n 5 HEAD --not --remotes=origin 2>/dev/null | cut -c1-120",
  'echo "mission-only remote=$r commits=$c dirty=$d"',
].join("\n");
/** The line of a retire for it; "" when nothing is only there. A look that gives no answer is said too. */
export function onlyThere(out: string, x: { dir: string; host: string; key: string }): string {
  const m = /^mission-only remote=(yes|no) commits=(\d+|unknown) dirty=(\d+|unknown)\s*$/m.exec(out), at = `${x.dir} on host ${x.host}`;
  if (!m || m[2] === "unknown" || m[3] === "unknown") return `mission could not look for work that is only in ${at}: look there before you take that machine away`;
  const names = [...out.matchAll(/^mission-only-commit (.+?)\s*$/gm)].map((c) => c[1] ?? ""), n = Number(m[2]), dirty = Number(m[3]);
  const what = [m[1] === "no" ? "its commits (that clone has no remote)" : n > 0 ? `${count(n, "commit")} (${names.join("; ")}${n > names.length ? "; ..." : ""})` : "", dirty > 0 ? count(dirty, "uncommitted file") : ""].filter((t) => t !== "").join(" and ");
  return what === "" ? "" : `only in ${at}, not at origin: ${what}. They stay there: push them there, or start there again: mission start ${x.key} --host ${x.host}`;
}
