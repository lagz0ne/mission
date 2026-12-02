// What each command needs to know: which mission a key names, who calls, which agent records Paseo keeps.
import { operation } from "@tinkered/core";

import { caller, cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { text } from "./text.ts";

export interface Mission { p: string; s: string; dir: string; hd: string }

/** The ledger file of a mission. */
export const lfile = operation({
  label: "ctx.lfile",
  depends: { cfg },
  run: ({ cfg }, { input }: { input: { p: string; s: string } }): string => `${cfg.ledgerDir}/${input.p}/${input.s}.jsonl`,
});

/** The folders of a folder, in the order a bash glob gives them (no hidden ones). */
export const globDirs = operation({
  label: "ctx.globDirs",
  depends: { host: host.required, text },
  run: ({ host, text: t }, { input }: { input: string }): string[] => {
    const h = host.get();
    return (h.list(input) ?? []).filter((d) => !d.startsWith(".") && h.isDir(`${input}/${d}`)).sort(t.collate);
  },
});
/** The <slug> of each <slug>.jsonl in a folder, in glob order. */
export const globLedgers = operation({
  label: "ctx.globLedgers",
  depends: { host: host.required, text },
  run: ({ host, text: t }, { input }: { input: string }): string[] =>
    (host.get().list(input) ?? []).filter((n) => n.endsWith(".jsonl") && !n.startsWith(".")).sort(t.collate).map((n) => n.slice(0, -6)),
});

/** <project>/<slug> -> the mission. A slug belongs to one project only. */
export const split = operation({
  label: "ctx.split",
  depends: { cfg, host: host.required, globDirs },
  run: ({ cfg, host, globDirs }, { input }: { input: string | undefined }): Mission => {
    const key = input ?? "";
    if (!key.includes("/")) throw new Die("use <project>/<slug>, such as create/film-to-markets");
    const i = key.indexOf("/"), p = key.slice(0, i), s = key.slice(i + 1), dir = cfg.projects[p] ?? "";
    if (!dir) throw new Die(`unknown project: ${p}`);
    const m: Mission = { p, s, dir, hd: s === "reporter" ? `${cfg.ledgerDir}/_reporter/${p}` : dir };
    const h = host.get();
    if (s === "reporter" || h.exists(`${cfg.ledgerDir}/${p}/${s}.jsonl`) || h.exists(`${dir}/docs/handoff/${s}.md`)) return m;
    let q = "";
    for (const d of globDirs.run({ input: cfg.ledgerDir })) if (h.exists(`${cfg.ledgerDir}/${d}/${s}.jsonl`)) q = d;
    for (const [name, d] of Object.entries(cfg.projects)) if (h.exists(`${d}/docs/handoff/${s}.md`)) q = name;
    if (q && q !== p) throw new Die(`${s} is a mission of ${q}, not ${p}. Use: ${q}/${s}`);
    return m;
  },
});

/** Who writes a line: paseo-<id7>, TASK_ACTOR or human. */
export const actor = operation({
  label: "ctx.actor",
  depends: { caller },
  run: ({ caller }): string => (caller.agentId ? `paseo-${caller.agentId.slice(0, 7)}` : caller.taskActor || "human"),
});

/** The agent files of the glob $HOME/.paseo/agents/<folder>/<name>, in glob order (the whole path, in the locale order;
 *  no hidden folder). input: the start of the file name ("" for all) and its end. */
export const agentFiles = operation({
  label: "ctx.agentFiles",
  depends: { cfg, host: host.required, text },
  run: ({ cfg, host, text: t }, { input }: { input: { start: string; end: string } }): string[] => {
    const h = host.get(), root = `${cfg.paseoHome}/agents`, out: string[] = [];
    for (const d of (h.list(root) ?? []).filter((x) => !x.startsWith("."))) {
      for (const n of h.list(`${root}/${d}`) ?? []) if (!n.startsWith(".") && n.startsWith(input.start) && n.endsWith(input.end)) out.push(`${root}/${d}/${n}`);
    }
    return out.sort(t.collate);
  },
});
/** The records Paseo keeps of agents on disk, as JSON objects. exact: the file is <id>.json; else its name starts with id.
 *  A record that is not JSON: skipped when exact, else none at all (jq -s fails). */
export const agentRecords = operation({
  label: "ctx.agentRecords",
  depends: { host: host.required, agentFiles, text },
  run: ({ host, agentFiles, text: t }, { input }: { input: { id: string; exact: boolean } }): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = [];
    const files = input.exact ? agentFiles.run({ input: { start: input.id + ".json", end: ".json" } }).filter((f) => f.endsWith("/" + input.id + ".json"))
      : agentFiles.run({ input: { start: input.id, end: ".json" } });
    for (const f of files) {
      try { out.push(t.obj(JSON.parse(host.get().read(f) ?? ""))); } catch { if (!input.exact) return []; }
    }
    return out;
  },
});

/** The mission of the calling agent: its own labels, or those of its parent lead. "" for none. */
export const callerMission = operation({
  label: "ctx.callerMission",
  depends: { caller, agentRecords, text },
  run: ({ caller, agentRecords, text: t }): string => {
    const missionOf = (r: unknown): string => { const l = t.get(r, "labels"); return r ? `${t.str(t.get(l, "project"))}/${t.str(t.get(l, "mission"))}` : ""; };
    const all = agentRecords.run({ input: { id: caller.agentId, exact: true } }), r = all[0] ?? null;
    // two records for one id: the bash CLI gets two lines and lets no write through. The same here.
    if (all.length > 1) return all.map(missionOf).join("\n");
    let m = missionOf(r);
    if (m === "/" || m === "") {
      const pid = t.str(t.get(t.get(r, "labels"), "paseo.parent-agent-id"));
      if (pid) m = missionOf(agentRecords.run({ input: { id: pid, exact: true } })[0] ?? null);
    }
    return m;
  },
});

/** An agent writes only to the ledger of its own mission. */
export const scope = operation({
  label: "ctx.scope",
  depends: { caller, callerMission },
  run: ({ caller, callerMission }, { input: m }: { input: { p: string; s: string } }): void => {
    if (!caller.agentId) return;
    const mine = callerMission.run();
    if (mine !== `${m.p}/${m.s}`) throw new Die(`this ledger is ${m.p}/${m.s}. Your mission is ${mine || "none"}. Do not take its work. Ask its lead: mission send ${m.p}/${m.s} "..."`);
  },
});
