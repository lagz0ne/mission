// A mission's lead on another host, for both cores (src/mission/lead-cmds.ts, server/core/lead-cmds.ts): a lead there
// may be live while no list of agents here shows it, so what is on disk here says whether one may start at home. And the
// ledger's host note, which says where the lead is: a doer starts there.

export interface FarLead { agentId: string; name: string }
/** Why no lead of the mission may start here, one line each: "" for none. far: the lead of its token, or of one a migrate
 *  holds; parked: the ones a start or a retire could not archive, or whose launch lost its answer. me: the caller. */
export function farLines(key: string, far: FarLead | null, parked: readonly FarLead[], me: string): string[] {
  if (far !== null && far.agentId !== me) return [
    `${key} has a lead on host ${far.name}: ${far.agentId.slice(0, 7)}. Its lead may be live there, also when that host is offline.`,
    `Talk to it: mission send ${key} "...". Or retire it: mission retire ${key}. Do not start a second lead.`,
  ];
  const x = parked[0];
  // one that a retire could not archive (its host did not answer) may still run there
  return x === undefined ? [] : [
    `${key} has a lead on host ${x.name} that a retire could not archive: ${x.agentId.slice(0, 7)}.`,
    `Run mission retire ${key} when host ${x.name} answers: it archives it there. Do not start a second lead.`,
  ];
}

/** Is this a workspace on another host (its "mission.host", as a start there writes it)? No lookup here takes it: its path
 *  can be a path of this machine too, and its worktree holds the work of the lead there. */
export const farSpace = (w: { metadata?: Record<string, unknown> | null }): boolean => { const host = w.metadata?.["mission.host"]; return typeof host === "string" && host !== ""; };
/** The mission of a workspace on another host (its "mission.onHost"); "" when it names none, or is of this machine. */
export const farKey = (w: { metadata?: Record<string, unknown> | null }): string => { const key = w.metadata?.["mission.onHost"]; return farSpace(w) && typeof key === "string" ? key : ""; };

/** The ledger line that says the lead is on this machine. */
export const HERE = "host: here";
/** The host the ledger says the lead is on, by its last host note; "" for this machine, and for none. */
export function notedHost(lines: readonly { stream?: unknown; kind?: unknown; text?: unknown }[]): string {
  const last = lines.findLast((l) => l.stream === "-" && l.kind === "step" && /^host: \S/.test(String(l.text)));
  const name = /^host: (\S+)/.exec(String(last?.text))?.[1] ?? "";
  return name === "here" ? "" : name;
}
/** Why no doer starts here, when the last host note names another host and no lead there is known. */
export const strayNote = (key: string, name: string): string =>
  `host ${name} does not list a workspace of ${key}: the ledger names that host, but no lead there is known. Is the lead here, or is it to start here: mission start ${key} --host here, then start the doer again. There: mission start ${key} --host ${name}`;
/** What start says when it finds the lead here while the ledger names another host: the note is put right. */
export const cameHome = (key: string, name: string): string => `The ledger of ${key} said host ${name}: it says now that its lead is here.`;
