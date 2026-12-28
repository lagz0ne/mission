// A check that passes in a mission's worktree proves a ship only when the work is on origin/main (create's spec T1502,
// MT2; the human's yes 12-11): no uncommitted files, and no commit whose change origin/main lacks, counted as retire
// counts it (git cherry; a squashed ship by merge-tree), or the check names a sha that origin/main holds. A worktree
// only behind origin/main counts as landed: all its work is there, and every ship of another mission would otherwise
// mark it (Fable 12-11; the spec asked for 0 behind too). The evidence file the check wrote is not uncommitted work.
// origin/main is the copy of the last fetch.
import { spawnSync } from "node:child_process";

export const git = (dir: string, args: string[]): string | null => {
  const g = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 10_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return g.status === 0 ? g.stdout : null;
};

/** The paths git status lists (-z: no quoting), one per change; a rename gives its new path. */
const changed = (z: string): string[] => {
  const out: string[] = [], parts = z.split("\0");
  for (let i = 0; i < parts.length; i++) { const p = parts[i] ?? ""; if (p.length < 4) continue; out.push(p.slice(3)); if ("RC".includes(p[0] ?? " ") || "RC".includes(p[1] ?? " ")) i++; }
  return out;
};
/** A path with its . and .. parts resolved, as a path in the worktree compares. */
const norm = (p: string): string => { const out: string[] = []; for (const x of p.split("/")) { if (x === "" || x === ".") continue; if (x === "..") out.pop(); else out.push(x); } return "/" + out.join("/"); };

/** "" when the work the check ran on is on origin/main; else what is not there yet, such as "2 ahead, 1 uncommitted". */
export function notLanded(dir: string, cmd: string, evidence = ""): string {
  for (const sha of cmd.match(/\b[0-9a-f]{7,40}\b/g) ?? []) if ((git(dir, ["merge-base", "--is-ancestor", sha, "origin/main"])) !== null) return "";
  const st = git(dir, ["status", "--porcelain", "-z", "--untracked-files=all"]), ch = git(dir, ["cherry", "origin/main", "HEAD"]);
  const main = (git(dir, ["rev-parse", "origin/main^{tree}"]))?.trim();
  if (st === null || ch === null || !main) return "origin/main does not resolve there";
  const root = norm(dir), ev = evidence !== "" ? norm(evidence) : "";
  const n = changed(st).filter((p) => norm(`${root}/${p}`) !== ev).length;
  // git cherry skips a merge commit: a change made only there shows in the merge with origin/main (Fable 12-11)
  const ahead = Number((git(dir, ["rev-list", "--count", "origin/main..HEAD"]))?.trim() ?? "0");
  let k = ch.split("\n").filter((l) => l.startsWith("+")).length;
  if (ahead > 0) k = ((git(dir, ["merge-tree", "--write-tree", "origin/main", "HEAD"])) ?? "").split("\n")[0] === main ? 0 : k === 0 ? ahead : k;
  return [k > 0 ? `${k} ahead` : "", n > 0 ? `${n} uncommitted` : ""].filter((x) => x !== "").join(", ");
}

/** The line a lead reads when its check passed but the work is not on origin/main yet. */
export const notLandedLine = (dir: string, why: string): string =>
  `check passed in ${dir}, but the work is not on origin/main yet (${why}): not proof of a ship. Ship it, then verify again.`;
