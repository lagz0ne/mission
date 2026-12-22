// Who calls (mission/mediator-2 roles-build.1; docs/research/mediator-2/roles.md): the caller's role in a mission, by
// birth, not by a label it can set on itself. mission start tags its lead (Paseo metadata mission.key, lead-cmds.ts
// mtag); the page's Doer: line names a doer, or mission doer start tags one (metadata mission.role doer). No agent id:
// the human only at a real terminal, else read only. A lead on another host goes by its token. The levels: 0 anyone
// (read), 1 doer (work), 2 lead (steer), 3 human (gate). The same as server/core/who.ts.
import { type Operation, operation } from "@tinkered/core";

import { agentFiles } from "./ctx.ts";
import { caller, cfg, host } from "./deps.ts";
import { pageText } from "./doer-cap.ts";
import { text } from "./text.ts";

export interface Who { level: 0 | 1 | 2 | 3; role: "human" | "lead" | "doer" | "other"; why: string }
/** doers: the agent ids the page's Doer: line names, each a prefix that only one agent here has (whoCalls). farDoer:
 *  a far doer's call on its lead's token (x-mission-doer): it only narrows the token, to a doer. */
export interface WhoFacts { key: string; id: string; tty: boolean; record: unknown; doers: string[]; remote?: string; farDoer?: boolean }

/** The ids the page's Doer: line names (7 or more chars each): its first, and the one after "second:". */
export const pageDoers = operation({
  label: "who.pageDoers",
  run: (_d, { input: page }: Operation.Ctx<string>): string[] => {
    const line = /^Doer:.*$/m.exec(page)?.[0] ?? "";
    const first = /^Doer:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})/.exec(line)?.[1], second = /second:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})/i.exec(line)?.[1];
    return [first, second].filter((x) => x !== undefined);
  },
});

/** The role of a caller in the mission key, from what is known of it. */
export const roleOf = operation({
  label: "who.roleOf",
  depends: { text },
  run: ({ text: t }, { input: f }: Operation.Ctx<WhoFacts>): Who => {
    const ask = `Ask its lead: mission send ${f.key} "..."`;
    if (f.remote === f.key && f.farDoer === true) return { level: 1, role: "doer", why: `a doer of ${f.key}, by its lead's token` };
    if (f.remote !== undefined) return f.remote === f.key ? { level: 2, role: "lead", why: `the lead of ${f.key}, by its token` } : { level: 0, role: "other", why: `a lead of ${f.remote}, not of ${f.key}: read only. ${ask}` };
    if (f.id === "") return f.tty ? { level: 3, role: "human", why: "the human at a terminal" } : { level: 0, role: "other", why: "no agent id and no terminal: read only. Run it at a terminal, or as an agent of the mission" };
    const labels = t.get(f.record, "labels"), born = t.get(t.get(f.record, "metadata"), "mission"), mine = t.get(born, "key") === f.key;
    if (f.record !== null && mine && t.get(born, "role") !== "doer" && t.get(labels, "role") === "lead") return { level: 2, role: "lead", why: `the lead of ${f.key}` };
    if (f.record !== null && ((mine && t.get(born, "role") === "doer") || f.doers.includes(f.id))) return { level: 1, role: "doer", why: `a doer of ${f.key}` };
    const says = t.get(labels, "role") === "lead" && `${t.str(t.get(labels, "project"))}/${t.str(t.get(labels, "mission"))}` === f.key;
    return { level: 0, role: "other", why: says ? `agent ${f.id.slice(0, 7)} says it is a lead of ${f.key}, but mission start did not make it: read only. ${ask}` : `agent ${f.id.slice(0, 7)} is not the lead or a doer of ${f.key}: read only. ${ask}` };
  },
});

/** Who calls this command for mission m: its record here, and the page its Doer: line is on. */
export const whoCalls = operation({
  label: "who.calls",
  depends: { caller, cfg, host: host.required, agentFiles, pageText, pageDoers, roleOf, text },
  run: (d, { input: m }: Operation.Ctx<{ p: string; s: string; hd?: string }>): Who => {
    const c = d.caller, key = `${m.p}/${m.s}`, home = `${d.cfg.paseoHome}/agents/`;
    // the record in this Paseo home only (as server/core reads it); not JSON, or not an object with keys, is none
    const f = c.agentId === "" ? undefined : d.agentFiles.run({ input: { start: c.agentId + ".json", end: ".json" } }).find((x) => x.startsWith(home) && x.endsWith("/" + c.agentId + ".json"));
    let found: unknown = null;
    try { found = JSON.parse((f === undefined ? null : d.host.get().read(f)) ?? "null"); } catch { found = null; }
    const record = Object.keys(d.text.obj(found)).length > 0 ? found : null;
    const hd = m.hd ?? (m.s === "reporter" ? `${d.cfg.ledgerDir}/_reporter/${m.p}` : d.cfg.projects[m.p] ?? "");
    // a short id on the page names a doer only when one agent here (this Paseo home) has it
    const one = (x: string): string[] => {
      const ids = [...new Set(d.agentFiles.run({ input: { start: x, end: ".json" } }).filter((f) => f.startsWith(`${d.cfg.paseoHome}/agents/`)).map((f) => (f.split("/").pop() ?? "").slice(0, -5)))];
      return ids.length === 1 ? ids : [];
    };
    const doers = record === null ? [] : d.pageDoers.run({ input: d.pageText.run({ input: { hd, s: m.s } }) }).flatMap(one);
    return d.roleOf.run({ input: { key, id: c.agentId, tty: c.tty === true, record, doers, ...(c.remote ? { remote: c.remote.mission } : {}), ...(c.farDoer === true ? { farDoer: true } : {}) } });
  },
});
