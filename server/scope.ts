// Which agents get the mission tools: those whose folder is a project of the config file, is inside one, or is a git
// worktree of one.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Config } from "./core/config.ts";

/** The real path, with no "..", no link and no slash at the end. A path that is not there stays as written. */
const real = (p: string): string => { const r = resolve(p); try { return realpathSync(r); } catch { return r; } };
const inside = (dir: string, root: string): boolean => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep);

/** The folder of the main checkout, when dir is in a git worktree: its ".git" is a file that names <main>/.git/worktrees/<name>. */
function mainCheckout(dir: string): string | null {
  for (let d = dir, i = 0; i < 40; i++) {
    const g = join(d, ".git");
    try {
      if (statSync(g).isFile()) {
        const m = /^gitdir: (.+)$/m.exec(readFileSync(g, "utf8"));
        if (!m) return null;
        const at = real(isAbsolute(m[1]) ? m[1] : join(d, m[1])), cut = at.lastIndexOf(`${sep}.git${sep}worktrees${sep}`);
        return cut === -1 ? null : at.slice(0, cut);
      }
      return null;  // a folder: a main checkout, not a worktree
    } catch { /* no .git here: look one up */ }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

/** The project of the config file that this folder belongs to, or null. */
export function projectOf(cfg: Config, cwd: string): string | null {
  if (!cwd || !isAbsolute(cwd)) return null;
  const dir = real(cwd), main = mainCheckout(dir);
  for (const [name, folder] of Object.entries(cfg.projects)) {
    // a folder that is not a full path, or is the root, would take in every agent: it names no project
    if (!isAbsolute(folder)) continue;
    const root = real(folder);
    if (root === sep) continue;
    if (inside(dir, root) || (main !== null && inside(main, root))) return name;
  }
  return null;
}
