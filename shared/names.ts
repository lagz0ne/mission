// names.json (mission/mediator-2 leg rename, 12-23): a mission gets a new shown name, and old names lead to it. The key
// (<project>/<slug>: the ledger file, labels, birth tag, token, worktree, branch) never changes. names.json sits in the
// ledger folder and maps a name to its key: { "create/production-readiness": { "key": "create/throughput", "show": true },
// "create/gym": { "key": "create/tool-max" } }. show: the name people see for that key (one at most). A name with no
// show is merged: send, note and inbox follow it to its key; road and ledger read its own old ledger, with one line that
// says where it went; every other command refuses it and names the way. mission new refuses any name in the file.
// Both cores (src/mission/index.ts, server/core/cli.ts) run each command line through nameStep first. An agent gives the
// key (its labels, grants and tokens are of keys): a name only is refused for it; a merged name with its own ledger runs
// as that ledger's key, as before. Only the mission argument of a command is looked at (MISSION_AT).

export interface NameEntry { key: string; show?: boolean }
export type Names = Record<string, NameEntry>;

const KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** the commands a merged name follows to its key */
export const FOLLOW: readonly string[] = ["send", "note", "inbox"];
/** the commands that read a merged name's own old ledger, when it has one */
export const OLD: readonly string[] = ["road", "ledger"];
/** where a command has its mission: argv[1] for most, after the action for leg show, doer and lead; who, term, terms, board,
 *  list, doctor and reporter have none here (who takes a path, term a command line) */
const AT1 = ["open", "log", "close", "ledger", "leg", "note", "road", "rules", "news", "card", "status", "start", "migrate", "new", "send", "inbox", "retire", "adopt", "worktree", "claim", "free", "pin", "unpin", "verdict"];
export function missionAt(argv: readonly string[]): number {
  const cmd = argv[0] ?? "";
  if (cmd === "doer" || cmd === "lead") return 2;
  if (cmd === "profile") return argv[1] === "add" ? 2 : -1;
  // leg show takes --all anywhere (src/mission/ledger-cmds.ts cmdLegShow)
  if (cmd === "leg" && argv[1] === "show") return argv.findIndex((x, k) => k > 1 && x !== "--all");
  return AT1.includes(cmd) ? 1 : -1;
}

/** The names of names.json text; none for no file. A file that is not right stops the command: a guess could send a
 *  command to the wrong mission. */
export function parseNames(text: string | null): Names {
  if (text == null) return {};
  if (text.trim() === "") throw new Error("names.json is empty. Mend it by hand, or remove it.");
  let o: unknown;
  try { o = JSON.parse(text); } catch { throw new Error("names.json is not JSON. Mend it by hand."); }
  if (o == null || typeof o !== "object" || Array.isArray(o)) throw new Error("names.json: give { \"<name>\": { \"key\": \"<project>/<slug>\", \"show\": true } }");
  const out: Names = {}, shown = new Map<string, string>();
  for (const [name, e] of Object.entries(o)) {
    const key = e != null && typeof e === "object" && "key" in e ? e.key : undefined, show = e != null && typeof e === "object" && "show" in e ? e.show : undefined;
    if (!KEY.test(name) || typeof key !== "string" || !KEY.test(key) || (show !== undefined && typeof show !== "boolean")) throw new Error(`names.json: ${name} needs { "key": "<project>/<slug>" } and maybe "show": true`);
    if (name === key) throw new Error(`names.json: ${name} names itself`);
    // a reporter's mission is made from its project (news, reporter): it has no other name
    if (name.endsWith("/reporter") || key.endsWith("/reporter")) throw new Error(`names.json: a reporter has no other name (${name})`);
    if (show === true) { const had = shown.get(key); if (had) throw new Error(`names.json: ${key} has two shown names, ${had} and ${name}`); shown.set(key, name); }
    out[name] = show === true ? { key, show: true } : { key };
  }
  for (const [name, e] of Object.entries(out)) if (out[e.key]) throw new Error(`names.json: ${name} leads to ${e.key}, which is a name too; give the key`);
  return out;
}

/** The name people see for a key: its shown name, else the key. */
export function shownOf(names: Names, key: string): string {
  return Object.entries(names).find(([, e]) => e.key === key && e.show === true)?.[0] ?? key;
}

/** One command line through names.json: argv with a shown or followed name made its key; a line to print first; or why
 *  the command refuses. The mission is the first argument after the command that has the form <project>/<slug>. */
/** hasLedger: the name has a ledger file; isMission: the name is a mission (a ledger or a handoff file). agent: a caller
 *  that gives keys (an agent id, a far lead or doer, a sender, a tool); keysOnly: a call marked as the stdio tools' with no
 *  agent id: it gives keys too, but gets no more than a person (no old-ledger key). */
export function nameStep(argv: readonly string[], names: Names, hasLedger: (key: string) => boolean, o: { agent: boolean; keysOnly?: boolean; ledgerId?: (key: string) => string | undefined; isMission?: (key: string) => boolean } = { agent: false }): { argv: string[]; line?: string; refuse?: string } {
  // a shown name that is a mission already would lead two ways: the whole file is refused, for every command
  const clash = Object.entries(names).find(([n, x]) => x.show === true && (o.isMission ?? hasLedger)(n));
  if (clash) return { argv: [...argv], refuse: `names.json: ${clash[0]} is a mission already, so it cannot be a shown name of ${clash[1].key}. Mend names.json.` };
  const cmd = argv[0] ?? "", i = missionAt(argv), name = i === -1 ? "" : argv[i] ?? "", e = names[name];
  // A mission key names exactly one ledger inside its project, even without names.json.
  const parts = name.split("/");
  if (name.includes("/") && (parts.length !== 2 || parts.some((x) => x === "" || x === "." || x === ".." || x.includes("\\")))) return { argv: [...argv], refuse: `${name}: give <project>/<slug>, such as create/film-to-markets` };
  // Check the actual destination, including a link from a shown or followed key to an old ledger.
  const follows = e && !o.agent && (e.show || FOLLOW.includes(cmd) || (OLD.includes(cmd) && !hasLedger(name)));
  const destination = follows ? e.key : name;
  if ((!e || follows) && destination.includes("/") && o.ledgerId && Object.keys(names).length) {
    const id = o.ledgerId(destination);
    const alias = id === undefined ? undefined : Object.keys(names).find((k) => o.ledgerId?.(k) === id);
    if (alias) return { argv: [...argv], refuse: `${destination} reaches the ledger of ${alias}. Give its exact name: ${alias}` };
  }
  if (!e) return { argv: [...argv] };
  const to = (key: string) => argv.map((x, k) => (k === i ? key : x)), lead = shownOf(names, e.key);
  if (cmd === "new") return { argv: [...argv], refuse: `${name} is a name of ${e.key} (names.json). Pick another name.` };
  if (o.agent) return hasLedger(name) ? { argv: [...argv] } : { argv: [...argv], refuse: `${name} is a name of ${e.key}; an agent gives the key: mission ${argv.slice(0, i).join(" ")} ${e.key}` };
  // a stdio tool call gives keys: what it is told to run next is a key too (codex round 4)
  const use = o.keysOnly ? e.key : lead;
  if (o.keysOnly && (e.show === true || FOLLOW.includes(cmd) || !hasLedger(name))) return { argv: [...argv], refuse: `${name} is a name of ${e.key}; a tool call gives the key: mission ${argv.slice(0, i).join(" ")} ${e.key}` };
  if (e.show === true) return { argv: to(e.key) };
  if (cmd === "ledger" && argv.includes("--verify")) return { argv: [...argv], refuse: `${name} is merged into ${lead}; --verify runs checks and writes their results. Use: mission ledger ${use} --verify` };
  if (OLD.includes(cmd) && hasLedger(name)) return { argv: [...argv], line: `${name} is merged into ${lead}${lead === e.key ? "" : ` (${e.key})`}: this is its old ${cmd}. The new one: mission ${cmd} ${use}` };
  if (OLD.includes(cmd) || FOLLOW.includes(cmd)) return { argv: to(e.key) };
  return { argv: [...argv], refuse: `${name} is merged into ${lead}. Use: mission ${argv.slice(0, i).join(" ")} ${use}` };
}

/** Is the path there? Yes when it is found (a file system that ignores case finds it by another case). Else each
 *  folder from the root down is listed: false only when one lists without the next name; a folder that cannot be listed
 *  (no right to it, or a file on the way) cannot rule it out, so it counts as there (codex rounds 4, 5). */
export function maybeThere(look: { exists(p: string): boolean; list(p: string): string[] | null }, path: string): boolean {
  if (look.exists(path)) return true;
  let at = path.startsWith("/") ? "" : ".";
  for (const part of path.split("/").filter((x) => x !== "" && x !== ".")) {
    // Keep .. literal so the filesystem follows symlinks before walking up. A prefix may resolve
    // under different casing even when a later inaccessible folder hides the complete path.
    const next = `${at}/${part}`;
    if (part === ".." || look.exists(next)) { at = next; continue; }
    const l = look.list(at === "" ? "/" : at);
    if (l === null) return true;
    if (!l.includes(part)) return false;
    at = next;
  }
  return true;
}

/** A mission is a ledger or a handoff file, as split finds it; one that cannot be ruled out counts. */
export function missionCheck(look: { exists(p: string): boolean; list(p: string): string[] | null }, dir: string, projects: Readonly<Record<string, string>>): (key: string) => boolean {
  return (k) => {
    const [p = "", s = ""] = k.split("/"), pd = projects[p] ?? "";
    return maybeThere(look, `${dir}/${p}/${s}.jsonl`) || (pd !== "" && maybeThere(look, `${pd}/docs/handoff/${s}.md`));
  };
}

/** A new-agent schedule's old name has only the slug. If two projects use it, require the
 *  target folder to be in this mission's checkout on the machine that owns the schedule. */
export function scheduleOf(look: Parameters<typeof missionCheck>[0], cfg: { ledgerDir: string; projects: Record<string, string> }, m: { p: string; s: string }) {
  const has = missionCheck(look, cfg.ledgerDir, cfg.projects);
  let shared: boolean | undefined;
  return (name: string | null, cwd: string | undefined, dir: string): boolean => {
    if (!name?.startsWith(`m: ${m.s} ·`)) return false;
    shared ??= Object.keys(cfg.projects).some(p => p !== m.p && has(`${p}/${m.s}`))
      || (look.list(cfg.ledgerDir)?.some(p => p !== m.p && look.exists(`${cfg.ledgerDir}/${p}/${m.s}.jsonl`)) ?? true);
    if (!shared) return true;
    if (!dir || !cwd?.startsWith("/") || cwd.split("/").includes("..")) return false;
    const at = "/" + cwd.split("/").filter(part => part && part !== ".").join("/");
    const inside = (root: string) => at === root || at.startsWith(root + "/");
    // A project can itself be a subfolder of another project.
    return inside(dir) && !Object.entries(cfg.projects).some(([p, root]) =>
      p !== m.p && (root === dir || root.startsWith(dir + "/")) && inside(root));
  };
}
