// Who calls (mission/mediator-2 roles-build.1; docs/research/mediator-2/roles.md): the caller's role in a mission, by
// birth, not by a label it can set on itself. mission start tags its lead (Paseo metadata mission.key, server/core
// lead-cmds.ts mtag); the page's Doer: line names a doer, or mission doer start tags one (metadata mission.role doer).
// No agent id: the human only at a real terminal, else read only. A lead on another host goes by its token. The levels:
// 0 anyone (read), 1 doer (work), 2 lead (steer), 3 human (gate). The same as src/mission/who.ts.
import { basename, join } from "node:path";

import { type Ctx, agentFiles, agentRecord } from "./ctx.ts";
import { pageText } from "./pair.ts";

export interface Who { level: 0 | 1 | 2 | 3; role: "human" | "lead" | "doer" | "other"; why: string }
/** doers: the agent ids the page's Doer: line names, each a prefix that only one agent here has (whoCalls). farDoer:
 *  a far doer's call on its lead's token (x-mission-doer): it only narrows the token, to a doer. */
export interface WhoFacts { key: string; id: string; tty: boolean; record: Record<string, any> | null; doers: string[]; remote?: string; farDoer?: boolean }

/** The ids the page's Doer: line names (7 or more chars each): its first, and the one after "second:". */
export function pageDoers(page: string): string[] {
  const line = /^Doer:.*$/m.exec(page)?.[0] ?? "";
  const first = /^Doer:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})/.exec(line)?.[1], second = /second:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})/i.exec(line)?.[1];
  return [first, second].filter((x) => x !== undefined);
}

/** The role of a caller in the mission key, from what is known of it. */
export function roleOf(f: WhoFacts): Who {
  const ask = `Ask its lead: mission send ${f.key} "..."`;
  if (f.remote === f.key && f.farDoer === true) return { level: 1, role: "doer", why: `a doer of ${f.key}, by its lead's token` };
  if (f.remote !== undefined) return f.remote === f.key ? { level: 2, role: "lead", why: `the lead of ${f.key}, by its token` } : { level: 0, role: "other", why: `a lead of ${f.remote}, not of ${f.key}: read only. ${ask}` };
  if (f.id === "") return f.tty ? { level: 3, role: "human", why: "the human at a terminal" } : { level: 0, role: "other", why: "no agent id and no terminal: read only. Run it at a terminal, or as an agent of the mission" };
  const labels = f.record?.labels ?? {}, born = f.record?.metadata?.mission ?? {};
  if (f.record !== null && born.key === f.key && born.role !== "doer" && labels.role === "lead") return { level: 2, role: "lead", why: `the lead of ${f.key}` };
  if (f.record !== null && ((born.key === f.key && born.role === "doer") || f.doers.includes(f.id))) return { level: 1, role: "doer", why: `a doer of ${f.key}` };
  const says = labels.role === "lead" && `${labels.project}/${labels.mission}` === f.key;
  return { level: 0, role: "other", why: says ? `agent ${f.id.slice(0, 7)} says it is a lead of ${f.key}, but mission start did not make it: read only. ${ask}` : `agent ${f.id.slice(0, 7)} is not the lead or a doer of ${f.key}: read only. ${ask}` };
}

/** Who calls this command for mission m: its record here, and the page its Doer: line is on. */
export function whoCalls(c: Ctx & { tty?: boolean; farDoer?: boolean }, m: { p: string; s: string; hd?: string }): Who {
  const key = `${m.p}/${m.s}`, found: unknown = c.agentId === "" ? null : agentRecord(c.cfg, c.agentId);
  // a record is a JSON object with keys; null, a number or {} is none (as src/mission/who.ts reads it)
  const record = found !== null && typeof found === "object" && !Array.isArray(found) && Object.keys(found).length > 0 ? found : null;
  const hd = m.hd ?? (m.s === "reporter" ? join(c.cfg.ledgerDir, "_reporter", m.p) : c.cfg.projects[m.p] ?? "");
  // a short id on the page names a doer only when one agent here has it
  const one = (x: string): string[] => { const ids = [...new Set(agentFiles(c.cfg, (n) => n.startsWith(x) && n.endsWith(".json")).map((f) => basename(f, ".json")))]; return ids.length === 1 ? ids : []; };
  const doers = record === null ? [] : pageDoers(pageText({ hd, s: m.s })).flatMap(one);
  return roleOf({ key, id: c.agentId, tty: c.tty === true, record, doers, ...(c.linkedMission !== undefined ? { remote: c.linkedMission } : {}), ...(c.farDoer === true ? { farDoer: true } : {}) });
}
