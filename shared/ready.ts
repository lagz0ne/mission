// Is a machine ready for a project (host-ready)? What a look at it gives: one row for each thing, never a value, a path of a
// secret or a mail address. Always: Mission's Paseo there, a clone with a remote, a fetch, a push (a dry run), free room and
// an account for a lead. Then what the project's own list asks, by names only: mission-needs.json in its repo. The scripts
// change nothing on the machine. server/ready.ts runs them, src/mission/ready.ts uses the rows.

/** The project's list, at the top of its repo. */
export const NEEDS_FILE = "mission-needs.json";

/** One thing of one machine. unknown is not ready, and says why. */
export interface ReadyRow { project: string; machine: string; kind: ReadyKind; name: string; state: ReadyState; says: string; at: string }
export type ReadyKind = "git" | "paseo" | "room" | "tool" | "env" | "secret" | "signin";
export type ReadyState = "ready" | "missing" | "unknown";
type Fact = Pick<ReadyRow, "kind" | "name" | "state" | "says">;

/** The list: tools with their lowest version ("" for any), names of env values and secrets, sign-ins (each a choice of
 *  one or more), and the setup command. */
export interface Needs { tools: { name: string; lowest: string }[]; env: string[]; secrets: string[]; signins: string[][]; setup: string }

/** The sign-ins the check can look at. */
export const SIGNINS = ["github", "claude", "codex"];

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/, TOOL = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/, VERSION = /^\d+(\.\d+)*$/;

/** The list as it is written. An Error for one that does not read; it never repeats an entry, which could be a value. */
export function needsOf(text: string): Needs {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("it is not JSON"); }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("it is not an object");
  const get = (k: string): unknown => Reflect.get(raw, k);
  const names = (k: string, good: (x: string) => boolean, what: string): string[] => {
    const v = get(k) ?? [];
    if (!Array.isArray(v)) throw new Error(k + " is not a list of names");
    return v.map((x: unknown, i) => { if (typeof x !== "string" || !good(x)) throw new Error("entry " + (i + 1) + " of " + k + " is not " + what); return x; });
  };
  const tools = get("tools") ?? {}, setup = get("setup") ?? "";
  if (tools === null || typeof tools !== "object" || Array.isArray(tools)) throw new Error('tools is not an object of names and lowest versions ("" for any)');
  if (typeof setup !== "string") throw new Error("setup is not a command");
  return {
    tools: Object.entries(tools).map(([name, v]: [string, unknown], i) => {
      if (!TOOL.test(name) || typeof v !== "string" || !(v === "" || VERSION.test(v))) throw new Error("entry " + (i + 1) + ' of tools is not a name and a lowest version ("" for any)');
      return { name, lowest: v };
    }),
    env: names("env", (x) => NAME.test(x), "a name"),
    secrets: names("secrets", (x) => NAME.test(x), "a name"),
    signins: names("signins", (x) => x.split(" or ").every((y) => SIGNINS.includes(y)), "one of " + SIGNINS.join(", ") + ' (or two with "or")').map((x) => x.split(" or ")),
    setup,
  };
}

// What both scripts say with. No word with an @ in it goes out: a mail address, or a URL with a sign-in in it.
const WORDS = [
  "fact() { printf 'mission-ready|%s|%s|%s|%s\\n' \"$1\" \"$2\" \"$3\" \"$4\"; }",
  't() { s=$1; shift; if command -v timeout >/dev/null 2>&1; then timeout "$s" "$@"; else "$@"; fi; }',
  "why() { l=$(printf '%s\\n' \"$1\" | grep -iE 'denied|fatal|error|refus|cannot|could not' | head -n 1); [ -n \"$l\" ] || l=$(printf '%s\\n' \"$1\" | grep -v '^ *$' | head -n 1); printf '%s' \"${l:-git gave no reason}\" | tr -d '\\r' | sed 's/[^ ]*@[^ ]*/.../g' | cut -c1-200; }",
];

/** The general lines, in the clone $1. $2 yes: the project has a remote at home, so a clone with none is not ready.
 *  $3 list: give the project's list as this clone has it (home has no clone of the project). */
export const READY_LOOK = [
  ...WORDS,
  'command -v git >/dev/null 2>&1 || { fact git clone missing "git is not there"; exit 0; }',
  'cd "$1" 2>/dev/null || { fact git clone missing "the folder that the config names for its clone is not there"; exit 0; }',
  'git rev-parse --git-dir >/dev/null 2>&1 || { fact git clone missing "the folder that the config names for its clone is no git clone"; exit 0; }',
  'fact git clone ready "Its clone is there."',
  "k=$(df -Pk . \"$HOME\" 2>/dev/null | awk 'NR > 1 && $4 ~ /^[0-9]+$/ { if (m == \"\" || $4 + 0 < m + 0) m = $4 } END { print m }')",
  'fact room disk "${k:-?}" ""',
  'if ! git remote get-url origin >/dev/null 2>&1; then',
  '  if [ "$2" = yes ]; then fact git remote missing "Its clone has no remote: git remote add origin <url> in it."',
  '  else fact git remote ready "Its clone has no remote: a lead works in its main folder, and its commits stay on this machine."; fi',
  'else',
  '  fact git remote ready "Its clone has a remote."',
  // no question on the terminal, of git or of ssh
  '  export GIT_TERMINAL_PROMPT=0',
  '  [ -n "${GIT_SSH:-}" ] || export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-$(git config core.sshCommand || echo ssh)} -o BatchMode=yes"',
  '  out=$(t 20 git ls-remote --exit-code origin refs/heads/main </dev/null 2>&1); rc=$?',
  '  case $rc in',
  '    0) fact git fetch ready "Origin answers, and has main." ;;',
  '    2) if [ "$2" = yes ]; then fact git fetch missing "Origin has no main, where a worktree starts."; else fact git fetch ready "Origin answers, with no main: a lead works in the main folder."; fi ;;',
  '    124) fact git fetch unknown "Origin gave no answer in 20 s." ;;',
  '    *) fact git fetch missing "Origin cannot be read: $(why "$out")" ;;',
  '  esac',
  // a dry run: origin is asked for the right to push, and nothing goes there
  '  out=$(t 30 git push --dry-run --no-verify --recurse-submodules=no origin HEAD:refs/heads/mission-ready </dev/null 2>&1); rc=$?',
  '  case $rc in',
  '    0) fact git push ready "Origin takes a push (a dry run; a rule of a branch does not show in it)." ;;',
  '    124) fact git push unknown "Origin gave no answer to a push in 30 s." ;;',
  '    *) fact git push missing "Origin takes no push from it: $(why "$out")" ;;',
  '  esac',
  'fi',
  'if [ "$3" = list ]; then for r in origin/main HEAD; do',
  '  if git cat-file -e "$r:' + NEEDS_FILE + "\" 2>/dev/null; then git show \"$r:" + NEEDS_FILE + "\" | head -c 20000 | base64 | while IFS= read -r l; do printf 'mission-needs|%s\\n' \"$l\"; done; break; fi",
  'done; fi',
  'exit 0',
].join("\n");

/** What the list asks, in the clone $1: "<kind> <name>" lines on stdin. there says where a name was found, or a version. */
export const READY_ITEMS = [
  ...WORDS,
  'cd "$1" 2>/dev/null || exit 1',
  // an agent's shell reads the profile too, so what only a login shell has is there for it
  'login() { t 10 "${SHELL:-sh}" -lc "$1" </dev/null 2>/dev/null; }',
  "version() { printf '%s\\n' \"$1\" | grep -Eo '[0-9]+(\\.[0-9]+)+' | head -n 1; }",
  'while read -r kind name; do case $kind in',
  // the few that say their version by a word; no other tool is called with a word, which it could take for work
  '  tool)',
  '    case $name in go|helm|openssl) w=version ;; kubectl) w="version --client" ;; *) w=--version ;; esac',
  '    if command -v "$name" >/dev/null 2>&1; then',
  '      v=$(version "$(t 10 "$name" $w </dev/null 2>&1)")',
  '      fact tool "$name" there "$v"',
  '    elif [ -n "$(login "command -v $name")" ]; then',
  '      v=$(version "$(login "$name $w")")',
  '      fact tool "$name" there "$v"',
  '    else fact tool "$name" missing ""; fi ;;',
  '  env|secret)',
  '    if [ -n "$(printenv "$name" 2>/dev/null)" ]; then fact "$kind" "$name" there "the environment of its Paseo has it"',
  '    elif command -v mission-values >/dev/null 2>&1 && mission-values names 2>/dev/null </dev/null | grep -qxF "$name"; then fact "$kind" "$name" there "it is in the values that home sent"',
  '    elif [ -n "$(login "printenv $name")" ]; then fact "$kind" "$name" there "a login shell has it"',
  '    elif grep -qsE "^[[:space:]]*(export[[:space:]]+)?$name=." .env .env.local; then fact "$kind" "$name" there "a .env file of its clone has it"',
  '    else fact "$kind" "$name" missing ""; fi ;;',
  '  signin)',
  '    case $name in github) c=gh; set -- auth token ;; claude) c=claude; set -- auth status ;; codex) c=codex; set -- login status ;; *) continue ;; esac',
  '    if ! command -v "$c" >/dev/null 2>&1; then fact signin "$name" missing "$c is not there"',
  '    elif t 15 "$c" "$@" </dev/null >/dev/null 2>&1; then fact signin "$name" there ""',
  '    else fact signin "$name" missing "$c has no sign-in"; fi ;;',
  'esac; done',
  'exit 0',
].join("\n");

/** The words READY_ITEMS reads for a list. */
export const itemWords = (n: Needs): string => [...n.tools.map((x) => "tool " + x.name), ...n.env.map((x) => "env " + x), ...n.secrets.map((x) => "secret " + x), ...new Set(n.signins.flat().map((x) => "signin " + x))].map((x) => x + "\n").join("");

const KINDS: readonly string[] = ["git", "paseo", "room", "tool", "env", "secret", "signin"];
const isKind = (x: string): x is ReadyKind => KINDS.includes(x);

interface Said { kind: ReadyKind; name: string; state: string; says: string }
/** The lines of a script; a list in base64 as its text. */
export function saidOf(out: string): { said: Said[]; list: string | null } {
  const said: Said[] = [];
  let b64 = "";
  for (const l of out.split("\n")) {
    const m = /^mission-ready\|([a-z]+)\|([^|]*)\|([^|]*)\|(.*)$/.exec(l), n = /^mission-needs\|([A-Za-z0-9+/=]*)\s*$/.exec(l);
    if (m && isKind(m[1] ?? "")) said.push({ kind: m[1] as ReadyKind, name: m[2] ?? "", state: m[3] ?? "", says: (m[4] ?? "").trim() });
    if (n) b64 += n[1] ?? "";
  }
  return { said, list: b64 === "" ? null : new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) };
}

/** Less than this is no room for a worktree, its modules and a build. */
export const ROOM_KB = 5 * 1024 * 1024;

/** The rows of the general lines. A script that ended early leaves the lines it did not say as unknown. */
export function generalRows(said: readonly Said[]): Fact[] {
  const rows = said.filter((x) => x.kind === "git" || x.kind === "room").map((x): Fact => {
    if (x.kind !== "room") return { kind: x.kind, name: x.name, state: x.state === "ready" || x.state === "missing" ? x.state : "unknown", says: x.says };
    const kb = /^\d+$/.test(x.state) ? Number(x.state) : null, gb = kb === null ? "" : (kb / 1024 / 1024).toFixed(1) + " GB free";
    return { kind: "room", name: "disk", ...(kb === null ? { state: "unknown", says: "How much room is free does not read." } : kb < ROOM_KB ? { state: "missing", says: gb + ", " + ROOM_KB / 1024 / 1024 + " GB is needed." } : { state: "ready", says: gb + "." }) };
  });
  return rows.length > 0 ? rows : [{ kind: "git", name: "clone", state: "unknown", says: "The look at its clone gave no answer." }];
}

/** Is version a at least b? By numbers, a part that is not there is 0. */
export function atLeast(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d !== 0) return d > 0; }
  return true;
}

/** One account of a lead on the machine. good null: Mission cannot look at its sign-in. */
export interface AccountLook { id: string; good: boolean | null; why: string }

/** Can a lead be signed in there? One account that works is enough. One that cannot be looked at does not stop a start: the
 *  row says so, as the first turn is what tells then. */
export function leadRow(all: readonly AccountLook[]): Fact {
  const good = all.filter((x) => x.good === true), unseen = all.filter((x) => x.good === null), names = (l: readonly AccountLook[]): string => l.map((x) => x.id).join(", ");
  const row = (state: ReadyState, says: string): Fact => ({ kind: "signin", name: "lead", state, says });
  if (good.length > 0) return row("ready", "A lead can run on " + names(good) + " (a stored sign-in; it can be out of date).");
  if (unseen.length > 0) return row("ready", "A lead can run on " + names(unseen) + "; Mission cannot look at that sign-in, only its first turn tells.");
  return row("missing", all.length === 0 ? "The config names no account for a lead." : "No account for a lead is signed in: " + all.map((x) => x.id + ": " + (x.why || "no reason given")).join("; ") + ".");
}

/** The rows of the project's list, from what READY_ITEMS said and the accounts of the machine's Paseo. */
export function needRows(n: Needs, said: readonly Said[], accounts: readonly (AccountLook & { base: string })[]): Fact[] {
  const of = (kind: string, name: string): Said | undefined => said.find((x) => x.kind === kind && x.name === name);
  const quiet = (kind: ReadyKind, name: string): Fact => ({ kind, name, state: "unknown", says: "The look at it gave no answer." });
  const has = (kind: "env" | "secret", name: string): Fact => {
    const x = of(kind, name), what = kind === "env" ? "The env value " : "The secret ";
    return !x ? quiet(kind, name) : x.state === "there" ? { kind, name, state: "ready", says: what + name + " is there: " + x.says + "." } : { kind, name, state: "missing", says: what + name + " is not there." };
  };
  return [
    ...n.tools.map(({ name, lowest }): Fact => {
      const x = of("tool", name), kind = "tool";
      if (!x) return quiet(kind, name);
      if (x.state !== "there") return { kind, name, state: "missing", says: name + (lowest ? " " + lowest : "") + " is needed, it is not there." };
      if (lowest === "") return { kind, name, state: "ready", says: name + (x.says ? " " + x.says : "") + " is there." };
      if (x.says === "") return { kind, name, state: "unknown", says: name + " " + lowest + " is needed, and the one there does not say its version." };
      return atLeast(x.says, lowest) ? { kind, name, state: "ready", says: name + " " + x.says + " is there." } : { kind, name, state: "missing", says: name + " " + lowest + " is needed, " + x.says + " is there." };
    }),
    ...n.env.map((x) => has("env", x)),
    ...n.secrets.map((x) => has("secret", x)),
    ...n.signins.map((any): Fact => {
      const kind = "signin", name = any.join(" or ");
      const looks = any.map((one) => {
        const mine = accounts.find((a) => (a.base === one || a.id === one) && a.good === true), x = of("signin", one);
        return { one, x, ok: mine !== undefined || x?.state === "there" };
      });
      const ok = looks.find((l) => l.ok);
      if (ok) return { kind, name, state: "ready", says: ok.one + " has a stored sign-in; it can be out of date." };
      if (looks.some((l) => !l.x)) return quiet(kind, name);
      return { kind, name, state: "missing", says: "Not signed in: " + looks.map((l) => l.x?.says || l.one).join("; ") + "." };
    }),
  ];
}

/** Is the machine ready? The rows that say no; none: ready. */
export const notReady = (rows: readonly ReadyRow[]): ReadyRow[] => rows.filter((x) => x.state !== "ready");
/** 0 all ready, 1 something is missing, 2 something is unknown and nothing is missing. */
export const readyExit = (rows: readonly ReadyRow[]): number => (rows.some((x) => x.state === "missing") ? 1 : rows.some((x) => x.state === "unknown") ? 2 : 0);
/** A row as a line for the human. */
export const readyLine = (x: ReadyRow): string => x.state.padEnd(8) + (x.kind + " " + x.name).padEnd(16) + " " + x.says;
