// The box of a doer whose harness has no limits of its own (Pi; config "doerOnly"). bubblewrap makes it, so the kernel holds the
// limit: the worktree can be written, and what git needs of the repository; the rest of the home is not there; there is no network.
// The guard (server/pi-guard.ts) runs each tool in it, and Mission the checks of that doer's streams (shared/boxed-check.ts).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Place } from "./doer-git.ts";

/** read: more folders the box may read, such as the one of node or bun; path: its PATH. Both from the config. */
export interface BoxWords { read?: readonly string[]; path?: string }
export const BWRAP_ENV = { PATH: "/usr/bin:/bin" };
const git = (cwd: string, ...a: string[]): string => { try { return execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).replace(/\n$/, ""); } catch { return ""; } };
const holds = (dir: string, p: string): boolean => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** The box for this folder: what bwrap is given for one command in it, and where its git lies. tmp: from boxTmp. secrets: files that no word of the config may
 *  open. Which worktree it is, is read once, before a command of the doer ran. The repository's git folder in it is one of three: a lasting layer
 *  (server/doer-git.ts), for the doer's commands; none given: a layer that is thrown away, for a check; "read": as it is, for the file tools. */
export function boxAt(cwd: string, words: BoxWords, tmp: string, secrets: readonly string[] = [], home = process.env.HOME || homedir()): { args: (git?: readonly string[] | "read") => string[]; at: Place } {
  const own = git(cwd, "rev-parse", "--path-format=absolute", "--git-dir"), common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"), top = git(cwd, "rev-parse", "--show-toplevel");
  if (own === "" || own === common) throw new Error("it works in a git worktree only");
  // in a folder below, a .git that the doer writes there would name what is open the next time
  if (realpathSync(cwd) !== top) throw new Error("it works in the top folder of a worktree only");
  if (git(cwd, "config", "extensions.worktreeConfig") === "true") throw new Error("extensions.worktreeConfig is on in this repository");
  if (git(cwd, "config", "extensions.refStorage") === "reftable") throw new Error("this repository keeps its branches in a reftable");
  const tilde = (p: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p), reads = (words.read ?? []).map(tilde);
  for (const r of reads) if (!isAbsolute(r) || r.split(sep).includes("..") || [home, ...secrets].some((p) => holds(r, p))) throw new Error(`the config lets it read ${r}`);
  const ro = (...p: string[]) => p.flatMap((x) => ["--ro-bind-try", x, x]);
  const who = ["name", "email"].flatMap((k) => { const v = git(cwd, "config", "user." + k); return v === "" ? [] : ["AUTHOR", "COMMITTER"].flatMap((r) => ["--setenv", "GIT_" + r + "_" + k.toUpperCase(), v]); });
  // a commit starts both of these by itself, and they cannot end well in here
  const conf = [["gc.auto", "0"], ["maintenance.auto", "false"]].flatMap(([k, v], i) => ["--setenv", "GIT_CONFIG_KEY_" + i, k!, "--setenv", "GIT_CONFIG_VALUE_" + i, v!]);
  const args = (git?: readonly string[] | "read"): string[] => ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--setenv", "HOME", "/tmp/home", "--setenv", "PATH", words.path ? words.path.split(":").map(tilde).join(":") : "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8", "--setenv", "MISSION_BOX", "1",
    "--setenv", "GIT_CONFIG_COUNT", "2", ...conf, ...who,
    "--ro-bind", "/usr", "/usr", ...["bin", "sbin", "lib", "lib64"].flatMap((x) => ["--symlink", "usr/" + x, "/" + x]),
    ...ro("/etc/passwd", "/etc/group", "/etc/hosts", "/etc/nsswitch.conf", "/etc/localtime", "/etc/ld.so.cache", "/etc/alternatives", "/etc/ssl", "/etc/ca-certificates"),
    "--proc", "/proc", "--dev", "/dev", "--bind", tmp, "/tmp", "--tmpfs", home,
    ...ro(...reads),
    ...(git === "read" ? ro(common) : git ?? ["--overlay-src", common, "--tmp-overlay", common]), "--bind", top, top,
    // these name where git reads its config and hooks: a change here would run outside the box later
    ...ro(join(top, ".git"), join(own, "commondir"), join(own, "gitdir")), ...hooksIn(cwd, top),
    "--remount-ro", home, "--chdir", cwd];
  return { args, at: { top, own, common } };
}
/** Hooks that the repository keeps in the worktree (core.hooksPath): what the doer writes there would run outside with the lead's next commit. Each folder
 *  on the way is bound too, so none can be moved away. One that is not there yet is made, or the doer would make it. */
function hooksIn(cwd: string, top: string): string[] {
  const said = git(cwd, "config", "--type=path", "core.hooksPath"), at = said === "" ? "" : resolve(top, said);
  if (at === "" || !holds(top, at)) return [];
  const names = at.slice(top.length).split(sep).filter((x) => x !== "");
  if (names.length === 0) throw new Error("core.hooksPath is the worktree itself");
  return names.flatMap((_, i) => {
    const p = join(top, ...names.slice(0, i + 1));
    if (!existsSync(p)) try { mkdirSync(p); } catch { /* a link to nothing: seen below */ }
    if (!lstatSync(p).isDirectory()) throw new Error(`core.hooksPath goes through ${p}, which is no folder`);
    return [i + 1 === names.length ? "--ro-bind" : "--bind", p, p];
  });
}

/** A folder that is a box's /tmp, in one of its own by which it is known. */
export function boxTmp(base = tmpdir()): string { const tmp = join(mkdtempSync(join(base, "mission-box-")), "tmp"); mkdirSync(join(tmp, "home"), { recursive: true }); return tmp; }
export function endTmp(tmp: string): void { const all = dirname(tmp); if (basename(all).startsWith("mission-box-")) rmSync(all, { recursive: true, force: true }); }

const q = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";
/** One shell line that runs a command in the box, in the place of the shell that runs the line. lock: a file that only one box holds at a time. */
export const boxLine = (args: readonly string[], cmd: string, lock = ""): string => "exec " + ["/usr/bin/env", "PATH=/usr/bin:/bin", ...(lock === "" ? [] : ["flock", "-F", lock]), "bwrap", ...args, "--", "bash", "-c", cmd].map(q).join(" ");

export interface Boxed { cmd: string; end: () => void }
/** A check as the line that runs it in a box of its own, tried once with nothing in it; or why no box can be made here. */
export async function boxedCheck(dir: string, cmd: string, words: BoxWords): Promise<Boxed | { why: string }> {
  let tmp = "";
  const end = (): void => { if (tmp !== "") endTmp(tmp); };
  try {
    tmp = boxTmp();
    const args = boxAt(dir, words, tmp).args();
    const why = await new Promise<string>((ok) => {
      const c = spawn("bwrap", [...args, "--", "true"], { stdio: ["ignore", "ignore", "pipe"], env: BWRAP_ENV, timeout: 10_000 }), err: Buffer[] = [];
      c.stderr.on("data", (d: Buffer) => err.push(d));
      c.on("error", () => ok("bwrap is not installed"));
      c.on("close", (code) => ok(code === 0 ? "" : Buffer.concat(err).toString().trim().split("\n")[0]!.slice(0, 160) || `bwrap ended with ${code}`));
    });
    if (why !== "") { end(); return { why }; }
    return { cmd: boxLine(args, cmd), end };
  } catch (e) { end(); return { why: e instanceof Error ? e.message : String(e) }; }
}
