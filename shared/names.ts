// names.json (mission/mediator-2 leg rename, 12-23): a mission gets a new shown name, and old names lead to it. The key
// (<project>/<slug>: the ledger file, labels, birth tag, token, worktree, branch) never changes. names.json sits in the
// ledger folder and maps a name to its key: { "create/production-readiness": { "key": "create/throughput", "show": true },
// "create/gym": { "key": "create/tool-max" } }. show: the name people see for that key (one at most). A name with no
// show is merged: send, note and inbox follow it to its key; road and ledger read its own old ledger, with one line that
// says where it went; every other command refuses it and names the way. mission new refuses any name in the file.
// Both cores (src/mission/index.ts, server/core/cli.ts) run each command line through nameStep first.

export interface NameEntry { key: string; show?: boolean }
export type Names = Record<string, NameEntry>;

const KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** the commands a merged name follows to its key */
export const FOLLOW: readonly string[] = ["send", "note", "inbox"];
/** the commands that read a merged name's own old ledger, when it has one */
export const OLD: readonly string[] = ["road", "ledger"];

/** The names of names.json text; none for no file. A file that is not right stops the command: a guess could send a
 *  command to the wrong mission. */
export function parseNames(text: string | null): Names {
  if (text == null || text.trim() === "") return {};
  let o: unknown;
  try { o = JSON.parse(text); } catch { throw new Error("names.json is not JSON. Mend it by hand."); }
  if (o == null || typeof o !== "object" || Array.isArray(o)) throw new Error("names.json: give { \"<name>\": { \"key\": \"<project>/<slug>\", \"show\": true } }");
  const out: Names = {}, shown = new Map<string, string>();
  for (const [name, e] of Object.entries(o)) {
    const key = e != null && typeof e === "object" && "key" in e ? e.key : undefined, show = e != null && typeof e === "object" && "show" in e ? e.show : undefined;
    if (!KEY.test(name) || typeof key !== "string" || !KEY.test(key) || (show !== undefined && typeof show !== "boolean")) throw new Error(`names.json: ${name} needs { "key": "<project>/<slug>" } and maybe "show": true`);
    if (name === key) throw new Error(`names.json: ${name} names itself`);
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
export function nameStep(argv: readonly string[], names: Names, hasLedger: (key: string) => boolean): { argv: string[]; line?: string; refuse?: string } {
  const cmd = argv[0] ?? "", i = argv.findIndex((x, k) => k > 0 && KEY.test(x)), name = i === -1 ? "" : argv[i] ?? "", e = names[name];
  if (!e) return { argv: [...argv] };
  const to = (key: string) => argv.map((x, k) => (k === i ? key : x)), lead = shownOf(names, e.key);
  if (cmd === "new") return { argv: [...argv], refuse: `${name} is a name of ${e.key} (names.json). Pick another name.` };
  if (e.show === true) return { argv: to(e.key) };
  if (OLD.includes(cmd) && hasLedger(name)) return { argv: [...argv], line: `${name} is merged into ${lead}${lead === e.key ? "" : ` (${e.key})`}: this is its old ${cmd}. The new one: mission ${cmd} ${lead}` };
  if (OLD.includes(cmd) || FOLLOW.includes(cmd)) return { argv: to(e.key) };
  return { argv: [...argv], refuse: `${name} is merged into ${lead}. Use: mission ${argv.slice(0, i).join(" ")} ${lead}` };
}
