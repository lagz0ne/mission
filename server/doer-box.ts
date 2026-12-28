// The box of a doer whose harness has no limits of its own (Pi; config "doerOnly"). bubblewrap makes it, so the kernel holds the
// limit: the worktree can be written, and what git needs of the repository; the rest of the home is not there; there is no network.
// The guard (server/pi-guard.ts) runs each tool in it, and Mission the checks of that doer's streams (shared/boxed-check.ts).
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, sep } from "node:path";

/** read: more folders the box may read, such as the one of node or bun; path: its PATH. Both from the config. */
export interface BoxWords { read?: readonly string[]; path?: string }
export const BWRAP_ENV = { PATH: "/usr/bin:/bin" };
const git = (cwd: string, ...a: string[]): string => { try { return execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const holds = (dir: string, p: string): boolean => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** What bwrap is given for a box in this folder, and the worktree. tmp: a folder that is /tmp inside. secrets: files that no word of the config may open. */
export function boxArgs(cwd: string, words: BoxWords, tmp: string, secrets: readonly string[] = [], home = process.env.HOME || homedir()): { args: string[]; top: string } {
  const own = git(cwd, "rev-parse", "--path-format=absolute", "--git-dir"), common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (own === "" || own === common) throw new Error("it works in a git worktree only");
  if (git(cwd, "config", "extensions.worktreeConfig") === "true") throw new Error("extensions.worktreeConfig is on in this repository");
  const tilde = (p: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p), reads = (words.read ?? []).map(tilde);
  for (const r of reads) if (!isAbsolute(r) || r.split(sep).includes("..") || [home, ...secrets].some((p) => holds(r, p))) throw new Error(`the config lets it read ${r}`);
  const top = git(cwd, "rev-parse", "--show-toplevel"), ro = (...p: string[]) => p.flatMap((x) => ["--ro-bind-try", x, x]), rw = (...p: string[]) => p.flatMap((x) => ["--bind", x, x]);
  const who = ["name", "email"].flatMap((k) => { const v = git(cwd, "config", "user." + k); return v === "" ? [] : ["AUTHOR", "COMMITTER"].flatMap((r) => ["--setenv", "GIT_" + r + "_" + k.toUpperCase(), v]); });
  const args = ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--setenv", "HOME", "/tmp/home", "--setenv", "PATH", words.path ? words.path.split(":").map(tilde).join(":") : "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8", "--setenv", "MISSION_BOX", "1", ...who,
    "--ro-bind", "/usr", "/usr", ...["bin", "sbin", "lib", "lib64"].flatMap((x) => ["--symlink", "usr/" + x, "/" + x]),
    ...ro("/etc/passwd", "/etc/group", "/etc/hosts", "/etc/nsswitch.conf", "/etc/localtime", "/etc/ld.so.cache", "/etc/alternatives", "/etc/ssl", "/etc/ca-certificates"),
    "--proc", "/proc", "--dev", "/dev", "--bind", tmp, "/tmp", "--tmpfs", home,
    ...ro(...reads),
    // git also makes lock files beside these folders: they go to a layer that is thrown away, so config and hooks stay as they are
    "--overlay-src", common, "--tmp-overlay", common, ...rw(top, own, join(common, "objects"), join(common, "refs"), join(common, "logs")),
    // these name where git reads its config and hooks: a change here would run outside the box later
    ...ro(join(top, ".git"), join(own, "commondir"), join(own, "gitdir")),
    "--remount-ro", home, "--chdir", cwd];
  return { args, top };
}
/** A folder that is a box's /tmp. */
export function boxTmp(): string { const tmp = mkdtempSync(join(tmpdir(), "mission-box-")); mkdirSync(join(tmp, "home")); return tmp; }

const q = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";
/** One shell line that runs a command in the box, in the place of the shell that runs the line. */
export const boxLine = (args: readonly string[], cmd: string): string => "exec " + ["/usr/bin/env", "PATH=/usr/bin:/bin", "bwrap", ...args, "--", "bash", "-c", cmd].map(q).join(" ");

export interface Boxed { cmd: string; end: () => void }
/** A check as the line that runs it in a box of its own, tried once with nothing in it; or why no box can be made here. */
export async function boxedCheck(dir: string, cmd: string, words: BoxWords): Promise<Boxed | { why: string }> {
  let tmp = "";
  const end = (): void => { if (tmp !== "") rmSync(tmp, { recursive: true, force: true }); };
  try {
    tmp = boxTmp();
    const { args } = boxArgs(dir, words, tmp);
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
