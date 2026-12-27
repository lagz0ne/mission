// A mission's lead on another host, for both cores (src/mission/lead-cmds.ts, server/core/lead-cmds.ts): a lead there
// may be live while no list of agents here shows it, so what is on disk here says whether one may start at home. And the
// ledger's host note, which says where the lead is: a doer starts there.

/** archived: a parked one that a retire archived, but whose doers it could not archive, or not see: when */
export interface FarLead { agentId: string; name: string; archived?: string }
/** Why no lead of the mission may start here, one line each: "" for none. far: the lead of its token, or of one a migrate
 *  holds; parked: the ones a start or a retire could not archive, or whose launch lost its answer. me: the caller. */
export function farLines(key: string, far: FarLead | null, parked: readonly FarLead[], me: string): string[] {
  if (far !== null && far.agentId !== me) return [
    `${key} has a lead on host ${far.name}: ${far.agentId.slice(0, 7)}. Its lead may be live there, also when that host is offline.`,
    `Talk to it: mission send ${key} "...". Or retire it: mission retire ${key}. Do not start a second lead.`,
  ];
  // one that may still run there comes before one that is archived
  const x = parked.find((y) => !y.archived) ?? parked[0];
  if (x?.archived) return [
    `${key} has a lead on host ${x.name} that is archived (${x.agentId.slice(0, 7)}), but a doer or a reviewer of it may still run there.`,
    `Run mission retire ${key} first: it archives them there. When it says that it cannot, archive them on host ${x.name} by hand, then retire again.`,
  ];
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

/** Whose work a workspace on another host holds: its lead's tag, or the "doerTree" of a doer or a reviewer that has a worktree there. */
export const spaceKey = (w: { metadata?: Record<string, unknown> | null }): string => {
  const t = w.metadata?.["doerTree"], key: unknown = t !== null && typeof t === "object" ? Reflect.get(t, "key") : "";
  return farKey(w) || (typeof key === "string" ? key : "");
};

type Space = { id: string; createdAt: string; metadata?: Record<string, unknown> | null };
/** The doctor's rows for the workspaces on other hosts. Two of one mission on one host: a start there takes the first it
 *  finds. Each may hold work there, so the row names the one to keep and archives none. And one that an old doctor --fix
 *  gave this machine's tag. leads: the live leads of a mission; wsName: a workspace as the rows name it. */
export function farRows(o: { spaces: readonly Space[]; leads: ReadonlyMap<string, readonly { workspaceId: string | null }[]>; wsName: (id: string) => string }): { level: string; key: string; what: string; use: string }[] {
  const rows: { level: string; key: string; what: string; use: string }[] = [], by = new Map<string, Space[]>();
  for (const w of o.spaces) if (farSpace(w)) { const at = `${farKey(w)}\0${String(w.metadata?.["mission.host"])}`; by.set(at, [...(by.get(at) ?? []), w]); }
  for (const [at, all] of by) {
    const [key = "", serverId = ""] = at.split("\0"), on = `on host ${serverId.slice(0, 12)}`;
    if (key !== "" && all.length > 1) {
      const led = all.find((w) => (o.leads.get(key) ?? []).some((a) => a.workspaceId === w.id)), keep = led ?? all.toSorted((x, y) => x.createdAt.localeCompare(y.createdAt))[0];
      rows.push({ level: "conflict", key, what: `${all.length} workspaces ${on}: ${all.map((w) => o.wsName(w.id)).join(", ")}`,
        use: `use ${o.wsName(keep?.id ?? "")} (${led ? "its lead sits there" : "the oldest"}); the others may hold work on that host: look there before you remove one` });
    }
    for (const w of all) if (w.metadata?.mission) rows.push({ level: "warn", key: key || "?", what: `${o.wsName(w.id)} ${on} also has the mission tag of this machine (an old mission doctor --fix)`,
      use: "leave it: its worktree there holds the lead's work; do not archive it from here" });
  }
  return rows;
}

/** The ledger line that says the lead is on this machine. */
export const HERE = "host: here";
/** The host the ledger says the lead is on, by its last host note; "" for this machine, and for none. */
export function notedHost(lines: readonly { stream?: unknown; kind?: unknown; text?: unknown }[]): string {
  const last = lines.findLast((l) => l.stream === "-" && l.kind === "step" && /^host: \S/.test(String(l.text)));
  const name = /^host: (\S+)/.exec(String(last?.text))?.[1] ?? "";
  return name === "here" ? "" : name;
}
/** The worktrees that starts on other hosts gave this mission, as the ledger names them. A host can be another Paseo of this very machine,
 *  on the same clone: then git here lists such a folder too, and it is not this Paseo's to take. */
export const farTrees = (lines: readonly { stream?: unknown; kind?: unknown; text?: unknown }[]): { name: string; dir: string }[] => lines.flatMap((l) => {
  const hit = l.stream === "-" && l.kind === "step" ? /^host: (\S+) \(worktree (.+) there; gen \d+\)$/.exec(String(l.text)) : null;
  return hit ? [{ name: hit[1] ?? "", dir: hit[2] ?? "" }] : [];
});
/** Why no doer starts here, when the last host note names another host and no lead there is known. */
export const strayNote = (key: string, name: string): string =>
  `host ${name} does not list a workspace of ${key}: the ledger names that host, but no lead there is known. Is the lead here, or is it to start here: mission start ${key} --host here, then start the doer again. There: mission start ${key} --host ${name}`;
/** What start says when it finds the lead here while the ledger names another host: the note is put right. */
export const cameHome = (key: string, name: string): string => `The ledger of ${key} said host ${name}: it says now that its lead is here.`;
