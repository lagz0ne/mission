// The runs of tests that no runner's name shows: Python's own unittest and a shell test script. Both cores ask here
// (pkind, in src/mission/ledger.ts and server/core/ledger.ts). Each counts only when a command runs it, also in podman
// run and docker run, as the command after their options and the image; an option of theirs that takes a value and is not
// listed (shared/check-words.ts) leaves the check a proxy. Pure: no command is run here.
import { commands, helps, inside, plain, program } from "./check-words.ts";

// Python: python -m unittest, or a script named as a test (test_*.py, *_test.py).
const PYTHON = /^(.*\/)?python(\d+(\.\d+)*)?$/;
const PYTEST = /^(.*\/)?(test_[^/]*|[^/]*_test)\.py$/;
/** What python was given: -m unittest, or a test script. Never -c, nor a script on standard input. */
const pythonTests = (args: string[]): boolean => {
  for (let i = 0; i < args.length; i++) {
    const x = args[i] ?? "";
    if (x === "-") return false;
    if (!x.startsWith("-")) return PYTEST.test(x) && !helps(args.slice(i + 1));
    // of the long options only this one goes on to run something: --help, --version and any other print or are refused
    // after -- comes the script
    if (x === "--") return PYTEST.test(args[i + 1] ?? "") && !helps(args.slice(i + 2));
    if (x.startsWith("--")) { if (x !== "--check-hash-based-pycs") return false; i++; continue; }
    for (let k = 1; k < x.length; k++) {
      // -c runs its own text; -V, -h and -? only print
      if ("cVh?".includes(x.charAt(k))) return false;
      if (x[k] === "m") return (x.slice(k + 1) || args[i + 1]) === "unittest" && !helps(args.slice(i + 1));
      if (x[k] === "W" || x[k] === "X") { if (k === x.length - 1) i++; break; }
    }
  }
  return false;
};

// Shell: bash or sh given a file named as a test (*.test.sh, *_test.sh, test_*.sh), or that file as the command itself.
const SHELL = /^(.*\/)?(bash|sh)$/;
const SHELLTEST = /^(.*\/)?(test_[^/]*|[^/]*[._]test)\.sh$/;
/** Options of bash and sh with which the script still runs: these, and -o with a name other than noexec. */
const LETTERS = /^-(?=.)[abefhiklmprtuvxBCEHIPT]*o?$/;
const WORDS = new Set(["--login", "--noprofile", "--norc", "--posix", "--verbose"]);
/** With one of these after it a test script is asked for help, its version or a list, and runs nothing. */
const ASKS = new Set(["-h", "--help", "--version", "-l", "--list", "--list-tests"]);
const runsScript = (script: string, args: string[]): boolean => SHELLTEST.test(script) && !args.some((a) => ASKS.has(a));
/** What bash or sh was given: a test script. Never -n or -c, nor a script on standard input; any option not listed above
 *  leaves the check a proxy. */
const shellTests = (args: string[]): boolean => {
  for (let i = 0; i < args.length; i++) {
    const x = args[i] ?? "";
    if (x === "--") return runsScript(args[i + 1] ?? "", args.slice(i + 2));
    if (!x.startsWith("-")) return runsScript(x, args.slice(i + 1));
    if (WORDS.has(x)) continue;
    if (!LETTERS.test(x)) return false;
    // without a name, -o lists the options and the words after it are still options
    const name = x.endsWith("o") ? args[++i] ?? "" : "errexit";
    if (name === "noexec" || !/^[a-z][a-z-]*$/.test(name)) return false;
  }
  return false;
};

/** A word that asks for help or a list says the same in quotes, which plain() would hide. */
const QUOTED = /(?<![^\s])(["'])(-h|--help|--version|-l|--list|--list-tests)\1(?![^\s;&|()<>])/g;
const SUBSTITUTION = /[$<>]\(([^()]*)\)|`([^`]*)`/g;
/** A $(…), <(…) or `…` is a word of the command around it, and its own text is read as commands: else the words after its
 *  end would be a new command, and cat $(git root)/a.test.sh a run. */
const apart = (text: string): string => {
  const inner: string[] = [];
  let out = text, was = "";
  // a loop: the inner one of two first
  while (out !== was) {
    was = out;
    out = out.replace(SUBSTITUTION, (_, a?: string, b?: string) => { inner.push(a ?? b ?? ""); return "?"; });
  }
  return [out, ...inner].join("\n");
};
/** A redirection and its file are no words of the command, glued to a word or not. */
const REDIRECT = /(?:(?<![^\s;&|()])\d+|&)?(?:>>|>\||>&|<<<|<&|<>|>|<)[ \t]*[^\s;&|()<>]*/g;

const runs = (w: string[]): boolean => {
  const prog = w[0] ?? "";
  if (/^(.*\/)?(docker|podman)$/.test(prog)) return w[1] === "run" && runs(program(inside(w)));
  if (PYTHON.test(prog)) return pythonTests(w.slice(1));
  if (SHELL.test(prog)) return shellTests(w.slice(1));
  return runsScript(prog, w.slice(1));
};
/** Whether a command of the check runs Python's own unittest or a shell test script. */
export const runsTests = (check: string): boolean => commands(apart(plain(check.replace(QUOTED, "$2"))).replace(REDIRECT, " ")).some(runs);
