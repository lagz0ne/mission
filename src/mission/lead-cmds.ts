// The commands that start, talk to and end leads: start, new, send, retire, adopt, reporter.
// Each does what the bash CLI does, in the same order, and prints the same text.
import { type Operation, operation } from "@tinkered/core";

import { lsRows, wsFind } from "./agents.ts";
import { activeClaims } from "./claims.ts";
import { actor, agentIndex, agentRecords, lfile, type Mission, split } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { hasData, lstate, readLedger } from "./ledger.ts";
import { append, missionPage } from "./ledger-cmds.ts";
import { rules, takeover } from "./rules.ts";
import { TABLES, text } from "./text.ts";
import { REPORTER_README } from "./texts.ts";
import type { PortAgent } from "./types.ts";

/** The leads of a mission, as "paseo ls" lists them. */
export const leadsOf = operation({
  label: "lead.leadsOf",
  depends: { paseo: paseo.required, lsRows },
  run: async (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): Promise<PortAgent[]> => {
    const P = await d.paseo.get().open();
    return d.lsRows.run({ input: { A: await P.agents("ls"), want: { project: m.p, mission: m.s, role: "lead" } } });
  },
});

/** The leads of a mission where the bash CLI goes on when Paseo gives none: the line of the paseo CLI, and no lead. */
export const leadsOrNone = operation({
  label: "lead.leadsOrNone",
  depends: { host: host.required, leadsOf },
  run: async (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): Promise<PortAgent[]> => {
    try { return await d.leadsOf.run({ input: m }); } catch (err) { if (!(err instanceof PaseoFail)) throw err; d.host.get().err(`Error: ${err.message}\n`); return []; }
  },
});

/** The one lead of a mission; none or two stop the tool. */
export const leadOf = operation({
  label: "lead.one",
  depends: { leadsOrNone },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const l = (await d.leadsOrNone.run({ input: m })).map((a) => a.id);
    if (l.length === 0) throw new Die(`no lead for ${m.p}/${m.s}`);
    if (l.length !== 1) throw new Die(`more than one lead for ${m.p}/${m.s}: ${l.join("\n")}`);
    return l[0] ?? "";
  },
});

/** A workspace from before metadata: named for this mission, or the lead's own when no other open agent shares it. */
export const wsOld = operation({
  label: "lead.wsOld",
  depends: { cfg, paseo: paseo.required, leadsOf },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const P = await d.paseo.get().open(), title = `m: ${m.p}/${m.s}`;
    const named = (await P.workspaces("ls")).find((w) => w.dir === m.dir
      && (w.name === title || (m.s !== "reporter" && w.name === `m: ${m.s}`) || (m.s === "reporter" && w.name === `m: ${m.p} reporter`)));
    if (named) return named.id;
    const own = (await d.leadsOf.run({ input: m })).find((a) => a.status !== "closed" && a.cwd.replace(/^~/, d.cfg.home) === m.dir)?.workspaceId ?? "";
    if (own === "") return "";
    const others = (await P.agents("ls")).filter((a) => a.workspaceId === own && a.status !== "closed" && (a.labels.project !== m.p || a.labels.mission !== m.s));
    return others.length === 0 ? own : "";
  },
});

type MetaChange =
  | { kind: "tagWorkspace"; m: Mission; w: string }
  | { kind: "makeWorkspace"; m: Mission }
  | { kind: "tagAgent"; id: string; metadata: Record<string, unknown> };

/** A change that the bash CLI makes through its helper mission-meta: a failure is one line of that helper.
 *  ok: it went through; id: the workspace it made. */
export const meta = operation({
  label: "lead.meta",
  depends: { host: host.required, paseo: paseo.required },
  run: async (d, { input: c }: Operation.Ctx<MetaChange>): Promise<{ ok: boolean; id: string }> => {
    try {
      const P = await d.paseo.get().open();
      if (c.kind === "tagAgent") { await P.setAgentMetadata(c.id, c.metadata); return { ok: true, id: "" }; }
      const title = `m: ${c.m.p}/${c.m.s}`, tag = { mission: { key: `${c.m.p}/${c.m.s}`, project: c.m.p, slug: c.m.s } };
      if (c.kind === "makeWorkspace") return { ok: true, id: await P.createWorkspace(c.m.dir, title, tag) };
      await P.setWorkspaceMetadata(c.w, tag); await P.setWorkspaceTitle(c.w, title);
      return { ok: true, id: c.w };
    } catch (err) { d.host.get().err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return { ok: false, id: "" }; }
  },
});

/** The workspace of the mission: the one with its metadata, an old one that gets the metadata now, or a new one. */
export const ws = operation({
  label: "lead.ws",
  depends: { paseo: paseo.required, wsFind, wsOld, meta },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<string> => {
    const P = await d.paseo.get().open(), title = `m: ${m.p}/${m.s}`;
    let id = d.wsFind.run({ input: { W: await P.workspaces("all"), m } });
    if (id === "") {
      id = await d.wsOld.run({ input: m });
      if (id !== "") await d.meta.run({ input: { kind: "tagWorkspace", m, w: id } });
    }
    if (id === "") id = (await d.meta.run({ input: { kind: "makeWorkspace", m } })).id;
    if (!id || id === "null") throw new Die(`could not make workspace ${title}`);
    return id;
  },
});

/** Only one start of a mission runs at a time. The lock is the one the bash CLI takes (flock on the same file). */
export const lock = operation({
  label: "lead.lock",
  depends: { cfg, host: host.required },
  run: async (d, { input: m }: Operation.Ctx<Mission>): Promise<() => Promise<void>> => {
    const h = d.host.get(), dir = `${d.cfg.ledgerDir}/${m.p}`;
    h.mkdir(dir);
    const free = await h.flock(`${dir}/.${m.s}.lock`, 0);
    if (free === "busy") throw new Die(`another start of ${m.p}/${m.s} runs now. Wait a minute, then: mission status ${m.p}/${m.s}`);
    return free;
  },
});

/** Says where the lead of this mission is, when another open lead holds it. */
export const taken = operation({
  label: "lead.taken",
  depends: { host: host.required, paseo: paseo.required, text, leadsOf },
  run: async (d, { input }: Operation.Ctx<{ m: Mission; me: string }>): Promise<boolean> => {
    const { m, me } = input, t = d.text, h = d.host.get(), P = await d.paseo.get().open();
    const j = (await d.leadsOf.run({ input: m })).filter((a) => a.status !== "closed" && a.id !== me);
    if (j.length === 0) return false;
    const names = new Map((await P.workspaces("ls")).map((w) => [w.id, w.name]));
    for (const a of j) {
      h.say(`${m.p}/${m.s} has a lead: ${a.id.slice(0, 7)} (${a.status}) in workspace "${t.S((a.workspaceId != null ? names.get(a.workspaceId) : undefined) ?? a.workspaceId)}".`);
      h.say(`Talk to it: mission send ${m.p}/${m.s} "...". Do not start a second lead.`);
    }
    return true;
  },
});

/** The key of the mission in the metadata of its lead. */
export const mtag = operation({
  label: "lead.mtag",
  depends: { host: host.required, meta },
  run: async (d, { input }: Operation.Ctx<{ m: Mission; id: string; gen: string; prev: string; w: string }>): Promise<void> => {
    const { m, id, gen, prev, w } = input;
    const { ok } = await d.meta.run({ input: { kind: "tagAgent", id, metadata: { mission: { key: `${m.p}/${m.s}`, project: m.p, slug: m.s, gen, prev: prev.slice(0, 7), workspace: w } } } });
    if (!ok) d.host.get().err(`mission: could not tag ${id} with ${m.p}/${m.s}\n`);
  },
});

/** The gen and prev of the next lead of a mission: one more than the highest gen any of its leads had, archived ones
 *  too (the agent records, as "paseo ls" hides them), and the id of the newest of them. 1 and "" for a first lead.
 *  The bash CLI wrote gen 1 at each start (road-loop lifecycle, the human's yes 12-08). */
export const nextGen = operation({
  label: "lead.nextGen",
  depends: { agentIndex, paseo: paseo.required, lsRows },
  run: async (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): Promise<{ gen: string; prev: string }> => {
    let g = 0, prev = "", at = -1;
    const num = (s: string | undefined): number => (/^\d+$/.test(s ?? "") ? Number(s) : 0);  // "1e3", "0x10", "2.5" are no gen
    for (const f of d.agentIndex.run()) {
      if (f.bad || f.project !== m.p || f.mission !== m.s || (f.role !== "lead" && f.role !== "retired")) continue;
      g = Math.max(g, num(f.gen));
      // by time, not by text ("…:00Z" and "…:00.000Z"); a record with no createdAt cannot be called the newest: no prev
      const ts = Date.parse(f.created);
      if (!Number.isNaN(ts) && ts >= at) { at = ts; prev = f.id7; }
    }
    const P = await d.paseo.get().open();
    for (const x of d.lsRows.run({ input: { A: await P.agents("ls"), want: { project: m.p, mission: m.s } } })) g = Math.max(g, num(x.labels.gen));
    return { gen: String(g + 1), prev };
  },
});

/** Starts a lead as the human and prints its id. */
export const spawnLead = operation({
  label: "lead.spawn",
  depends: { cfg, host: host.required, paseo: paseo.required, ws, mtag },
  run: async (d, { input }: Operation.Ctx<{ m: Mission; gen: string; prev: string; prompt: string }>): Promise<void> => {
    const { m, gen, prev, prompt } = input, h = d.host.get(), c = d.cfg;
    const w = await d.ws.run({ input: m });
    const P = await d.paseo.get().open();
    const labels: Record<string, string> = { project: m.p, mission: m.s, role: "lead", gen };
    if (prev !== "") labels.prev = prev.slice(0, 7);
    h.err(`Using workspace ${w}\n`);
    let id = "";
    try { id = await P.run({ workspace: w, provider: c.lead, mode: c.mode, thinking: m.s === "reporter" ? c.reporterThinking : c.thinking, title: `m: ${m.p}/${m.s}`, labels, prompt }); }
    catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`paseo run failed for ${m.p}/${m.s}`); }
    await d.mtag.run({ input: { m, id, gen, prev, w } });
    h.say(id);
  },
});

/** start <project/slug>: a new lead from the handoff file */
export const cmdStart = operation({
  label: "cmd.start",
  depends: { host: host.required, split, lock, taken, spawnLead, takeover, nextGen },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    const m = d.split.run({ input: a[0] });
    if (!d.host.get().exists(`${m.hd}/docs/handoff/${m.s}.md`)) throw new Die(`no ${m.hd}/docs/handoff/${m.s}.md`);
    const free = await d.lock.run({ input: m });
    try {
      if (await d.taken.run({ input: { m, me: "" } })) return 1;
      const { gen, prev } = await d.nextGen.run({ input: m });
      await d.spawnLead.run({ input: { m, gen, prev, prompt: d.takeover.run({ input: m }) } });
      return 0;
    } finally { await free(); }
  },
});

/** new <project/slug> "<goal>": a mission with no handoff file yet */
export const cmdNew = operation({
  label: "cmd.new",
  depends: { split, lock, taken, spawnLead, rules, nextGen },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    const m = d.split.run({ input: a[0] });
    const free = await d.lock.run({ input: m });
    try {
      if (await d.taken.run({ input: { m, me: "" } })) return 1;
      if (!a[1]) throw new Die("give the goal");
      const { gen, prev } = await d.nextGen.run({ input: m });
      await d.spawnLead.run({ input: { m, gen, prev, prompt: `${m.s}: ${a[1]}.
Write the mission page and get the human's yes. Then create docs/handoff/${m.s}.md from docs/handoff/README.md and keep it current.
${d.rules.run({ input: m })}` } });
      return 0;
    } finally { await free(); }
  },
});

/** send <project/slug> "<text>" [--ask] */
export const cmdSend = operation({
  label: "cmd.send",
  depends: { cfg, caller, host: host.required, paseo: paseo.required, text, split, leadOf, agentRecords, append, actor },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, h = d.host.get(), agentId = d.caller.agentId, m = d.split.run({ input: a[0] });
    let own = false; const rest: string[] = [];
    for (const x of a.slice(1)) { if (x === "--ask") own = true; else rest.push(x); }
    const txt = rest[0];
    if (!txt) throw new Die("give the text");
    const to = await d.leadOf.run({ input: m }), P = await d.paseo.get().open();
    let me = "";
    if (agentId) {
      const r = d.agentRecords.run({ input: { id: agentId, exact: true } })[0];
      if (r) { const l = t.get(r, "labels"); me = `${t.txt(t.get(l, "project"))}/${t.txt(t.get(l, "mission"))}`; }
    }
    let msg = txt;
    if (me.endsWith("/reporter")) {
      const mp = me.slice(0, -"/reporter".length);
      if (mp !== m.p && m.s !== "reporter") throw new Die(`you are the reporter of ${mp}. For ${m.p}, send to its reporter: mission send ${m.p}/reporter "..."`);
      msg = own ? `Question from the reporter of ${mp} (its own question, not the human's word; answer with: mission send ${me} "..."): ${txt}` : `From the reporter of ${mp} (the human's word): ${txt}`;
      d.append.run({ input: { file: `${d.cfg.ledgerDir}/${me}.jsonl`, line: { t: t.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "sent", to: `${m.p}/${m.s}`, text: txt, ...(own ? { ask: true } : {}) } } });
    }
    // an agent's message waits for the end of the running turn; the human's message joins it
    const r = await P.send(to, msg, { steer: !agentId, from: agentId });
    h.say(t.table(TABLES.SEND, { agentId: to, status: r.deliveryStatus ?? "sent",
      message: r.deliveryStatus !== "queued" ? "Message sent, not waiting for completion" : r.guidance ?? "Message queued for delivery after the current turn ends" }));
  },
});

/** The files the leads of a mission edited (Edit/Write only; Bash and REPL edits are not seen) and that are still
 *  uncommitted, in the order of git status. */
export const dirtyOf = operation({
  label: "lead.dirtyOf",
  depends: { cfg, host: host.required, text, lfile, hasData, readLedger, agentRecords },
  run: (d, { input }: Operation.Ctx<{ m: Mission; ids: string[] }>): string[] => {
    const { m, ids } = input, t = d.text, h = d.host.get(), f = d.lfile.run({ input: m });
    if (m.dir === "" || !h.exists(`${m.dir}/.git`) || !d.hasData.run({ input: f })) return [];
    const bys = [...new Set(d.readLedger.run({ input: f }).map((l) => (typeof l.by === "string" && l.by.startsWith("paseo-") ? l.by.slice(6) : "")).filter((x) => x !== ""))].sort();
    const ed: string[] = [], root = `${d.cfg.claudeHome}/projects`;
    for (const id of [...ids, ...bys]) {
      const recs = d.agentRecords.run({ input: { id, exact: false } });
      // bash: an author with no agent record makes cat fail, and set -e ends retire there, before it writes (a bug, kept)
      if (recs.length === 0) throw new Die("", 1, true);
      const st = t.get(t.get(recs[0], "persistence"), "sessionId");
      if (st == null || st === false || st === "") continue;
      for (const dn of [...(h.list(root) ?? [])].sort(t.collate)) {
        const w = `${root}/${dn}/${t.S(st)}.jsonl`;
        if (!h.exists(w)) continue;
        for (const hit of (h.read(w) ?? "").matchAll(/"(file_path|notebook_path)":"[^"]+"/g)) ed.push(hit[0].split('"')[3] ?? "");
      }
    }
    const want = new Set(ed.filter((x) => x.startsWith(m.dir + "/")).map((x) => x.slice(m.dir.length + 1)));
    if (want.size === 0) return [];
    return h.git(m.dir, ["status", "--porcelain"]).split("\n").filter((l) => l !== "").map((l) => l.slice(3).replace(/.* -> /, "")).filter((x) => want.has(x));
  },
});

/** retire <project/slug>: the mission is done or parked. Its claims end; its open streams stay open, marked parked, for its next lead. */
export const cmdRetire = operation({
  label: "cmd.retire",
  depends: { cfg, host: host.required, paseo: paseo.required, text, split, leadsOf, dirtyOf, lfile, hasData, readLedger, activeClaims, lstate, append, actor, wsFind, missionPage, agentIndex },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, h = d.host.get(), k = a[0] ?? "", p0 = k.split("/")[0] ?? "";
    // a ledger with no checkout (all/reporter)
    let m: Mission;
    if (k.includes("/") && !d.cfg.projects[p0] && h.exists(`${d.cfg.ledgerDir}/${p0}`)) m = { p: p0, s: k.slice(p0.length + 1), dir: "", hd: "" };
    else { if (a[0] === undefined) throw new Die("give <project>/<slug>"); m = d.split.run({ input: a[0] }); }
    const now = t.iso(clock.currentTimeMillis()), P = await d.paseo.get().open(), leads = await d.leadsOf.run({ input: m }), ids = leads.map((l) => l.id);
    for (const l of leads) if (l.status === "running") throw new Die(`lead ${l.id.slice(0, 7)} is running. Let it end its turn, or stop it: paseo stop ${l.id.slice(0, 7)}. Then retire.`);
    const f = d.lfile.run({ input: m }), by = d.actor.run();
    // a retire run again after an archive failed half way: paseo ls no longer lists the leads it archived, but their
    // edits are this generation's too. Add every lead record of the mission made after the last retired line (one
    // with no createdAt too: better a file listed once more than a file lost) (Fable 12-08).
    const lastRet = d.hasData.run({ input: f }) ? Date.parse(t.S(t.last(d.readLedger.run({ input: f }).filter((l) => l.kind === "step" && l.stream === "-" && t.S(l.text).startsWith("retired: ")))?.t ?? "")) : Number.NaN;
    const gone = d.agentIndex.run().filter((x) => !x.bad && x.project === m.p && x.mission === m.s && (x.role === "lead" || x.role === "retired") && x.id7 !== ""
      && !ids.some((i) => i.startsWith(x.id7)) && (Number.isNaN(lastRet) || Number.isNaN(Date.parse(x.created)) || Date.parse(x.created) > lastRet)).map((x) => x.id7);
    const dirty = d.dirtyOf.run({ input: { m, ids: [...ids, ...new Set(gone)] } });
    const held = d.hasData.run({ input: f }) ? (d.activeClaims.run({ input: d.readLedger.run({ input: f }) }) ?? []).join(" ") : "";
    for (const s of (await P.schedules()).filter((x) => (x.name ?? "").startsWith(`m: ${m.s} ·`))) h.say(t.table(TABLES.SCHEDULE, { ...await P.pauseSchedule(s.id) }));
    for (const id of ids) {
      let at = "";
      try { at = await P.archiveAgent(id); } catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`could not archive lead ${id.slice(0, 7)}`); }
      h.say(t.table(TABLES.ARCHIVE, { agentId: id, status: "archived", archivedAt: at }));
      try { await P.updateAgent(id, { labels: { role: "retired" } }); } catch (err) { if (!(err instanceof PaseoFail)) throw err; h.err(`Error: ${err.message}\n`); }
    }
    // the ledger only after every lead is archived (the bash CLI wrote it first, so a failed archive left a mission the
    // ledger called retired with a lead still on it; road-loop lifecycle, the human's yes 12-08). A retire run again
    // archives the rest and writes it then.
    if (held !== "") d.append.run({ input: { file: f, line: { t: now, by, kind: "free", files: held.split(/[ \t\n]+/).filter((x) => x !== "") } } });
    let n = 0;
    for (const x of d.lstate.run({ input: d.readLedger.run({ input: f }) }).filter((x) => x.open)) {
      const [st = "", last = ""] = t.tsvRead([x.stream, t.cps(t.S(x.last).replace(/[\t\n]/g, " ")).slice(0, 160).join("")], 2);
      if (st === "") continue;
      n++;
      d.append.run({ input: { file: f, line: { t: now, by, stream: st, kind: "step", text: `parked at retire. Last: ${last}` } } });
    }
    const files = dirty.length > 0 ? `${dirty.length} (${dirty.slice(0, 15).map((x) => x + " ").join("")})` : "none";
    d.append.run({ input: { file: f, line: { t: now, by, stream: "-", kind: "step", text: `retired: ${n} open streams parked; claims freed: ${held || "none"}; uncommitted files its leads edited: ${files}. Start again: mission start ${m.p}/${m.s}` } } });
    if (m.dir !== "") {
      const w = d.wsFind.run({ input: { W: await P.workspaces("all"), m } });
      if (w !== "") h.say(t.table(TABLES.WS_ARCHIVE, { workspaceId: w, status: "archived", archivedAt: await P.archiveWorkspace(w) }));
    }
    h.say(`retired ${m.p}/${m.s}: ${n} open streams parked, claims freed: ${held || "none"}`);
    if (dirty.length > 0) { h.say(`uncommitted files its leads edited (still in ${m.dir}; ship them, or a lead takes them):`); for (const x of dirty) h.say(`  ${x}`); }
    // the page keeps the state of the mission (the human's yes 12-08, what-to-note L-cut): 10 of 13 retired pages said open
    const pg = m.dir !== "" ? d.missionPage.run({ input: m }) : null;
    // the first "State:" in the head of the page, before its first ## (the pages say "... Agreed by the human: <date>.
    // State: open."; **State**: open and State: **done** too); one further down is prose
    const head = pg ? (pg.text.split(/^## /m)[0] ?? "") : "";
    const st = pg && pg.text !== "" ? (/(?:^|[^A-Za-z])[*_]{0,2}State[*_]{0,2}:[*_]{0,2}\s*[*_]{0,2}([A-Za-z]+)/i.exec(head)?.[1] ?? "").toLowerCase() : null;
    if (st === "open") h.say(`page ${pg?.path} still says State: open: write State: done <date> there when Done when is met, or leave it open for a start again`);
    else if (st === "") h.say(`page ${pg?.path} has no State line: write State: done <date> there when Done when is met`);
  },
});

/** adopt <project/slug>: this chat becomes the lead of the mission (the only way to take over by hand) */
export const cmdAdopt = operation({
  label: "cmd.adopt",
  depends: { caller, host: host.required, paseo: paseo.required, text, split, lock, taken, wsFind, meta, mtag, nextGen },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    const t = d.text, h = d.host.get();
    if (a[0] === undefined) throw new Die("give <project>/<slug>");
    const m = d.split.run({ input: a[0] }), me = d.caller.agentId, title = `m: ${m.p}/${m.s}`;
    if (!me) throw new Die("adopt runs inside the chat that becomes the lead (no PASEO_AGENT_ID here)");
    const free = await d.lock.run({ input: m });
    try {
      const P = await d.paseo.get().open();
      if (await d.taken.run({ input: { m, me } })) return 1;
      const { gen } = await d.nextGen.run({ input: m });
      await P.updateAgent(me, { name: title, labels: { project: m.p, mission: m.s, role: "lead", gen } });
      const row = (await P.agents("ls")).find((x) => x.id === me), w = row ? t.S(row.workspaceId) : "";
      let mine = d.wsFind.run({ input: { W: await P.workspaces("all"), m } });
      if (mine === "") {
        if ((await P.agents("ls")).filter((x) => x.workspaceId === w && x.status !== "closed" && x.id !== me).length === 0) {
          if (!(await d.meta.run({ input: { kind: "tagWorkspace", m, w } })).ok) return 2;
          mine = w;
        } else h.say(`This chat shares its workspace with other chats. It stays the lead here; the next lead of ${m.p}/${m.s} gets its own workspace "${title}".`);
      } else if (mine !== w) h.say(`${m.p}/${m.s} has its workspace ${mine}; this chat sits in ${w} (Paseo cannot move a chat). The next lead goes to ${mine}.`);
      await d.mtag.run({ input: { m, id: me, gen, prev: "", w: mine || w } });
      h.say(`${me.slice(0, 7)} is the lead of ${m.p}/${m.s} (gen ${gen}). Next: mission road ${m.p}/${m.s}`);
      return 0;
    } finally { await free(); }
  },
});

/** reporter <project>: start the reporter of a project, or show its lead */
export const cmdReporter = operation({
  label: "cmd.reporter",
  depends: { cfg, host: host.required, text, split, leadsOf, spawnLead, takeover, rules, nextGen },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get();
    if (!a[0]) throw new Die("give the project: mission reporter <project>");
    const m = d.split.run({ input: `${a[0]}/reporter` }), hand = `${m.hd}/docs/handoff`;
    h.mkdir(hand); h.mkdir(`${d.cfg.ledgerDir}/${m.p}`);
    if (!h.exists(`${hand}/README.md`)) h.write(`${hand}/README.md`, REPORTER_README + "\n");
    const have = await d.leadsOf.run({ input: m });
    if (have.length > 0) { h.say(`reporter: lead ${have.map((x) => x.id.slice(0, 7)).join("\n")}. Talk to it in Paseo, or: mission send ${m.p}/reporter "..."`); return; }
    const { gen, prev } = await d.nextGen.run({ input: m });
    if (h.exists(`${hand}/reporter.md`)) { await d.spawnLead.run({ input: { m, gen, prev, prompt: d.takeover.run({ input: m }) } }); return; }
    await d.spawnLead.run({ input: { m, gen, prev, prompt: `reporter of ${m.p}: start. You are its first reporter, with empty context.
1. Run: mission board ${m.p}. Then: mission news ${m.p} --mark --since ${d.text.iso(clock.currentTimeMillis() - 24 * 3600_000)}.
2. Write your road: one leg for each live mission of ${m.p}, in the order of the board. Ask the human for the right order in your first report.
3. Create ${m.hd}/docs/handoff/reporter.md from ${m.hd}/docs/handoff/README.md. Keep it current.
4. Report to the human as the rules say.
${d.rules.run({ input: m })}` } });
  },
});
