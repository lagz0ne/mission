// The branch of a mission, m-<slug>, in the worktree that a start gives its new lead, here or on another host: at the commit that
// origin's m-<slug> has. Without this a lead went on without what the last one had pushed from another machine, and its first push was
// refused (the rehearsal of a move, 12-26). One script looks and moves, run by a shell in the worktree; both cores and a
// start on a host read its one line. It never throws work away: what cannot go together is said, and the start stops.

/** Its time: it asks origin three times, and a clone that nobody used for long has much to fetch. */
export const BRANCH_MS = 90_000;
/** $1: the branch asked for. $2: made (Paseo has just made this worktree), there, or name (made too, and only its name is looked at). */
export const BRANCH_SYNC = [
  'b=$1 how=$2 origin=none tip=- did=none own=0 more=0 dirty=0 gone=no at=; GIT_TERMINAL_PROMPT=0; export GIT_TERMINAL_PROMPT',
  'say() { echo "mission-branch on=${on:--} origin=$origin tip=$tip did=$did own=$own more=$more dirty=$dirty gone=$gone at=$at"; exit 0; }',
  'many() { git rev-list --count "$@" 2>/dev/null || echo 0; }',
  'on=$(git symbolic-ref --short -q HEAD)',
  // Paseo gives another name when the branch is taken. That name goes again, with the worktree (the caller archives it)
  'if [ "$on" != "$b" ]; then did=other; git worktree prune 2>/dev/null',
  '  at=$(git worktree list --porcelain | awk -v b="branch refs/heads/$b" \'/^worktree /{d=substr($0,10)} $0==b{print d; exit}\')',
  '  if [ -n "$at" ]; then if [ ! -d "$at" ]; then gone=yes; elif [ "$at" = "$(git worktree list --porcelain | sed -n "1s/^worktree //p")" ]; then gone=main; fi; fi',
  '  if [ "$how" != there ]; then case $on in "$b"-[0-9]*) git checkout -q --detach && git branch -q -D "$on" >/dev/null 2>&1 ;; esac; fi',
  '  say; fi',
  '[ "$how" != name ] || say',
  'if ! git config --get remote.origin.url >/dev/null; then origin=no-remote',
  'elif l=$(git ls-remote --heads origin "refs/heads/$b" 2>/dev/null); then',
  '  git fetch -q origin main 2>/dev/null',
  '  if [ -n "$l" ]; then if git fetch -q origin "+refs/heads/$b:refs/remotes/origin/$b" 2>/dev/null; then origin=yes; else origin=old; fi; fi',
  'else origin=old; fi',
  'case $origin in yes|old) tip=$(git rev-parse -q --verify "refs/remotes/origin/$b" || echo -) ;; esac',
  'base=$(git rev-parse -q --verify refs/remotes/origin/main); not=$base; [ "$tip" = - ] || not="$not $tip"',
  // its own work: on neither of the two at origin
  'own=$(many HEAD --not $not)',
  // landed squashed, it is on main in another commit, and nothing of it is lost
  'landed() { [ -n "$base" ] && [ "$(git merge-tree --write-tree "$base" HEAD 2>/dev/null | head -1)" = "$(git rev-parse "$base^{tree}")" ]; }',
  'if [ "$own" != 0 ] && landed; then own=0; fi',
  'if [ "$tip" != - ]; then',
  '  if git merge-base --is-ancestor "$tip" HEAD; then did=has',
  '  elif [ "$own" = 0 ]; then more=$(many "$tip" --not HEAD)',
  '    if git merge-base --is-ancestor HEAD "$tip"; then git merge -q --ff-only "$tip"; else git reset -q --keep "$tip"; fi >/dev/null 2>&1 && did=moved || did=blocked',
  '  else more=$(many "$tip" --not HEAD $base); did=split',
  '    if [ "$more" = 0 ] || { [ "$(many --merges "$tip" --not HEAD $base)" = 0 ] && ! git cherry HEAD "$tip" | grep -q "^+"; }; then did=has; fi; fi; fi',
  'dirty=$(git status --porcelain | grep -c .)',
  // all of it landed squashed: main as it is now, with origin's commits kept under it, so a push still goes
  'if [ "$did$own$dirty" = has00 ] || [ "$did$own$dirty" = moved00 ]; then if landed && ! git merge-base --is-ancestor "$base" HEAD; then',
  '  git merge -q --no-edit --no-verify "$base" >/dev/null 2>&1 || git merge --abort >/dev/null 2>&1; fi; fi',
  'say',
].join("\n");

/** on: the branch of the worktree, "-" for none. origin: yes, asked now; none, it has no such branch; old, it did not answer, so the copy
 *  from before counts; no-remote. tip: its commit there. did: has (all of origin's is here); moved; blocked, files in the way;
 *  split, both sides have work of their own; other, another branch; none, nothing at origin to compare with. own: commits that are not
 *  at origin. more: commits of origin that are, or were, not here. at: the worktree that has the branch; gone: yes when its
 *  folder is not there, main for the clone's main folder. */
export interface BranchNow { on: string; origin: string; tip: string; did: string; own: number; more: number; dirty: number; gone: string; at: string }

/** What BRANCH_SYNC said; an Error with its output when it said nothing that reads. */
export function branchNow(out: string): BranchNow {
  const m = /^mission-branch on=(\S+) origin=(\S+) tip=(\S+) did=(\S+) own=(\d+) more=(\d+) dirty=(\d+) gone=(\S+) at=(.*)$/m.exec(out);
  if (!m) throw new Error(out.trim().split("\n").pop() || "no answer");
  const [, on = "", origin = "", tip = "", did = "", own, more, dirty, gone = "", at = ""] = m;
  return { on, origin, tip, did, own: Number(own), more: Number(more), dirty: Number(dirty), gone, at: at.trim() };
}

/** The same for a worktree that nobody could look into: nothing to stop for, nothing to say. */
export const unseen = (branch: string): BranchNow => ({ on: branch, origin: "none", tip: "-", did: "none", own: 0, more: 0, dirty: 0, gone: "no", at: "" });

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
 *  work that is not committed. */
export function freeBranch(x: { at: string; repo: string; gone: string }): string {
  if (x.gone === "main") return `That is the main folder of the clone. Free the branch: git -C ${x.at} switch main`;
  if (x.gone === "yes") return `That folder is not there any more. Free the branch: git -C ${x.repo} worktree remove -f -f ${x.at}`;
  const home = homeOf(x.at);
  return `Push what counts there, then free the branch: ${home ? `paseo worktree archive ${x.at} --cwd ${x.repo} --home ${home}` : `git -C ${x.repo} worktree remove ${x.at}`}`;
}

/** Why a start here does not take the worktree dir, which another Paseo made for this mission on this same clone. */
export const notOurs = (x: { branch: string; dir: string; repo: string; host: string; key: string }): string =>
  `${x.branch} is taken: the worktree ${x.dir} of ${x.host ? `host ${x.host}` : "the other Paseo of this machine"} has it, on this same clone. ${freeBranch({ at: x.dir, repo: x.repo, gone: "no" })}, then: mission start ${x.key} --host here`;

/** What a start does with it. stays: why Paseo did not take away the worktree on another name. stop: why it goes no further, "" to go on. say: the one line for the human, "" for nothing to say. */
export function branchSays(now: BranchNow, x: { branch: string; dir: string; repo: string; key: string; made: boolean; host?: string; stays?: string }): { stop: string; say: string } {
  const there = x.host ? ` on host ${x.host}` : "", then = `, then: mission start ${x.key}${x.host ? ` --host ${x.host}` : ""}`, tip = now.tip.slice(0, 8);
  if (now.did === "other") {
    if (!x.made) return { stop: "", say: `The worktree ${x.dir}${there} is on ${now.on === "-" ? "no branch" : now.on}, not on ${x.branch}. It stays as it is` };
    return { stop: `${x.branch} is taken${there}${now.at ? `: ${now.at} has it` : ""}, so Paseo made ${now.on}. ${x.stays ? `That worktree, ${x.dir}, could not be taken away (${x.stays}): archive it.` : "That worktree is gone again."} ${now.at ? freeBranch({ at: now.at, repo: x.repo, gone: now.gone }) + then : "Start again"}`, say: "" };
  }
  if (now.did === "split") return { say: "", stop: `${x.branch} went two ways${there}: ${x.dir} has ${count(now.own, "commit")} that origin does not have, and origin's ${x.branch} (${tip}) has ${count(now.more, "commit")} that this worktree does not have. Bring them together there (git merge origin/${x.branch}) and push${then}` };
  if (now.did === "blocked") return { say: "", stop: `origin's ${x.branch} (${tip}) is ${count(now.more, "commit")} further than ${x.dir}${there}, and files there that are not committed are in the way (${count(now.dirty, "file")}). Commit them or take them away${then}` };
  const left = [now.own > 0 ? count(now.own, "commit") : "", now.dirty > 0 ? count(now.dirty, "uncommitted file") : ""].filter((t) => t !== "").join(" and ");
  return { stop: "", say: [
    now.origin === "old" ? `origin does not answer${there}: ${x.branch} is as the last fetch left it` : "",
    now.did === "moved" ? `${x.branch}${there} is at origin's ${tip} now: ${count(now.more, "commit")} that this worktree did not have` : "",
    left !== "" && now.origin !== "no-remote" ? `${x.branch}${there}: only in ${x.dir}, not at origin: ${left}` : "",
  ].filter((t) => t !== "").join(". ") };
}
