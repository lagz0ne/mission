import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nameStep, parseNames } from "../shared/names.ts";

/** names.json, read once for cmds/mission.ts (rename): the command and its port see the same names. */
export function namesFileAt(dir: string): { text: string | null } | { error: string } {
  try { return { text: readFileSync(join(dir, "names.json"), "utf8") }; }
  catch (x) { return x instanceof Error && "code" in x && x.code === "ENOENT" ? { text: null } : { error: "names.json cannot be read. Mend it by hand." }; }
}

/** The argv the command runs with, for the port. A names file that is bad or refuses gives argv as is: the command stops with it first. */
export function portArgvOf(argv: string[], file: { text: string | null } | { error: string }, dir: string, projects: Record<string, string>, o: { agent: boolean; keysOnly: boolean }): string[] {
  if (!("text" in file)) return argv;
  // a mission is a ledger or a handoff file, as split finds it
  const hasLedger = (k: string): boolean => existsSync(join(dir, `${k}.jsonl`));
  const isMission = (k: string): boolean => { const [p = "", s = ""] = k.split("/"), pd = projects[p] ?? ""; return hasLedger(k) || (pd !== "" && existsSync(join(pd, "docs", "handoff", `${s}.md`))); };
  try { return nameStep(argv, parseNames(file.text), hasLedger, { ...o, isMission }).argv; } catch { return argv; }
}
