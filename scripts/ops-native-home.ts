import { createHash } from "node:crypto";
import { join } from "node:path";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function expectedHome(base: string, host: "home" | "b", agent: string, provider: string, control: boolean) {
  return control ? join(base, "personal", host) : join(base, host, "lead-homes", digest(JSON.stringify([agent, provider])));
}

// $1 is the private scratch root. Check the physical directories before exec.
// Tag the offline model URL with the launcher's PID and a digest, never a path.
export function launchHome(provider: "claude" | "codex") {
  const config = provider === "claude" ? "$CLAUDE_CONFIG_DIR" : "$CODEX_HOME";
  return 'test -n "$1" && test "$1" != / || exit 1; ' +
    'case "$HOME" in "$1"/*) ;; *) exit 1 ;; esac; ' +
    'test "$(cd -P "$HOME" && pwd -P)" = "$HOME" || exit 1; ' +
    'test "' + config + '" = "$HOME/.' + provider + '" || exit 1; ' +
    'test "$(cd -P "' + config + '" && pwd -P)" = "' + config + '" || exit 1; ' +
    'stamp=$(printf %s "$HOME" | /usr/bin/sha256sum) || exit 1; ' +
    'stamp=${stamp%% *}; shift; ';
}

export function launchPid(path: string, endpoint: "responses" | "messages", home: string, report?: (message: string) => void) {
  const match = /^\/(\d+)\/([a-f0-9]{64})\/v1\/(responses|messages)$/.exec(path);
  if (!match || match[3] !== endpoint) return NaN;
  if (match[2] !== digest(home)) {
    report?.("Refused " + endpoint + " request from the wrong launch home");
    return NaN;
  }
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : NaN;
}
