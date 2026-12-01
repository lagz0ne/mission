// The environment of the user's login shell. The plugin runs inside the daemon with almost no environment (no PATH of
// the user, no HOME), but a check of a stream is a command of the user: "bun test" must find bun. So the plugin asks
// the login shell once for its environment, the way an editor does that was not started from a terminal.
import { spawnSync } from "node:child_process";
import { homedir, userInfo } from "node:os";

let kept: Record<string, string> | null = null;

export function parseEnv(out: string, mark: string): Record<string, string> | null {
  const a = out.indexOf(mark), b = out.lastIndexOf(mark);
  if (a === -1 || b <= a) return null;
  const env: Record<string, string> = {};
  for (const pair of out.slice(a + mark.length, b).split("\0")) { const i = pair.indexOf("="); if (i > 0) env[pair.slice(0, i)] = pair.slice(i + 1); }
  return env.PATH ? env : null;
}

export function loginEnv(): Record<string, string> {
  if (kept) return kept;
  const home = homedir(), mark = "__mission_env__";
  let shell = "/bin/sh";
  try { shell = userInfo().shell || shell; } catch { /* no entry for the user */ }
  // the marks cut away what a profile prints; a profile that hangs costs 5 seconds, once
  const r = spawnSync(shell, ["-ilc", `printf %s ${mark}; env -0; printf %s ${mark}`], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], env: { HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin" } });
  kept = parseEnv(r.stdout ?? "", mark) ?? { HOME: home, PATH: `${home}/.local/bin:${home}/.bun/bin:/usr/local/bin:/usr/bin:/bin` };
  kept.HOME ||= home;
  return kept;
}
