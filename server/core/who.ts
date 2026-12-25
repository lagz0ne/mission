import { mark, noDone } from "../../shared/review.ts";
import { crewBook, farReviewer, onlyVerdict } from "../../shared/crew.ts";
import { bornHand, pageIds } from "../../shared/doer-slots.ts";
// Who calls (mission/mediator-2 roles-build.1; docs/research/mediator-2/roles.md): the caller's role in a mission, by
// birth, not by a label it can set on itself. mission start tags its lead (Paseo metadata mission.key, server/core
// lead-cmds.ts mtag); the page's Doer: line names a doer, or mission doer start tags one (metadata mission.role doer), or
// the lead made it with Paseo's create_agent (labels role=doer of the mission, paseo.parent-agent-id the tagged lead).
// No agent id: the human only at a real terminal, else read only. A lead on another host goes by its token. The levels:
// 0 anyone (read), 1 doer (work), 2 lead (steer), 3 human (gate). The reviewer reads here; its verdict is a command of the app.
// The same as src/mission/who.ts.
import { basename, join } from "node:path";

import { type Ctx, actor, agentFiles, agentRecord, die, lfile, localCap, missionLeads } from "./ctx.ts";
import { launchStore } from "./launch-store.ts";
import { type Line, legs, readLedger } from "./ledger.ts";
import { pageText } from "./pair.ts";

export interface Who { level: 0 | 1 | 2 | 3; role: "human" | "lead" | "doer" | "reviewer" | "other"; why: string }
/** doers: the agent ids the page's Doer: line names, each a prefix that only one agent here has (whoCalls). farDoer:
 *  a far doer's call on its lead's token (x-mission-doer): it only narrows the token, to a doer. reviewer: that agent has the
 *  reviewer's place, or its host's command says it is the reviewer, so to a reviewer. */
export interface WhoFacts { key: string; id: string; tty: boolean; record: Record<string, any> | null; doers: string[]; remote?: string; farDoer?: boolean; reviewer?: boolean; parent?: Record<string, any> | null; sole?: boolean; parentSole?: boolean }

/** The ids the page's Doer: line names (7 or more chars each): its first, and those after "second:" to "fifth:". */
export function pageDoers(page: string): string[] {
  return pageIds(page).filter(Boolean);
}

/** A lead by birth: mission start tagged it for this mission (metadata mission.key), and it holds the lead label. sole:
 *  it is the mission's only open lead here (missionLeads) and steered a leg of it (soleLead): a lead with no tag then
 *  counts too, as mission status shows it for LEAD (a lead started before the tag; the go-live blocker, 12-22). */
export function leadOf(r: Record<string, any> | null | undefined, key: string, sole = false): boolean {
  const born = r?.metadata?.mission ?? {};
  if (r == null || r.labels?.role !== "lead" || bornHand(born)) return false;
  return born.key === key || (sole && born.key == null && `${r.labels?.project ?? ""}/${r.labels?.mission ?? ""}` === key);
}
/** Is the record the only open lead of the mission here, and did it steer a leg of it (who.ts counts its untagged lead
 *  so). Labels are the agent's own to set: a leg it moved to next, ask or cut is what a lead wrote while it led; an
 *  agent that labels itself now cannot write one (each needs level 2; codex 12-22). */
export function soleLead(c: { cfg: Ctx["cfg"] }, r: Record<string, any> | null, m: { p: string; s: string }): boolean {
  // a tagged record needs no count (leadOf reads its tag): the scan of every record runs for an untagged lead only
  if (r === null || r.metadata?.mission?.key != null || r.labels?.role !== "lead" || r.labels?.project !== m.p || r.labels?.mission !== m.s) return false;
  const all = missionLeads(c.cfg, m);
  return all.length === 1 && all[0] === r.id && ledLegs(c, String(r.id), m);
}
/** The lead's steps today (NEED 2): a leg moved to next, ask or cut. An agent below the lead cannot write one now. */
const STEER: readonly string[] = ["next", "ask", "cut"];
/** Did this agent steer a leg of the mission (a leg line, state next, ask or cut, by paseo-<its id7>)? Its 7 chars name
 *  it only when no other agent here (archived or closed too) has them; a ledger that does not read is no proof. */
function ledLegs(c: { cfg: Ctx["cfg"] }, id: string, m: { p: string; s: string }): boolean {
  const id7 = id.slice(0, 7), same = new Set(agentFiles(c.cfg, (n) => n.startsWith(id7) && n.endsWith(".json")).map((f) => basename(f, ".json")));
  if (same.size !== 1) return false;
  let lines: Line[];
  try { lines = readLedger(lfile(c, m)); } catch { return false; }
  return lines.some((l) => l.by === `paseo-${id7}` && l.kind === "leg" && typeof l.state === "string" && STEER.includes(l.state));
}
/** A doer by birth: mission doer start tagged it, the page names it, or its lead made it (Paseo's labels: role=doer of
 *  this mission; parent, the record its paseo.parent-agent-id names, is the tagged lead of the mission). */
export function doerBorn(f: WhoFacts): boolean {
  const labels = f.record?.labels ?? {}, born = f.record?.metadata?.mission ?? {};
  if (f.record === null) return false;
  if ((born.key === f.key && born.role === "doer") || f.doers.includes(f.id)) return true;
  return labels.role === "doer" && `${labels.project ?? ""}/${labels.mission ?? ""}` === f.key && leadOf(f.parent, f.key, f.parentSole === true);
}

/** The role of a caller in the mission key, from what is known of it. */
export function roleOf(f: WhoFacts): Who {
  const ask = `Ask its lead: mission send ${f.key} "..."`;
  if (f.remote === f.key && f.farDoer === true && f.reviewer === true) return { level: 0, role: "reviewer", why: `the reviewer of ${f.key}, by its lead's token` };
  if (f.remote === f.key && f.farDoer === true) return { level: 1, role: "doer", why: `a doer of ${f.key}, by its lead's token` };
  if (f.remote !== undefined) return f.remote === f.key ? { level: 2, role: "lead", why: `the lead of ${f.key}, by its token` } : { level: 0, role: "other", why: `a lead of ${f.remote}, not of ${f.key}: read only. ${ask}` };
  if (f.id === "") return f.tty ? { level: 3, role: "human", why: "the human at a terminal" } : { level: 0, role: "other", why: "no agent id and no terminal: read only. Run it at a terminal, or as an agent of the mission" };
  const labels = f.record?.labels ?? {}, born = f.record?.metadata?.mission ?? {};
  if (leadOf(f.record, f.key, f.sole === true)) return { level: 2, role: "lead", why: `the lead of ${f.key}` };
  if (born.key === f.key && born.role === "reviewer") return { level: 0, role: "reviewer", why: `the reviewer of ${f.key}` };
  if (doerBorn(f)) return { level: 1, role: "doer", why: (born.key === f.key && born.role === "doer") || f.doers.includes(f.id) ? `a doer of ${f.key}` : `a doer of ${f.key}, made by its lead` };
  const says = labels.role === "lead" && `${labels.project}/${labels.mission}` === f.key;
  return { level: 0, role: "other", why: says ? `agent ${f.id.slice(0, 7)} says it is a lead of ${f.key}, but mission start did not make it: read only. ${ask}` : `agent ${f.id.slice(0, 7)} is not the lead or a doer of ${f.key}: read only. ${ask}` };
}

/** Who calls this command for mission m: its record here, and the page its Doer: line is on. */
export function whoCalls(c: Ctx, m: { p: string; s: string; hd?: string }): Who {
  // the server core runs for an agent (the plugin gives its id) or for code in this process (the view, the tests): no
  // shell reaches it with no id, so tty is false only when the caller says so
  return whoIs(c, m, { id: c.agentId, tty: c.tty !== false, ...(c.linkedMission !== undefined ? { remote: c.linkedMission } : {}), ...(c.farDoer === true ? { farDoer: true } : {}), ...(c.farReviewer === true ? { farReviewer: true } : {}) });
}
/** Who an agent is in mission m: whoCalls for that id (the doctor asks it for each live doer, as no terminal). */
export function whoIs(c: Ctx, m: { p: string; s: string; hd?: string }, a: { id: string; tty: boolean; remote?: string; farDoer?: boolean; farReviewer?: boolean }): Who {
  const key = `${m.p}/${m.s}`, record = recordOf(c, a.id);
  // a doer its lead made: the record of the parent Paseo names
  const pid: unknown = record?.labels?.role === "doer" ? record.labels["paseo.parent-agent-id"] : undefined;
  const parent = typeof pid === "string" ? recordOf(c, pid) : null;
  const hd = m.hd ?? (m.s === "reporter" ? join(c.cfg.ledgerDir, "_reporter", m.p) : c.cfg.projects[m.p] ?? "");
  // a short id on the page names a doer only when one agent here has it
  const one = (x: string): string[] => { const ids = [...new Set(agentFiles(c.cfg, (n) => n.startsWith(x) && n.endsWith(".json")).map((f) => basename(f, ".json")))]; return ids.length === 1 ? ids : []; };
  const doers = record === null ? [] : pageDoers(pageText({ hd, s: m.s })).flatMap(one);
  // a lead with no tag (started before it) counts when it is the mission's only open lead here; so does its doer's parent
  const sole = soleLead(c, record, m), parentSole = soleLead(c, parent, m);
  const reviewer = a.farDoer === true && farReviewer(crewBook(launchStore, c.cfg.ledgerDir, m, die, "reviewer").look(), a.id, a.farReviewer === true);
  return roleOf({ key, id: a.id, tty: a.tty, record, doers, sole, parentSole, ...(reviewer ? { reviewer } : {}), ...(a.remote !== undefined ? { remote: a.remote } : {}), ...(a.farDoer === true ? { farDoer: true } : {}), ...(parent !== null ? { parent } : {}) });
}
/** An agent's record here; a record is a JSON object with keys: null, a number or {} is none, and so is an archived one
 *  (mission doer stop archives a doer: its Doer: line no longer gives it writes). As src/mission/who.ts reads it. */
export function recordOf(c: Ctx, id: string): Record<string, any> | null {
  const found: unknown = id === "" ? null : agentRecord(c.cfg, id);
  const r: Record<string, any> | null = found !== null && typeof found === "object" && !Array.isArray(found) && Object.keys(found).length > 0 ? found : null;
  return r !== null && r.archivedAt == null ? r : null;
}

// Levels (roles-build.2): one map from a command to the lowest level that may run it, and one compare. The commands
// not here read, or keep the gates they had. A doer (level 1) has rules of its own on top: doerSays.

/** What a write is: the command, a leg's new state, its flags (--after, --waits, --under), the leg it is on, and
 *  whether it gave a text of its own. */
export interface Act { cmd: string; state?: string; flags?: string[]; leg?: string; text?: string; streamLeg?: string }
export const NEED: Record<string, 0 | 1 | 2 | 3> = {
  log: 0, "log --check": 1, "log --leg": 1, open: 1, close: 1, claim: 1, free: 1, "leg now": 1, "leg done": 2,
  "leg next": 2, "leg ask": 2, "leg cut": 2, "leg --after": 2, "leg --waits": 2, "leg --under": 2, "leg add": 2, "ledger --verify": 2, inbox: 2,
  "doer start": 2, "doer stop": 2, "doer set": 2, "doer answer": 2, "doer adopt": 2, "doer close": 2,
  retire: 3, "new --first-doer": 3, "doer retry": 3, "doer cancel": 3, "doer release": 3, "lead release": 3,
};
const WHAT: Record<string, string> = {
  log: "write a note", "log --check": "change a stream's check", "log --leg": "move a stream to a leg", open: "open a stream", close: "close a stream", claim: "claim files", free: "free files", "leg now": "take a leg", "leg done": "mark a leg done",
  "leg next": "move a leg to next", "leg ask": "make an ask leg", "leg cut": "cut a leg", "leg --after": "move a leg", "leg --waits": "set what a leg waits on",
  "leg --under": "put a leg under another", "leg add": "add a leg", "ledger --verify": "write check results", inbox: "read the inbox", retire: "retire",
  "new --first-doer": "ask for the first doer of", doer: "run a doer", "doer start": "start a doer", "doer stop": "stop a doer", "doer set": "set a doer's model, effort or mode", "doer answer": "answer a doer's prompt", "doer adopt": "adopt an agent as a doer", "doer close": "close an agent with no place",
  "doer retry": "retry the first doer of", "doer cancel": "cancel the first doer of", "doer release": "release the first doer of", "lead release": "release the lead launch of",
};
/** The key of the act that needs the most, and its level. */
export function needOf(a: Act): { key: string; need: 0 | 1 | 2 | 3 } {
  const keys = [a.cmd, ...(a.state ? [`${a.cmd} ${a.state}`] : []), ...(a.flags ?? []).map((f) => `${a.cmd} ${f}`)].filter((k) => NEED[k] !== undefined);
  return keys.reduce((best, k) => ((NEED[k] ?? 0) > best.need ? { key: k, need: NEED[k] ?? 0 } : best), { key: a.cmd, need: NEED[a.cmd] ?? 0 });
}
/** "" when the caller's level is enough, else the one line that refuses it, with the next step. */
export function levelSays(w: Who, key: string, a: Act): string {
  const n = needOf(a);
  if (w.role === "reviewer") return onlyVerdict(key);
  if (w.role === "doer" && a.cmd === "leg" && a.state === "done") return noDone(key, a.leg ?? "<leg>");
  if (w.level >= n.need) return "";
  if (n.need === 3) return `only the human may ${WHAT[n.key] ?? n.key} ${key}. Ask the human.`;
  if (w.role === "doer") return `a doer cannot ${WHAT[n.key] ?? n.key} of ${key}. Put it in your report to the lead.`;
  return `only ${n.need >= 2 ? "its lead" : "its lead or a doer"} may ${WHAT[n.key] ?? n.key} of ${key}; ${w.why}`;
}

/** The line that made a leg now, while it is now: its writer is the owner, its time when the doer took it. */
function tookLine(lines: readonly Line[], id: string): Line | null {
  const L = lines.filter((l) => l.kind === "leg" && l.leg === id);
  let i = L.length - 1;
  if (i < 0 || L[i].state !== "now") return null;
  while (i > 0 && L[i - 1].state === "now") i--;
  return L[i];
}
/** The owner of a leg: the writer of the line that made it now, while it is now; else "". */
export const ownerOf = (lines: readonly Line[], id: string): string => String(tookLine(lines, id)?.by ?? "");

/** A doer's own rules: now takes a next leg that is ready, as it is; the lead alone sets done;
 *  open, close, claim and free only on a leg it took. "" when it may. */
export function doerSays(key: string, a: Act, lines: readonly Line[], me: string): string {
  const id = a.leg ?? "", L = legs(lines), g = L.find((l) => l.leg === id), owner = ownerOf(lines, id);
  if (a.cmd === "leg" && a.state === "now") {
    if (mark(a.text)) return "";
    if (!g) return `${id} is not on the road of ${key}: a doer takes only a leg that is there. Put it in your report to the lead.`;
    if (g.state !== "next") return `${id} is ${g.state}: a doer takes only a next leg. See the next legs: mission road ${key} --all`;
    // waits: one leg, or legs with commas (as src/mission writes them)
    const ws = (g.waits ?? "").split(",").map((x) => x.trim()).filter((x) => x !== ""), w = L.find((l) => ws.includes(l.leg) && l.state !== "done" && l.state !== "cut");
    if (w) return `${id} waits on ${w.leg} (${w.state}): not ready. Take another next leg, or tell the lead.`;
    return a.text && a.text !== g.text ? `a doer takes a leg as it is: give no text. Put a change in your report to the lead.` : "";
  }
  const kind = a.cmd === "log" && (a.flags ?? []).length > 0 ? `log ${(a.flags ?? [])[0]}` : a.cmd;
  if (!["open", "close", "claim", "free", "log --check", "log --leg"].includes(kind)) return "";
  if (id === "") return `a doer may ${WHAT[kind]} only on a leg it took: add --leg <leg>. Take a next leg first: mission leg ${key} <leg> now`;
  // a stream on a leg already: that leg must be the doer's too, whatever --leg says
  const on = a.streamLeg ?? "";
  if (on !== "" && on !== id && ownerOf(lines, on) !== me) return `${on} is not yours (its owner: ${ownerOf(lines, on) || "none"}): ${WHAT[kind]} only on a leg you took with now.`;
  return owner === me ? "" : `${id} is not yours (its owner: ${owner || "none"}): ${WHAT[kind]} only on a leg you took with now.`;
}

/** The level gate of a write to mission m: refuses with one line, else gives who calls. */
export function gate(c: Ctx, m: { p: string; s: string; hd?: string }, a: Act): Who {
  const key = `${m.p}/${m.s}`, w = whoCalls(c, m), says = levelSays(w, key, a);
  if (says !== "") die(says);
  if (w.role !== "doer") return w;
  if (!c.linkedMission) localCap(c, m, key);
  const own = doerSays(key, a, readLedger(lfile(c, m)), actor(c));
  if (own !== "") die(own);
  return w;
}
