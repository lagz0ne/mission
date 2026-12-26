// The terminal of a host in the tests, for the look at the mission's branch (shared/branch.ts): the real script in the folder when it is
// a git worktree here, else the answer of one with nothing to say. null: another script, the test answers it.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { BRANCH_SYNC } from "../shared/branch.ts";

export function branchTerm(script: string, args: string[], cwd: string): { code: number; out: string } | null {
  if (script !== BRANCH_SYNC) return null;
  if (!existsSync(`${cwd}/.git`)) return { code: 0, out: `mission-branch on=${args[0]} origin=none tip=- did=none own=0 more=0 dirty=0 gone=no busy=no main=no kept=- at=\n` };
  const r = spawnSync("sh", ["-c", script, "sh", ...args], { cwd, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout + r.stderr };
}
