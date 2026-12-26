import { crewBook, farReviewer, noVerdict, onlyVerdict, placeSays } from "../../shared/crew.ts";
import { mark, noDone } from "../../shared/review.ts";
import { bornHand, pageIds, remoteSlots } from "../../shared/doer-slots.ts";
// Who calls (mission/mediator-2 roles-build.1; docs/research/mediator-2/roles.md): the caller's role in a mission, by
// birth, not by a label it can set on itself. mission start tags its lead (Paseo metadata mission.key, lead-cmds.ts
// mtag); the page's Doer: line names a doer, or mission doer start tags one (metadata mission.role doer), or the lead
// made it with Paseo's create_agent (labels role=doer of the mission, paseo.parent-agent-id the tagged lead). No agent id:
// the human only at a real terminal, else read only. A lead on another host goes by its token. The levels: 0 anyone
// (read), 1 doer (work), 2 lead (steer), 3 human (gate). The reviewer reads, and gives its verdict (cmd verdict). The same as
// server/core/who.ts.
import { type Operation, operation } from "@tinkered/core";

import { actor, doerGate, lfile, liveAgentFiles, missionLeads } from "./ctx.ts";
import { caller, cfg, host } from "./deps.ts";
import { pageText } from "./doer-cap.ts";
import { Die } from "./fail.ts";
import { legs, readLedger } from "./ledger.ts";
import type { Line } from "./types.ts";
import { text } from "./text.ts";

export interface Who { level: 0 | 1 | 2 | 3; role: "human" | "lead" | "doer" | "reviewer" | "other"; why: string }
/** doers: the agent ids the page's Doer: line names, each a prefix that only one agent here has (whoCalls). farDoer:
 *  a far doer's call on its lead's token (x-mission-doer): it only narrows the token, to a doer. reviewer: that agent has the
 *  reviewer's place, or its host's command says it is the reviewer, so to a reviewer. */
export interface WhoFacts { key: string; id: string; tty: boolean; record: unknown; doers: string[]; remote?: string; farDoer?: boolean; reviewer?: boolean; parent?: unknown; sole?: boolean; parentSole?: boolean }

/** The ids the page's Doer: line names (7 or more chars each): its first, and those after "second:" to "fifth:". */
export const pageDoers = operation({
  label: "who.pageDoers",
  run: (_d, { input: page }: Operation.Ctx<string>): string[] => {
    return pageIds(page).filter(Boolean);
  },
});

/** A lead by birth: mission start tagged it for this mission (metadata mission.key), and it holds the lead label. sole:
 *  it is the mission's only open lead here (missionLeads) and steered a leg of it (soleLead): a lead with no tag then
 *  counts too, as mission status shows it for LEAD (a lead started before the tag; the go-live blocker, 12-22). */
export const leadOf = operation({
  label: "who.leadOf",
  depends: { text },
  run: ({ text: t }, { input: r }: Operation.Ctx<{ record: unknown; key: string; sole?: boolean }>): boolean => {
    const born = t.get(t.get(r.record, "metadata"), "mission"), labels = t.get(r.record, "labels"), key = t.get(born, "key");
    if (r.record === null || t.get(labels, "role") !== "lead" || bornHand(born)) return false;
    return key === r.key || (r.sole === true && key == null && `${t.str(t.get(labels, "project"))}/${t.str(t.get(labels, "mission"))}` === r.key);
  },
});

/** Did this agent steer a leg of the mission (a leg line, state next, ask or cut, by paseo-<its id7>)? Each needs level
 *  2 today: an agent below the lead cannot write one now. Its 7 chars name it only when no other agent here (archived or
 *  closed too) has them; a ledger that does not read is no proof. The same as server/core/who.ts ledLegs. */
export const ledLegs = operation({
  label: "who.ledLegs",
  depends: { liveAgentFiles, readLedger, lfile },
  run: (d, { input: x }: Operation.Ctx<{ id: string; m: { p: string; s: string } }>): boolean => {
    const id7 = x.id.slice(0, 7);
    const same = new Set(d.liveAgentFiles.run({ input: { start: id7, end: ".json" } }).map((f) => f.split("/").pop() ?? ""));
    if (same.size !== 1) return false;
    let lines: Line[];
    try { lines = d.readLedger.run({ input: d.lfile.run({ input: x.m }) }); } catch { return false; }
    return lines.some((l) => l.by === `paseo-${id7}` && l.kind === "leg" && (l.state === "next" || l.state === "ask" || l.state === "cut"));
  },
});

/** Is the record the only open lead of the mission here, and did it steer a leg of it (ledLegs: who.ts counts its
 *  untagged lead so). Labels are the agent's own to set: a leg it moved to next, ask or cut is what a lead wrote while
 *  it led (codex 12-22). A tagged record needs no count (leadOf reads its tag): the scan of every record runs for an
 *  untagged lead only. */
export const soleLead = operation({
  label: "who.soleLead",
  depends: { text, missionLeads, ledLegs },
  run: ({ text: t, missionLeads: ml, ledLegs: led }, { input: x }: Operation.Ctx<{ record: unknown; m: { p: string; s: string } }>): boolean => {
    const labels = t.get(x.record, "labels");
    if (x.record === null || t.get(t.get(t.get(x.record, "metadata"), "mission"), "key") != null) return false;
    if (t.get(labels, "role") !== "lead" || t.get(labels, "project") !== x.m.p || t.get(labels, "mission") !== x.m.s) return false;
    const ids = ml.run({ input: x.m }), id = t.str(t.get(x.record, "id"));
    return ids.length === 1 && ids[0] === id && led.run({ input: { id, m: x.m } });
  },
});

/** How a doer was born: "tag" (mission doer start tagged it, or the page names it), "made" (its lead made it: Paseo's
 *  labels role=doer of this mission; parent, the record its paseo.parent-agent-id names, is the tagged lead), or "". */
export const doerBorn = operation({
  label: "who.doerBorn",
  depends: { text, leadOf },
  run: ({ text: t, leadOf: lo }, { input: f }: Operation.Ctx<WhoFacts>): "tag" | "made" | "" => {
    const labels = t.get(f.record, "labels"), born = t.get(t.get(f.record, "metadata"), "mission");
    if (f.record === null) return "";
    if ((t.get(born, "key") === f.key && t.get(born, "role") === "doer") || f.doers.includes(f.id)) return "tag";
    const mine = t.get(labels, "role") === "doer" && `${t.str(t.get(labels, "project"))}/${t.str(t.get(labels, "mission"))}` === f.key;
    return mine && lo.run({ input: { record: f.parent ?? null, key: f.key, sole: f.parentSole === true } }) ? "made" : "";
  },
});

/** The role of a caller in the mission key, from what is known of it. */
export const roleOf = operation({
  label: "who.roleOf",
  depends: { text, leadOf, doerBorn },
  run: ({ text: t, leadOf: lo, doerBorn: db }, { input: f }: Operation.Ctx<WhoFacts>): Who => {
    const ask = `Ask its lead: mission send ${f.key} "..."`;
    if (f.remote === f.key && f.farDoer === true && f.reviewer === true) return { level: 0, role: "reviewer", why: `the reviewer of ${f.key}, by its lead's token` };
    if (f.remote === f.key && f.farDoer === true) return { level: 1, role: "doer", why: `a doer of ${f.key}, by its lead's token` };
    if (f.remote !== undefined) return f.remote === f.key ? { level: 2, role: "lead", why: `the lead of ${f.key}, by its token` } : { level: 0, role: "other", why: `a lead of ${f.remote}, not of ${f.key}: read only. ${ask}` };
    if (f.id === "") return f.tty ? { level: 3, role: "human", why: "the human at a terminal" } : { level: 0, role: "other", why: "no agent id and no terminal: read only. Run it at a terminal, or as an agent of the mission" };
    const labels = t.get(f.record, "labels");
    if (lo.run({ input: { record: f.record, key: f.key, sole: f.sole === true } })) return { level: 2, role: "lead", why: `the lead of ${f.key}` };
    const tag = t.get(t.get(f.record, "metadata"), "mission");
    if (t.get(tag, "key") === f.key && t.get(tag, "role") === "reviewer") return { level: 0, role: "reviewer", why: `the reviewer of ${f.key}` };
    const born = db.run({ input: f });
    if (born !== "") return { level: 1, role: "doer", why: born === "tag" ? `a doer of ${f.key}` : `a doer of ${f.key}, made by its lead` };
    const says = t.get(labels, "role") === "lead" && `${t.str(t.get(labels, "project"))}/${t.str(t.get(labels, "mission"))}` === f.key;
    return { level: 0, role: "other", why: says ? `agent ${f.id.slice(0, 7)} says it is a lead of ${f.key}, but mission start did not make it: read only. ${ask}` : `agent ${f.id.slice(0, 7)} is not the lead or a doer of ${f.key}: read only. ${ask}` };
  },
});

/** An agent's record in the homes of the daemons that run (this one, and the one beside it: liveAgentFiles; as
 *  server/core reads it); not JSON, not an object with keys, or archived (mission doer stop archives a doer: its Doer:
 *  line no longer gives it writes), is none. */
export const recordOf = operation({
  label: "who.recordOf",
  depends: { host: host.required, liveAgentFiles, text },
  run: (d, { input: id }: Operation.Ctx<string>): unknown => {
    const f = id === "" ? undefined : d.liveAgentFiles.run({ input: { start: id + ".json", end: ".json" } }).find((x) => x.endsWith("/" + id + ".json"));
    let found: unknown = null;
    try { found = JSON.parse((f === undefined ? null : d.host.get().read(f)) ?? "null"); } catch { found = null; }
    const r = d.text.obj(found);
    return Object.keys(r).length > 0 && (r.archivedAt === undefined || r.archivedAt === null) ? found : null;
  },
});

/** Who an agent is in mission m: whoCalls for that id (the doctor asks it for each live doer, as no terminal). */
export const whoIs = operation({
  label: "who.is",
  depends: { cfg, host: host.required, liveAgentFiles, pageText, pageDoers, roleOf, recordOf, soleLead, text },
  run: (d, { input: x }: Operation.Ctx<{ m: { p: string; s: string; hd?: string }; id: string; tty: boolean; remote?: string; farDoer?: boolean; farReviewer?: boolean }>): Who => {
    const m = x.m, key = `${m.p}/${m.s}`;
    const record = d.recordOf.run({ input: x.id });
    // a doer its lead made: the record of the parent Paseo names
    const labels = d.text.get(record, "labels"), pid = d.text.get(labels, "role") === "doer" ? d.text.get(labels, "paseo.parent-agent-id") : undefined;
    const parent = typeof pid === "string" ? d.recordOf.run({ input: pid }) : null;
    const hd = m.hd ?? (m.s === "reporter" ? `${d.cfg.ledgerDir}/_reporter/${m.p}` : d.cfg.projects[m.p] ?? "");
    // a short id on the page names a doer only when one agent here (the daemons that run) has it
    const one = (pre: string): string[] => {
      const ids = [...new Set(d.liveAgentFiles.run({ input: { start: pre, end: ".json" } }).map((f) => (f.split("/").pop() ?? "").slice(0, -5)))];
      return ids.length === 1 ? ids : [];
    };
    const doers = record === null ? [] : d.pageDoers.run({ input: d.pageText.run({ input: { hd, s: m.s } }) }).flatMap(one);
    // a lead with no tag (started before it) counts when it is the mission's only open lead here; so does its doer's parent
    const sole = d.soleLead.run({ input: { record, m } }), parentSole = d.soleLead.run({ input: { record: parent, m } });
    const reviewer = x.farDoer === true && farReviewer(crewBook(d.host.get().launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }, "reviewer").look(), x.id, x.farReviewer === true);
    return d.roleOf.run({ input: { key, id: x.id, tty: x.tty, record, doers, sole, parentSole, ...(reviewer ? { reviewer } : {}), ...(x.remote !== undefined ? { remote: x.remote } : {}), ...(x.farDoer === true ? { farDoer: true } : {}), ...(parent !== null ? { parent } : {}) } });
  },
});

/** Who calls this command for mission m: its record here, and the page its Doer: line is on. */
export const whoCalls = operation({
  label: "who.calls",
  depends: { caller, whoIs },
  run: (d, { input: m }: Operation.Ctx<{ p: string; s: string; hd?: string }>): Who => {
    const c = d.caller;
    return d.whoIs.run({ input: { m, id: c.agentId, tty: c.tty !== false, ...(c.remote ? { remote: c.remote.mission } : {}), ...(c.farDoer === true ? { farDoer: true } : {}), ...(c.farReviewer === true ? { farReviewer: true } : {}) } });
  },
});

// Levels (roles-build.2): one map from a command to the lowest level that may run it, and one compare. The commands
// not here read, or keep the gates they had. A doer (level 1) has rules of its own on top: doerSays. The same as
// server/core/who.ts (which has no note command).

/** What a write is: the command, a leg's new state, its flags (--after, --waits, --under), the leg it is on, and
 *  the text it gave. */
export interface Act { cmd: string; state?: string; flags?: string[]; leg?: string; text?: string; streamLeg?: string }
export const NEED: Readonly<Record<string, 0 | 1 | 2 | 3>> = {
  log: 0, "log --check": 1, "log --leg": 1, note: 1, open: 1, close: 1, claim: 1, free: 1, "leg now": 1, "leg done": 2,
  "leg next": 2, "leg ask": 2, "leg cut": 2, "leg --after": 2, "leg --waits": 2, "leg --under": 2, "leg add": 2, "ledger --verify": 2, inbox: 2,
  "doer start": 2, "doer stop": 2, "doer set": 2, "doer answer": 2, "doer adopt": 2, "doer close": 2,
  pin: 2, unpin: 2,
  retire: 3, migrate: 3, "new --first-doer": 3, "doer retry": 3, "doer cancel": 3, "doer release": 3, "lead release": 3,
  "start --anyway": 3, "new --anyway": 3,
};
const WHAT: Readonly<Record<string, string>> = {
  log: "write a note", "log --check": "change a stream's check", "log --leg": "move a stream to a leg", note: "write a note", open: "open a stream", close: "close a stream", claim: "claim files", free: "free files", "leg now": "take a leg",
  "leg done": "mark a leg done", "leg next": "move a leg to next", "leg ask": "make an ask leg", "leg cut": "cut a leg", "leg --after": "move a leg",
  "leg --waits": "set what a leg waits on", "leg --under": "put a leg under another", "leg add": "add a leg", "ledger --verify": "write check results",
  verdict: "give the verdict", pin: "pin a line in the chat", unpin: "take a pin off the chat", inbox: "read the inbox", retire: "retire", migrate: "move the lead to another host",
  "new --first-doer": "ask for the first doer of", doer: "run a doer", "doer start": "start a doer", "doer stop": "stop a doer", "doer set": "set a doer's model, effort or mode", "doer answer": "answer a doer's prompt", "doer adopt": "adopt an agent as a doer", "doer close": "close an agent with no place",
  "doer retry": "retry the first doer of", "doer cancel": "cancel the first doer of", "doer release": "release the first doer of", "lead release": "release the lead launch of",
  "start --anyway": "use --anyway in a start of", "new --anyway": "use --anyway in a new of",
};

/** The key of the act that needs the most, and its level. */
export const needOf = operation({
  label: "who.needOf",
  run: (_d, { input: a }: Operation.Ctx<Act>): { key: string; need: 0 | 1 | 2 | 3 } => {
    const keys = [a.cmd, ...(a.state ? [`${a.cmd} ${a.state}`] : []), ...(a.flags ?? []).map((f) => `${a.cmd} ${f}`)].filter((k) => NEED[k] !== undefined);
    return keys.reduce((best, k) => ((NEED[k] ?? 0) > best.need ? { key: k, need: NEED[k] ?? 0 } : best), { key: a.cmd, need: NEED[a.cmd] ?? 0 });
  },
});

/** "" when the caller's level is enough for the act, else the one line that refuses it, with the next step. */
export const levelSays = operation({
  label: "who.levelSays",
  depends: { needOf },
  run: (d, { input: { w, key, a } }: Operation.Ctx<{ w: Who; key: string; a: Act }>): string => {
    const n = d.needOf.run({ input: a });
    if (a.cmd === "verdict") return w.role === "reviewer" || w.role === "human" ? "" : noVerdict(key, w.why);
    if (w.role === "reviewer") return onlyVerdict(key);
    if (w.role === "doer" && a.cmd === "leg" && a.state === "done") return noDone(key, a.leg ?? "<leg>");
    if (w.level >= n.need) return "";
    if (n.need === 3) return `only the human may ${WHAT[n.key] ?? n.key} ${key}. Ask the human.`;
    if (w.role === "doer") return `a doer cannot ${WHAT[n.key] ?? n.key} of ${key}. Put it in your report to the lead.`;
    return `only ${n.need >= 2 ? "its lead" : "its lead or a doer"} may ${WHAT[n.key] ?? n.key} of ${key}; ${w.why}`;
  },
});

/** Who took a leg, and when: the line that made it now, while it is now (its writer is the owner); else "" and "". */
export const ownerOf = operation({
  label: "who.ownerOf",
  depends: { text },
  run: ({ text: t }, { input: { lines, id } }: Operation.Ctx<{ lines: readonly Line[]; id: string }>): { by: string; at: string } => {
    const L = lines.filter((l) => l.kind === "leg" && l.leg === id);
    let i = L.length - 1;
    if (i < 0 || L[i]?.state !== "now") return { by: "", at: "" };
    while (i > 0 && L[i - 1]?.state === "now") i--;
    return { by: t.S(L[i]?.by ?? ""), at: t.S(L[i]?.t ?? "") };
  },
});

/** open, close, claim, free, and a log that changes a stream's check or leg: only on a leg the doer took; a stream on
 *  a leg already, only when that leg is the doer's too, whatever --leg says. "" when it may. */
export const doerOwns = operation({
  label: "who.doerOwns",
  depends: { ownerOf },
  run: (d, { input: { key, a, lines, me, what } }: Operation.Ctx<{ key: string; a: Act; lines: readonly Line[]; me: string; what: string }>): string => {
    const id = a.leg ?? "", on = a.streamLeg ?? "";
    const owner = (leg: string): string => d.ownerOf.run({ input: { lines, id: leg } }).by;
    if (id === "") return `a doer may ${what} only on a leg it took: add --leg <leg>. Take a next leg first: mission leg ${key} <leg> now`;
    const bad = [on, id].find((leg) => leg !== "" && owner(leg) !== me);
    return bad === undefined ? "" : `${bad} is not yours (its owner: ${owner(bad) || "none"}): ${what} only on a leg you took with now.`;
  },
});

/** A doer's now: a next leg that is on the road, whose waits are done, taken as it is. "" when it may. */
export const doerTakes = operation({
  label: "who.doerTakes",
  depends: { legs, text },
  run: (d, { input: { key, a, lines } }: Operation.Ctx<{ key: string; a: Act; lines: readonly Line[] }>): string => {
    const id = a.leg ?? "", L = d.legs.run({ input: lines }), g = L.find((l) => l.leg === id);
    if (!g) return `${id} is not on the road of ${key}: a doer takes only a leg that is there. Put it in your report to the lead.`;
    if (g.state !== "next") return `${id} is ${g.state}: a doer takes only a next leg. See the next legs: mission road ${key} --all`;
    const w = L.find((l) => g.waits.includes(l.leg) && l.state !== "done" && l.state !== "cut");
    if (w) return `${id} waits on ${w.leg} (${w.state}): not ready. Take another next leg, or tell the lead.`;
    return a.text && a.text !== d.text.S(g.text) ? "a doer takes a leg as it is: give no text. Put a change in your report to the lead." : "";
  },
});

/** A doer's own rules: now takes a next leg that is ready; the lead alone sets done; open,
 *  close, claim and free only on a leg it took. "" when it may. */
export const doerSays = operation({
  label: "who.doerSays",
  depends: { doerTakes, doerOwns },
  run: (d, { input: { key, a, lines, me } }: Operation.Ctx<{ key: string; a: Act; lines: readonly Line[]; me: string }>): string => {
    if (a.cmd === "leg" && a.state === "now" && mark(a.text)) return "";
    if (a.cmd === "leg" && a.state === "now") return d.doerTakes.run({ input: { key, a, lines } });
    const kind = a.cmd === "log" && (a.flags ?? []).length > 0 ? `log ${(a.flags ?? [])[0] ?? ""}` : a.cmd;
    return ["open", "close", "claim", "free", "log --check", "log --leg"].includes(kind) ? d.doerOwns.run({ input: { key, a, lines, me, what: WHAT[kind] ?? kind } }) : "";
  },
});

/** The level gate of a write to mission m: refuses with one line, else gives who calls. */
export const gate = operation({
  label: "who.gate",
  depends: { caller, cfg, host: host.required, doerGate, whoCalls, levelSays, needOf, doerSays, readLedger, lfile, actor },
  run: (d, { input: { m, a } }: Operation.Ctx<{ m: { p: string; s: string; hd?: string }; a: Act }>): Who => {
    const key = `${m.p}/${m.s}`, w = d.whoCalls.run({ input: m }), says = d.levelSays.run({ input: { w, key, a } });
    if (says !== "") throw new Die(says);
    // the doer controls (start, stop, set, answer; roles-build.3) and the reviewer's verdict: an agent runs them through the daemon's id (the mission
    // tool) or a far token, never from its shell, where any id can be set. A lead's own shell moves its own legs (next,
    // ask, cut) again (ask-shell-legs, 12-22): leads with no mission tool in their session work without a restart.
    const n = d.needOf.run({ input: a }), c = d.caller;
    if (((n.need >= 2 && a.cmd === "doer") || a.cmd === "verdict") && c.agentId !== "" && !c.remote && c.tool !== true) throw new Die(`an agent's shell cannot ${WHAT[n.key] ?? n.key} of ${key}: use the mission tool mission_${a.cmd}.`);
    if (w.role !== "doer") return w;
    if (!c.remote) {
      const cap = d.doerGate.run({ input: { m, key, me: c.agentId } });
      if (cap) throw new Die(cap);
    } else {
      // its record is on its host: the places Mission gave are what home knows of it, or a token of its own (server/remote-doer.ts)
      const h = d.host.get(), own = remoteSlots(h.read(d.cfg.ledgerDir + "/.doer-tokens.json", true), key).some((x) => x.id === c.agentId);
      const no = own ? "" : placeSays(crewBook(h.launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }).look(), c.agentId, key);
      if (no) throw new Die(no);
    }
    const own = d.doerSays.run({ input: { key, a, lines: d.readLedger.run({ input: d.lfile.run({ input: { p: m.p, s: m.s } }) }), me: d.actor.run() } });
    if (own !== "") throw new Die(own);
    return w;
  },
});
