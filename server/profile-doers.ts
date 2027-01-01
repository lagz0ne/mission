// Which agent Mission started on a profile of the login layer. The open hook (server/plugin.ts) lets in that id only: labels
// and a birth tag can be copied to another agent, an id cannot. One file for each agent, written whole.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ProfileDoer {
  key: string;
  /** "layer-<profile>"; "" once a person moved the agent off it: it does not go back */
  profile: string;
  /** the config row of its mission named the profile at the start; else --model did */
  byRow: boolean;
}
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const at = (ledgerDir: string, agentId: string): string => join(ledgerDir, ".profile-doers", agentId);

/** null: Mission started no such agent on a profile. A file that does not read throws: an open is then refused. */
export function profileDoerAt(ledgerDir: string, agentId: string): ProfileDoer | null {
  if (!ID.test(agentId)) return null;
  let text: string;
  try { text = readFileSync(at(ledgerDir, agentId), "utf8"); }
  catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
    throw e;
  }
  return JSON.parse(text) as ProfileDoer;
}

/** null: forget it (no agent came of the start). */
export function writeProfileDoer(ledgerDir: string, agentId: string, doer: ProfileDoer | null): void {
  if (!ID.test(agentId)) return;
  const file = at(ledgerDir, agentId);
  if (doer === null) return rmSync(file, { force: true });
  mkdirSync(join(ledgerDir, ".profile-doers"), { recursive: true, mode: 0o700 });
  // one that was moved off stays so, also when its unfinished start is run again
  if (doer.profile !== "" && profileDoerAt(ledgerDir, agentId)?.profile === "") return;
  const by = `${file}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(by, JSON.stringify(doer) + "\n", { mode: 0o600 });
  renameSync(by, file);
}
