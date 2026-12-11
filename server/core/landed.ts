// A check that passes in a mission's worktree proves a ship only when the work is on origin/main (create's spec T1502,
// MT2; the human's yes 12-11): the worktree is clean and its tree is the tree of origin/main, or the check names a sha
// that origin/main holds. origin/main is the copy of the last fetch. The evidence file the check wrote does not count
// as uncommitted. What is not there yet counts as retire counts it (a commit whose change origin/main has, as after a
// squash, is not ahead), so the two agree (Fable 12-11).
import { spawnSync } from "node:child_process";

const git = (dir: string, args: string[]): string | null => {
  const g = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return g.status === 0 ? g.stdout : null;
};

/** "" when the work the check ran on is on origin/main; else what is not there yet, such as "2 ahead, 1 uncommitted". */
export function notLanded(dir: string, cmd: string, evidence = ""): string {
  for (const sha of cmd.match(/\b[0-9a-f]{7,40}\b/g) ?? []) if ((git(dir, ["merge-base", "--is-ancestor", sha, "origin/main"])) !== null) return "";
  const st = git(dir, ["status", "--porcelain", "--untracked-files=all"]), mine = (git(dir, ["rev-parse", "HEAD^{tree}"]))?.trim();
  const main = (git(dir, ["rev-parse", "origin/main^{tree}"]))?.trim(), behind = (git(dir, ["rev-list", "--count", "HEAD..origin/main"]))?.trim();
  const ch = git(dir, ["cherry", "origin/main", "HEAD"]);
  if (st === null || !mine || !main || behind === undefined || ch === null) return "origin/main does not resolve there";
  const ev = evidence.startsWith(dir + "/") ? evidence.slice(dir.length + 1) : "";
  const n = st.split("\n").filter((l) => l !== "" && l.slice(3) !== ev).length;
  if (n === 0 && mine === main) return "";
  let k = ch.split("\n").filter((l) => l.startsWith("+")).length;
  if (k > 0 && ((git(dir, ["merge-tree", "--write-tree", "origin/main", "HEAD"])) ?? "").split("\n")[0] === main) k = 0;
  const why = [k > 0 ? `${k} ahead` : "", behind !== "0" ? `${behind} behind` : "", n > 0 ? `${n} uncommitted` : ""].filter((x) => x !== "").join(", ");
  return why !== "" ? why : "its tree is not the tree of origin/main";
}

/** The line a lead reads when its check passed but the work is not on origin/main yet. */
export const notLandedLine = (dir: string, why: string): string =>
  `check passed in ${dir}, but the work is not on origin/main yet (${why}): not proof of a ship. Ship it, then verify again.`;
