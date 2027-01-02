// The words of a check's command, as the kind of a check reads them (pkind, in src/mission/ledger.ts and
// server/core/ledger.ts). Pure: no command is run here.

const LEAD = new Set(["if", "then", "do", "else", "elif", "while", "until", "!", "time", "env", "exec", "nohup", "{"]);
/** The words of a command from its program on: without the assignments, shell words and timeout before it. */
export const program = (w: string[]): string[] => {
  let i = 0;
  for (;;) {
    const x = w[i] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(x) || LEAD.has(x)) i++;
    else if (x === "timeout") i += /^\d/.test(w[i + 1] ?? "") ? 2 : 1;
    else return w.slice(i);
  }
};
/** The commands of a text, each from its program on. */
export const commands = (text: string): string[][] => text
  .split(/\n|\\n|;|&&|\|\||\||\(|\)|`|\$\(/).map((cmd) => program(cmd.trim().split(/\s+/).filter((x) => x !== "")));
/** A quoted word keeps its place, as a word that says nothing: else the word after it would be read
 *  as the script, or an image as the value of an option. So does an escaped sign (a written \n too), and $(pwd); a
 *  continued line is joined, and a comment and a here-document's lines are dropped. */
const HIDDEN = "?";
export const plain = (check: string): string => check
  .replace(/(?<!<)<<-?[ \t]*\\?(["']?)([A-Za-z_][\w-]*)\1|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\$\(pwd\)|\\\r?\n|\\.|(?<![^\s;&|()])#[^\n]*/g,
    (x, _, end?: string) => (end ? "<<" + end : x.startsWith("#") ? "" : x.endsWith("\n") ? " " : HIDDEN))
  // the lines of a here-document are what a command reads, not commands
  .replace(/(?<!<)<<([A-Za-z_][\w-]*)([^\n]*)(?:\n(?!\t*\1(?:\n|$)).*)*(?:\n\t*\1(?=\n|$))?/g, HIDDEN + "$2");
/** The options of podman run and docker run whose value is the next word. */
const VALUED = new Set(["-a", "-c", "-e", "-h", "-l", "-m", "-p", "-u", "-v", "-w", "--add-host", "--annotation", "--arch", "--attach", "--cap-add", "--cap-drop", "--cgroupns",
  "--cidfile", "--cpu-shares", "--cpus", "--cpuset-cpus", "--device", "--dns", "--entrypoint", "--env", "--env-file", "--expose", "--gpus", "--group-add", "--hostname",
  "--ipc", "--label", "--log-driver", "--log-opt", "--memory", "--memory-swap", "--mount", "--name", "--net", "--network", "--os", "--pid", "--pids-limit", "--platform",
  "--publish", "--pull", "--restart", "--secret", "--security-opt", "--shm-size", "--stop-timeout", "--sysctl", "--timeout", "--tmpfs", "--ulimit", "--user", "--userns",
  "--uts", "--volume", "--volumes-from", "--workdir"]);
/** The command that podman run or docker run starts in the container; --entrypoint is its first word. */
export const inside = (w: string[]): string[] => {
  let entry: string[] = [];
  for (let i = 2; i < w.length; i++) {
    const x = w[i] ?? "";
    if (!x.startsWith("-")) return [...entry, ...w.slice(i + 1)];
    if (x.startsWith("--")) {
      const eq = x.indexOf("="), name = eq < 0 ? x : x.slice(0, eq);
      const value = eq >= 0 ? x.slice(eq + 1) : VALUED.has(x) ? w[++i] ?? "" : "";
      // with --help nothing starts
      if (name === "--help") return [];
      if (name === "--entrypoint") entry = [value];
    } else {
      // short options in one word: the first that takes a value has the rest of the word, or else the next word
      const k = [...x].findIndex((c, n) => n > 0 && VALUED.has("-" + c));
      if (k === x.length - 1) i++;
    }
  }
  return [];
};
/** With --help a script prints and runs no test. */
export const helps = (args: string[]): boolean => args.some((a) => a === "-h" || a === "--help");
/** The options by which a package runner runs a script of another folder or workspace; each takes a value. */
const ELSEWHERE: Record<string, readonly string[] | undefined> = { bun: ["--cwd", "--filter"], npm: ["--prefix", "-C"], pnpm: ["--prefix", "-C", "--filter"] };
/** Options of theirs with no value that do not change what runs. */
const QUIET = new Set(["-s", "--silent", "--quiet", "--bun"]);
/** With one of these anywhere in its words a runner prints and runs no test. */
const runsNothing = (w: string[]): boolean => helps(w) || w.some((a) => a === "-v" || a === "--version" || a === "--dry-run");
/** Whether a command runs the script "test" of another folder or workspace, also inside podman run or docker run. An
 *  option that is not listed here, or a script of another name, leaves it to the rest of the rules. */
const runsTest = (w: string[]): boolean => {
  const prog = (w[0] ?? "").replace(/.*\//, "");
  if (/^(docker|podman)$/.test(prog)) return w[1] === "run" && runsTest(program(inside(w)));
  const moves = Object.hasOwn(ELSEWHERE, prog) ? ELSEWHERE[prog] : undefined;
  if (moves === undefined || runsNothing(w)) return false;
  let moved = false, ran = false;
  for (let i = 1; i < w.length; i++) {
    const x = w[i] ?? "";
    if (QUIET.has(x)) continue;
    // the first "run" is the runner's own word; a second one is the name of a script
    if (x === "run" && !ran) { ran = true; continue; }
    const eq = x.indexOf("=");
    if (moves.includes(eq < 0 ? x : x.slice(0, eq))) { if (eq < 0) i++; moved = true; continue; }
    return moved && x === "test";
  }
  return false;
};
/** Whether a check runs tests as "bun run --cwd <dir> test" and its like do. */
export const testElsewhere = (check: string): boolean => commands(plain(check)).some(runsTest);
