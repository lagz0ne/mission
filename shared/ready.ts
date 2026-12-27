// Is a machine ready for a project (host-ready)? What a look at it gives: one row for each thing, never a value, a path of a
// secret or a mail address. Always: Mission's Paseo there, a clone with a remote, a fetch, a push (a dry run), free room and
// an account for a lead. Then what the project's own list asks, by names only: mission-needs.json in its repo. The scripts
// change nothing on the machine. server/ready.ts runs them, src/mission/ready.ts uses the rows.

/** The project's list, at the top of its repo. */
export const NEEDS_FILE = "mission-needs.json";

/** One thing of one machine. unknown is not ready, and says why. */
/** firm: it holds also against --anyway. */
export interface ReadyRow { project: string; machine: string; kind: ReadyKind; name: string; state: ReadyState; says: string; at: string; firm?: true }
export type ReadyKind = "git" | "paseo" | "room" | "tool" | "env" | "secret" | "key" | "fill" | "signin";
export type ReadyState = "ready" | "missing" | "unknown";
type Fact = Pick<ReadyRow, "kind" | "name" | "state" | "says">;

/** The list: tools with their lowest version ("" for any; "=1.5.0" for that one, "=1.5" for each 1.5.x), names of env values and secrets, the services whose key a program
 *  needs (by the name it calls, api.example.com), sign-ins (each a choice of
 *  one or more), and the setup command. */
export interface Needs { tools: { name: string; lowest: string }[]; env: string[]; secrets: string[]; keys: string[]; signins: string[][]; setup: string }

/** The sign-ins the check can look at. */
export const SIGNINS = ["github", "claude", "codex"];

/** What a machine, git or Paseo said, fit to show: one line, without mail addresses, sign-ins or keys. All that this look
 *  repeats goes by it. */
export function tidy(text: string): string {
  // one that was cut can end in half a key, which reads as a plain word
  const t = text.length < SAID_MAX ? text : text.slice(0, SAID_MAX).replace(/\S*$/, "...");
  return t.replace(/\S*@\S*/g, "...")
    .replace(/\b(bearer)\s+\S+/gi, "$1 ...")
    .replace(/(token|key|secret|password)(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1$2...")
    .replace(/[\w+-]{24,}/g, (w) => (/\d/.test(w) && /[A-Za-z]/.test(w) ? "..." : w))
    .replace(/\s+/g, " ").trim().slice(0, 200);
}
const SAID_MAX = 400;

/** A name that is a key by its look: somebody wrote the value in place of its name. */
const KEYLIKE = /^(gh[a-z]_|github_pat_|sk-)|^.{65}/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/, TOOL = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/, VERSION = /^=?\d+(\.\d+)*$/, SERVICE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const FIELDS = ["tools", "env", "secrets", "keys", "signins", "setup"];
/** The list as it is written. An Error for one that does not read; it never repeats an entry, which could be a value. whole: also for a field
 *  that is not known or is null, as a fill takes away what the list does not name. */
export function needsOf(text: string, whole = false): Needs {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("it is not JSON"); }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("it is not an object");
  const get = (k: string): unknown => Reflect.get(raw, k);
  if (whole && Object.keys(raw).some((k) => !FIELDS.includes(k))) throw new Error("it has a field that is none of " + FIELDS.join(", "));
  if (whole) for (const k of FIELDS) if (get(k) === null) throw new Error(k + " is null");
  const names = (k: string, good: (x: string) => boolean, what: string): string[] => {
    const v = get(k) ?? [];
    if (!Array.isArray(v)) throw new Error(k + " is not a list of names");
    return v.map((x: unknown, i) => { if (typeof x !== "string" || !good(x) || KEYLIKE.test(x)) throw new Error("entry " + (i + 1) + " of " + k + " is not " + what); return x; });
  };
  const tools = get("tools") ?? {}, setup = get("setup") ?? "";
  if (tools === null || typeof tools !== "object" || Array.isArray(tools)) throw new Error('tools is not an object of names and lowest versions ("" for any)');
  if (typeof setup !== "string") throw new Error("setup is not a command");
  return {
    tools: Object.entries(tools).map(([name, v]: [string, unknown], i) => {
      if (!TOOL.test(name) || KEYLIKE.test(name) || typeof v !== "string" || !(v === "" || VERSION.test(v))) throw new Error("entry " + (i + 1) + ' of tools is not a name and a lowest version ("" for any, "=1.5.0" for that one)');
      return { name, lowest: v };
    }),
    env: names("env", (x) => NAME.test(x), "a name"),
    secrets: names("secrets", (x) => NAME.test(x), "a name"),
    keys: names("keys", (x) => SERVICE.test(x), "the name of a service"),
    signins: names("signins", (x) => x.split(" or ").every((y) => SIGNINS.includes(y)), "one of " + SIGNINS.join(", ") + ' (or two with "or")').map((x) => x.split(" or ")),
    setup,
  };
}

/** The last line of a script. Without it, some of its lines did not come. */
const END = "echo mission-ready-end";
// What both scripts say with; the home side takes out what must not show (tidy). Their names begin with _, as no tool's can.
const WORDS = [
  "_fact() { printf 'mission-ready|%s|%s|%s|%s\\n' \"$1\" \"$2\" \"$3\" \"$4\"; }",
  '_t() { s=$1; shift; if command -v timeout >/dev/null 2>&1; then timeout "$s" "$@"; else "$@"; fi; }',
  "_why() { l=$(printf '%s\\n' \"$1\" | grep -iE 'denied|fatal|error|refus|cannot|could not' | head -n 1); [ -n \"$l\" ] || l=$(printf '%s\\n' \"$1\" | grep -v '^ *$' | head -n 1); printf '%s' \"${l:-git gave no reason}\" | tr -d '\\r' | cut -c1-" + SAID_MAX + "; }",
];

/** The general lines, in the clone $1. $2 yes: the project has a remote at home, so a clone with none is not ready.
 *  $3 list: give the project's list as this clone has it (home has no clone of the project). */
export const READY_LOOK = [
  ...WORDS,
  'command -v git >/dev/null 2>&1 || { _fact git clone missing "git is not there"; ' + END + '; exit 0; }',
  'cd "$1" 2>/dev/null || { _fact git clone missing "the folder that the config names for its clone is not there"; ' + END + '; exit 0; }',
  'git rev-parse --git-dir >/dev/null 2>&1 || { _fact git clone missing "the folder that the config names for its clone is no git clone"; ' + END + '; exit 0; }',
  '_fact git clone ready "Its clone is there."',
  "k=$(df -Pk . \"$HOME\" 2>/dev/null | awk 'NR > 1 && $4 ~ /^[0-9]+$/ { if (m == \"\" || $4 + 0 < m + 0) m = $4 } END { print m }')",
  '_fact room disk "${k:-?}" ""',
  'if ! git remote get-url origin >/dev/null 2>&1; then',
  '  if [ "$2" = yes ]; then _fact git remote missing "Its clone has no remote: git remote add origin <url> in it."',
  '  else _fact git remote ready "Its clone has no remote: a lead works in its main folder, and its commits stay on this machine."; fi',
  'else',
  '  _fact git remote ready "Its clone has a remote."',
  // no question on the terminal, of git or of ssh
  '  export GIT_TERMINAL_PROMPT=0',
  '  [ -n "${GIT_SSH:-}" ] || export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-$(git config core.sshCommand || echo ssh)} -o BatchMode=yes"',
  '  out=$(_t 20 git ls-remote --exit-code origin refs/heads/main </dev/null 2>&1); rc=$?',
  '  case $rc in',
  '    0) _fact git fetch ready "Origin answers, and has main." ;;',
  '    2) if [ "$2" = yes ]; then _fact git fetch missing "Origin has no main, where a worktree starts."; else _fact git fetch ready "Origin answers, with no main: a lead works in the main folder."; fi ;;',
  '    124) _fact git fetch unknown "Origin gave no answer in 20 s." ;;',
  '    *) _fact git fetch missing "Origin cannot be read: $(_why "$out")" ;;',
  '  esac',
  // a dry run: origin is asked for the right to push, and nothing goes there
  '  out=$(_t 30 git push --dry-run --no-verify --recurse-submodules=no origin HEAD:refs/heads/mission-ready </dev/null 2>&1); rc=$?',
  '  case $rc in',
  '    0) _fact git push ready "Origin takes a push (a dry run; a rule of a branch does not show in it)." ;;',
  '    124) _fact git push unknown "Origin gave no answer to a push in 30 s." ;;',
  '    *) _fact git push missing "Origin takes no push from it: $(_why "$out")" ;;',
  '  esac',
  'fi',
  'if [ "$3" = list ]; then for r in origin/main HEAD; do',
  '  if git cat-file -e "$r:' + NEEDS_FILE + "\" 2>/dev/null; then echo 'mission-needs|'; git show \"$r:" + NEEDS_FILE + "\" | head -c 20000 | base64 | while IFS= read -r l; do printf 'mission-needs|%s\\n' \"$l\"; done; break; fi",
  'done; fi',
  END,
  'exit 0',
].join("\n");

/** What the list asks, in the clone $1: "<kind> <name>" lines on stdin; "tool <name> version" also runs the tool for its
 *  version, "tool <name>" runs nothing. there says where a name was found, or a version. */
export const READY_ITEMS = [
  ...WORDS,
  'cd "$1" 2>/dev/null || exit 1',
  // an agent's shell reads the profile too, so what only a login shell has is there for it
  '_login() { _t 10 "${SHELL:-sh}" -lc "$1" </dev/null 2>/dev/null; }',
  "_version() { printf '%s\\n' \"$1\" | grep -Eo '[0-9]+(\\.[0-9]+)+' | head -n 1; }",
  // a file that runs, never a word of the shell itself or of this script
  '_path() { ( IFS=:; for p in $PATH; do [ -f "$p/$1" ] && [ -x "$p/$1" ] && exit 0; done; exit 1 ); }',
  "_far() { f=$(_login \"command -v $1\" | grep '^/' | tail -n 1); [ -f \"$f\" ] && [ -x \"$f\" ]; }",
  'while read -r kind name ask; do case $kind in',
  // the few that say their version by a word; no other tool is called with a word, which it could take for work
  '  tool)',
  '    case $name in go|helm|openssl) w=version ;; kubectl) w="version --client" ;; *) w=--version ;; esac',
  '    if _path "$name"; then v=; [ -z "$ask" ] || v=$(_version "$(_t 10 env "$name" $w </dev/null 2>&1)"); _fact tool "$name" there "$v"',
  '    elif _far "$name"; then v=; [ -z "$ask" ] || v=$(_version "$(_login "$name $w")"); _fact tool "$name" there "$v"',
  '    else _fact tool "$name" missing ""; fi ;;',
  '  env|secret)',
  '    if [ -n "$(printenv "$name" 2>/dev/null)" ]; then _fact "$kind" "$name" there "the environment of its Paseo has it"',
  '    elif _path mission-values && mission-values names 2>/dev/null </dev/null | grep -qxF "$name"; then _fact "$kind" "$name" there "it is in the values that home sent"',
  '    elif [ -n "$(_login "printenv $name")" ]; then _fact "$kind" "$name" there "a login shell has it"',
  '    elif grep -qsE "^[[:space:]]*(export[[:space:]]+)?$name=." .env .env.local; then _fact "$kind" "$name" there "a .env file of its clone has it"',
  '    else _fact "$kind" "$name" missing ""; fi ;;',
  '  signin)',
  '    case $name in github) c=gh; set -- auth token ;; claude) c=claude; set -- auth status ;; codex) c=codex; set -- login status ;; *) continue ;; esac',
  '    if ! _path "$c"; then _fact signin "$name" missing "$c is not there"',
  '    elif _t 15 "$c" "$@" </dev/null >/dev/null 2>&1; then _fact signin "$name" there ""',
  '    else _fact signin "$name" missing "$c has no sign-in"; fi ;;',
  'esac; done',
  END,
  'exit 0',
].join("\n");

/** The words READY_ITEMS reads for a list. */
export const itemWords = (n: Needs): string => [...n.tools.map((x) => "tool " + x.name + (x.lowest === "" ? "" : " version")), ...n.env.map((x) => "env " + x), ...n.secrets.map((x) => "secret " + x), ...new Set(n.signins.flat().map((x) => "signin " + x))].map((x) => x + "\n").join("");

const KINDS: readonly string[] = ["git", "paseo", "room", "tool", "env", "secret", "signin"];
const isKind = (x: string): x is ReadyKind => KINDS.includes(x);

interface Said { kind: ReadyKind; name: string; state: string; says: string }
/** The lines of a script; a list in base64 as its text, null for no list. whole: it ran to its end, so what it did not say
 *  is not there; else that is not known, and a list can be cut. */
export function saidOf(o: { code: number | null; out: string }): { said: Said[]; list: string | null; whole: boolean } {
  const said: Said[] = [], lines = o.out.split("\n"), whole = o.code === 0 && lines.some((l) => l.trim() === "mission-ready-end");
  let b64: string | null = null;
  // the last line of one that was cut may be half a line
  for (const l of whole ? lines : lines.slice(0, -1)) {
    const m = /^mission-ready\|([a-z]+)\|([^|]*)\|([^|]*)\|(.*)$/.exec(l), n = /^mission-needs\|([A-Za-z0-9+/=]*)\s*$/.exec(l);
    if (m && isKind(m[1] ?? "")) said.push({ kind: m[1] as ReadyKind, name: m[2] ?? "", state: m[3] ?? "", says: tidy(m[4] ?? "") });
    if (n) b64 = (b64 ?? "") + (n[1] ?? "");
  }
  return { said, whole, list: b64 === null || !whole ? null : new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) };
}

/** Less than this is no room for a worktree, its modules and a build. */
export const ROOM_KB = 5 * 1024 * 1024;

const GENERAL: readonly { kind: "git" | "room"; name: string }[] = [{ kind: "git", name: "clone" }, { kind: "room", name: "disk" }, { kind: "git", name: "remote" }, { kind: "git", name: "fetch" }, { kind: "git", name: "push" }];
/** The rows of the general lines. A script that ended early leaves the lines it did not say as unknown. */
export function generalRows({ said, whole }: { said: readonly Said[]; whole: boolean }): Fact[] {
  const rows = said.filter((x) => x.kind === "git" || x.kind === "room").map((x): Fact => {
    if (x.kind !== "room") return { kind: x.kind, name: x.name, state: x.state === "ready" || x.state === "missing" ? x.state : "unknown", says: x.says };
    const kb = /^\d+$/.test(x.state) ? Number(x.state) : null, gb = kb === null ? "" : (kb / 1024 / 1024).toFixed(1) + " GB free";
    return { kind: "room", name: "disk", ...(kb === null ? { state: "unknown", says: "How much room is free does not read." } : kb < ROOM_KB ? { state: "missing", says: gb + ", " + ROOM_KB / 1024 / 1024 + " GB is needed." } : { state: "ready", says: gb + "." }) };
  });
  return whole ? rows : [...rows, ...GENERAL.filter((g) => !rows.some((r) => r.kind === g.kind && r.name === g.name)).map((g): Fact => ({ ...g, state: "unknown", says: "The look ended before it came to this." }))];
}

/** Is version a at least b? By numbers, a part that is not there is 0. */
export function atLeast(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d !== 0) return d > 0; }
  return true;
}

/** Is version a what a list asks: at least 1.5, or with "=1.5" one whose first numbers are those? */
export function fits(a: string, asked: string): boolean {
  if (!asked.startsWith("=")) return atLeast(a, asked);
  const x = a.split(".").map(Number);
  return asked.slice(1).split(".").every((n, i) => (x[i] ?? 0) === Number(n));
}

/** One account of a lead on the machine. good "unseen": its Paseo has no way to look at such a sign-in; "failed": the question
 *  about it failed, why says how. */
export interface AccountLook { id: string; good: boolean | "unseen" | "failed"; why: string }

/** Can a lead be signed in there? One account that works is enough. One that its Paseo cannot look at does not stop
 *  a start: the row says so, as the first turn is what tells then. A question that failed does stop it. */
export function leadRow(all: readonly AccountLook[]): Fact {
  const good = all.filter((x) => x.good === true), unseen = all.filter((x) => x.good === "unseen"), failed = all.filter((x) => x.good === "failed"), names = (l: readonly AccountLook[]): string => l.map((x) => x.id).join(", ");
  const row = (state: ReadyState, says: string): Fact => ({ kind: "signin", name: "lead", state, says });
  if (good.length > 0) return row("ready", "A lead can run on " + names(good) + " (a stored sign-in; it can be out of date).");
  if (unseen.length > 0) return row("ready", "A lead can run on " + names(unseen) + "; Mission cannot look at that sign-in, only its first turn tells.");
  if (failed.length > 0) return row("unknown", "Whether a lead is signed in could not be asked: " + failed.map((x) => x.id + ": " + x.why).join("; ") + ".");
  return row("missing", all.length === 0 ? "The config names no account for a lead." : "No account for a lead is signed in: " + all.map((x) => x.id + ": " + (x.why || "no reason given")).join("; ") + ".");
}

/** The same for the project chat, where the config gives it an account of its own, the first. It stops no lead, so it is always "ready". */
export function chatRow(all: readonly AccountLook[]): Fact {
  const r = leadRow(all), own = all[0], each = (l: readonly AccountLook[]): string => l.map((x) => x.id + ": " + (x.why || "no reason given")).join("; ");
  const named = own?.good === false ? " Not on " + own.id + ", which the config names for it: " + (own.why || "no reason given") + "."
    : own?.good === "failed" ? " Whether it can on " + own.id + ", which the config names for it, is not known: " + (own.why || "no reason given") + "." : "";
  return { ...r, name: "reporter", state: "ready", says: r.state === "ready" ? r.says.replace("A lead can", "The project chat can") + named
    : r.state === "unknown" ? "Whether the project chat has an account there is not known: " + each(all.filter((x) => x.good === "failed")) + "."
      : "The project chat has no account there that is signed in: " + each(all) + "." };
}

/** Do the settings of these Claude accounts there have Mission's hooks? out: what the program of mission-setup --host says it would
 *  do, one line for each settings file (server/lead-shim.ts SETTINGS_MERGE), null when there is none; late: it did not come in time;
 *  dirs: the folder of an account, where it has its own. Only the words known here come into the row, in this row's own words: a
 *  terminal's text can hold a path or worse. Never "missing", as a lead runs without them. */
export function hooksRow(a: { host: string; accounts: readonly string[]; dirs: Record<string, string>; code: number | null; out: string | null; late?: boolean }): Fact {
  const row = (says: string): Fact => ({ kind: "paseo", name: "hooks", state: "ready", says });
  const whole = a.code === 0 && /^mission-settings-ok \d+$/.test(a.out?.trim().split("\n").pop()?.trim() ?? "");
  if (a.out === null || !whole) return row("Whether Mission's hooks are in the settings there is not known: " + (a.late ? "no answer in time." : "its answer did not read."));
  const said = a.out.split("\n").flatMap((l) => { const m = /^(.*?\/settings\.json): (.+?)\s*$/.exec(l); return m ? [{ file: m[1] ?? "", what: m[2] ?? "" }] : []; });
  const there: string[] = [], not: string[] = [], out: string[] = [], checkout: string[] = [], odd: string[] = [];
  for (const id of a.accounts) {
    // the first file is the one of an account with no folder of its own; a path in the home there comes with ~, and one whose home
    // is not known here goes by the longest file that fits
    const own = (a.dirs[id] ?? "").trim().replace(/^\$HOME(?=\/)/, "~").replace(/\/+$/, "") + "/settings.json";
    const file = a.dirs[id] === undefined ? said[0]?.file : (said.find((x) => x.file === own)
      ?? said.filter((x) => x.file.startsWith("~/") && own.startsWith("/") && own.endsWith(x.file.slice(1))).toSorted((x, y) => y.file.length - x.file.length)[0])?.file;
    const what = said.filter((x) => x.file === file).map((x) => x.what), is = (re: RegExp): boolean => what.some((x) => re.test(x));
    if (is(/^would have put in the mission hooks \((a new file|a copy first)\)$/)) not.push(id);
    else if (is(/^left out by hand: /)) out.push(id);
    else if (is(/^it has the mission-hook of a checkout; that one stays, left alone$/)) checkout.push(id);
    else if (is(/^as is$/)) there.push(id);
    else odd.push(id + " (" + (what.length === 0 ? "its settings were not looked at" : is(/^no such folder, left alone$/) ? "its folder is not there"
      : is(/^read-only, left alone$/) ? "its settings are read-only" : is(/^(not JSON|not a JSON object|hooks is not an object|hooks\.\w+ is not a list of hook groups), left alone$/) ? "its settings do not read" : "its answer did not read") + ")");
  }
  const put = "mission-setup --host " + a.host;
  return row([
    there.length ? "Mission's hooks are in the settings of " + there.join(", ") + "." : "",
    not.length ? "Mission's hooks are not all in the settings of " + not.join(", ") + ": a lead runs without them. To put them there: " + put + "." : "",
    out.length ? "Taken out by hand for " + out.join(", ") + ", and they stay out. To put them back: " + put + " --hooks-again." : "",
    checkout.length ? "The settings of " + checkout.join(", ") + " have the hook of a checkout of Mission, and mission-setup leaves them alone: whether all of the hooks are there is not known." : "",
    odd.length ? "Not known for " + odd.join(", ") + "." : "",
  ].filter((x) => x !== "").join(" "));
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
      // the asked version with no "=": the app shows a row that is not ready only in these words
      const x = of("tool", name), kind = "tool", asked = lowest.replace("=", "");
      if (!x) return quiet(kind, name);
      if (x.state !== "there") return { kind, name, state: "missing", says: name + (asked ? " " + asked : "") + " is needed, it is not there." };
      if (lowest === "") return { kind, name, state: "ready", says: name + (x.says ? " " + x.says : "") + " is there." };
      if (x.says === "") return { kind, name, state: "unknown", says: name + " " + asked + " is needed, and the one there does not say its version." };
      return fits(x.says, lowest) ? { kind, name, state: "ready", says: name + " " + x.says + " is there" + (lowest === asked ? "." : ", the list asks for " + lowest + ".") } : { kind, name, state: "missing", says: name + " " + asked + " is needed, " + x.says + " is there." };
    }),
    ...n.env.map((x) => has("env", x)),
    ...n.secrets.map((x) => has("secret", x)),
    // only the gate of a container adds a key; elsewhere the project has its own way
    ...n.keys.map((x): Fact => ({ kind: "key", name: x, state: "ready", says: "The key for " + x + " was not looked at: only a machine with a fill gets it from Mission." })),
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
