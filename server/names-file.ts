import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { missionCheck, nameStep, parseNames } from "../shared/names.ts";

/** names.json, read once for cmds/mission.ts (rename): the command and its port see the same names. */
export function namesFileAt(dir: string): { text: string | null } | { error: string } {
  try { return { text: readFileSync(`${dir}/names.json`, "utf8") }; }
  catch (x) { return x instanceof Error && "code" in x && x.code === "ENOENT" ? { text: null } : { error: "names.json cannot be read. Mend it by hand." }; }
}

/** The argv the command runs with, for the port. A names file that is bad or refuses gives argv as is: the command stops with it first. */
export function portArgvOf(argv: string[], file: { text: string | null } | { error: string }, dir: string, projects: Record<string, string>, o: { agent: boolean; keysOnly: boolean }): string[] {
  if (!("text" in file)) return argv;
  const hasLedger = (k: string): boolean => existsSync(`${dir}/${k}.jsonl`);
  const isMission = missionCheck(nodeLook, dir, projects);
  try { return nameStep(argv, parseNames(file.text), hasLedger, { ...o, isMission, ledgerId: ledgerIdAt(dir) }).argv; } catch { return argv; }
}

export const ledgerIdAt = (dir: string) => (key: string): string | undefined => {
  try { const s = statSync(`${dir}/${key}.jsonl`); return `${s.dev}:${s.ino}`; } catch { return undefined; }
};

/** the file system, for missionCheck: a folder that cannot be listed gives null */
export const nodeLook = { exists: existsSync, list: (p: string): string[] | null => { try { return readdirSync(p); } catch { return null; } } };
