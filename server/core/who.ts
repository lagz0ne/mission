// Who calls (mission/mediator-2 roles-build.1; docs/research/mediator-2/roles.md): the caller's role in a mission, by
// birth, not by a label it can set on itself. mission start tags its lead (Paseo metadata mission.key, server/core
// lead-cmds.ts mtag); the page's Doer: line names a doer, or mission doer start tags one (metadata mission.role doer).
// No agent id: the human only at a real terminal, else read only. A lead on another host goes by its token. The levels:
// 0 anyone (read), 1 doer (work), 2 lead (steer), 3 human (gate). The same as src/mission/who.ts.
import { basename, join } from "node:path";

import { type Ctx, actor, agentFiles, agentRecord, die, lfile } from "./ctx.ts";
import { type Line, legs, lstate, proven, readLedger } from "./ledger.ts";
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
export function whoCalls(c: Ctx, m: { p: string; s: string; hd?: string }): Who {
  const key = `${m.p}/${m.s}`, found: unknown = c.agentId === "" ? null : agentRecord(c.cfg, c.agentId);
  // a record is a JSON object with keys; null, a number or {} is none (as src/mission/who.ts reads it)
  const record = found !== null && typeof found === "object" && !Array.isArray(found) && Object.keys(found).length > 0 ? found : null;
  const hd = m.hd ?? (m.s === "reporter" ? join(c.cfg.ledgerDir, "_reporter", m.p) : c.cfg.projects[m.p] ?? "");
  // a short id on the page names a doer only when one agent here has it
  const one = (x: string): string[] => { const ids = [...new Set(agentFiles(c.cfg, (n) => n.startsWith(x) && n.endsWith(".json")).map((f) => basename(f, ".json")))]; return ids.length === 1 ? ids : []; };
  const doers = record === null ? [] : pageDoers(pageText({ hd, s: m.s })).flatMap(one);
  // the server core runs for an agent (the plugin gives its id) or for code in this process (the view, the tests): no
  // shell reaches it with no id, so tty is false only when the caller says so
  return roleOf({ key, id: c.agentId, tty: c.tty !== false, record, doers, ...(c.linkedMission !== undefined ? { remote: c.linkedMission } : {}), ...(c.farDoer === true ? { farDoer: true } : {}) });
}

// Levels (roles-build.2): one map from a command to the lowest level that may run it, and one compare. The commands
// not here read, or keep the gates they had. A doer (level 1) has rules of its own on top: doerSays.

/** What a write is: the command, a leg's new state, its flags (--after, --waits, --under), the leg it is on, and
 *  whether it gave a text of its own. */
export interface Act { cmd: string; state?: string; flags?: string[]; leg?: string; text?: string; streamLeg?: string }
export const NEED: Record<string, 0 | 1 | 2 | 3> = {
  log: 0, "log --check": 1, "log --leg": 1, open: 1, close: 1, claim: 1, free: 1, "leg now": 1, "leg done": 1,
  "leg next": 2, "leg ask": 2, "leg cut": 2, "leg --after": 2, "leg --waits": 2, "leg --under": 2, "leg add": 2, "ledger --verify": 2, inbox: 2,
  retire: 3,
};
const WHAT: Record<string, string> = {
  log: "write a note", "log --check": "change a stream's check", "log --leg": "move a stream to a leg", open: "open a stream", close: "close a stream", claim: "claim files", free: "free files", "leg now": "take a leg", "leg done": "mark a leg done",
  "leg next": "move a leg to next", "leg ask": "make an ask leg", "leg cut": "cut a leg", "leg --after": "move a leg", "leg --waits": "set what a leg waits on",
  "leg --under": "put a leg under another", "leg add": "add a leg", "ledger --verify": "write check results", inbox: "read the inbox", retire: "retire",
};
/** The key of the act that needs the most, and its level. */
export function needOf(a: Act): { key: string; need: 0 | 1 | 2 | 3 } {
  const keys = [a.cmd, ...(a.state ? [`${a.cmd} ${a.state}`] : []), ...(a.flags ?? []).map((f) => `${a.cmd} ${f}`)].filter((k) => NEED[k] !== undefined);
  return keys.reduce((best, k) => ((NEED[k] ?? 0) > best.need ? { key: k, need: NEED[k] ?? 0 } : best), { key: a.cmd, need: NEED[a.cmd] ?? 0 });
}
/** "" when the caller's level is enough, else the one line that refuses it, with the next step. */
export function levelSays(w: Who, key: string, a: Act): string {
  const n = needOf(a);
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

/** A doer's own rules: now takes a next leg that is ready, as it is; done only on its own leg with a passing check;
 *  open, close, claim and free only on a leg it took. "" when it may. */
export function doerSays(key: string, a: Act, lines: readonly Line[], me: string): string {
  const id = a.leg ?? "", L = legs(lines), g = L.find((l) => l.leg === id), owner = ownerOf(lines, id);
  const notMine = `${id} is not yours (its owner: ${owner || "none"}): ${WHAT[a.cmd === "leg" ? `leg ${a.state}` : a.cmd] ?? a.cmd} only on a leg you took with now.`;
  if (a.cmd === "leg" && a.state === "now") {
    if (!g) return `${id} is not on the road of ${key}: a doer takes only a leg that is there. Put it in your report to the lead.`;
    if (g.state !== "next") return `${id} is ${g.state}: a doer takes only a next leg. See the next legs: mission road ${key}`;
    // waits: one leg, or legs with commas (as src/mission writes them)
    const ws = (g.waits ?? "").split(",").map((x) => x.trim()).filter((x) => x !== ""), w = L.find((l) => ws.includes(l.leg) && l.state !== "done");
    if (w) return `${id} waits on ${w.leg} (${w.state}): not ready. Take another next leg, or tell the lead.`;
    return a.text && a.text !== g.text ? `a doer takes a leg as it is: give no text. Put a change in your report to the lead.` : "";
  }
  if (a.cmd === "leg" && a.state === "done") {
    if (owner !== me) return notMine;
    // a check that passed since the doer took the leg: not one of an earlier life of it
    const since = String(tookLine(lines, id)?.t ?? "");
    return proven(lstate(lines).filter((x) => x.res_at >= since), id) ? "" : `${id} has no passing check yet: close a stream on it with a check that passes (--check "<cmd>"), then mark it done.`;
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
  const own = doerSays(key, a, readLedger(lfile(c, m)), actor(c));
  if (own !== "") die(own);
  return w;
}
