#!/usr/bin/env bun
// Lead turn times per hour, on every host, read only. Speed leg of mission/mediator-2.
// Source 1 (all hosts): each lead's Paseo timeline (entries carry a time, a turn id and the item kind).
// Source 2 (this machine only): the lead's Claude session file, for exact tool and model-wait times.
// Also: Stop-hook holds (~/.cache/lead-budget/loop-hold.log) and mailbox deliveries (user messages that start "Mailbox").
// Usage: bun scripts/turn-times.ts [--since <iso>] [--home <paseo home>] > dist/mediator-2/speed.json
// It opens no agent, sends nothing and writes nothing: the JSON goes to stdout; a table of the smith and vibea turn
// medians and turns/hour per window (scripts/turn-windows.ts) goes to stderr.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { daemonClient } from "../server/daemon-port.ts";
import { loadConfig } from "../server/core/config.ts";
import { MARKS, perHour, speedTable, windowsOf } from "./turn-windows.ts";

const arg = (k: string, d: string): string => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SINCE = Date.parse(arg("--since", new Date().toISOString().slice(0, 10) + "T06:00:00Z"));
const HOME = arg("--home", join(homedir(), ".local/share/mission-daemon/home"));
const day = new Date(SINCE).toISOString().slice(0, 10);
// the windows the marks cut the day in (the old four, and 12:38-13:05, 13:05-14:00, after 14:00)
const WINDOWS = windowsOf(SINCE);

const q = (xs: number[], p: number): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))] / 100) / 10; // seconds, 0.1 s
};
const hourOf = (t: number): string => new Date(t).toISOString().slice(11, 13) + ":00";

type Entry = { seq: number; at: number; turn: string | null; kind: string; name?: string; text?: string };
type Turn = { id: string; start: number; end: number; tools: number; waits: number[]; toolMs: number[]; mail: number; waitAt: [number, number][]; toolAt: [number, number][]; callAt: number[] };

/** Every timeline entry of an agent since SINCE, oldest first (pages of 500 back from the tail). */
async function timeline(c: any, id: string): Promise<{ entries: Entry[]; pages: number; complete: boolean }> {
  const out: Entry[] = []; let cursor: any; let pages = 0; let complete = false;
  for (;;) {
    const r = await c.fetchAgentTimeline(id, cursor ? { direction: "before", cursor, limit: 500, projection: "projected" } : { direction: "tail", limit: 500, projection: "projected" });
    pages++;
    const es = (r.entries ?? []) as any[];
    for (const e of es) {
      const item = e.item ?? {};
      out.push({ seq: Number(e.seqStart ?? 0), at: Date.parse(e.timestamp ?? ""), turn: e.turnId ?? null, kind: String(item.type ?? ""), name: item.name, text: typeof item.text === "string" ? item.text.slice(0, 40) : undefined });
    }
    const oldest = Math.min(...es.map((e) => Date.parse(e.timestamp ?? "")).filter((x) => !Number.isNaN(x)));
    if (!r.hasOlder || es.length === 0) { complete = true; break; }
    if (oldest < SINCE) { complete = true; break; }
    if (pages > 400) break;
    cursor = r.startCursor;
  }
  return { entries: out.filter((e) => !Number.isNaN(e.at) && e.at >= SINCE).sort((a, b) => a.seq - b.seq), pages, complete };
}

const isMail = (e: Entry): boolean => e.kind === "user_message" && /^\s*\[?Mailbox/i.test(e.text ?? "");

/** Turns from Paseo timeline entries. Model wait: a tool call's time (its end) to the next reasoning or assistant entry.
 *  Tool time: the entry before a tool call (the model's step) to the tool call's time (rough: includes writing the call). */
function turnsOf(es: Entry[]): Turn[] {
  const by = new Map<string, Entry[]>();
  for (const e of es) { if (!e.turn) continue; (by.get(e.turn) ?? by.set(e.turn, []).get(e.turn)!).push(e); }
  const turns: Turn[] = [];
  for (const [id, xs] of by) {
    const t: Turn = { id, start: Math.min(...xs.map((x) => x.at)), end: Math.max(...xs.map((x) => x.at)), tools: 0, waits: [], toolMs: [], mail: 0, waitAt: [], toolAt: [], callAt: [] };
    let lastToolEnd: number | null = null; let lastModel: number | null = null;
    for (const x of xs) {
      if (x.kind === "tool_call") {
        t.tools++; t.callAt.push(x.at);
        if (lastModel !== null && lastToolEnd === null) { t.toolMs.push(Math.max(0, x.at - lastModel)); t.toolAt.push([x.at, Math.max(0, x.at - lastModel)]); }
        lastToolEnd = Math.max(lastToolEnd ?? 0, x.at);
      } else if (x.kind === "reasoning" || x.kind === "assistant_message") {
        if (lastToolEnd !== null) { t.waits.push(Math.max(0, x.at - lastToolEnd)); t.waitAt.push([x.at, Math.max(0, x.at - lastToolEnd)]); }
        lastToolEnd = null; lastModel = x.at;
      } else if (isMail(x)) t.mail++;
    }
    turns.push(t);
  }
  return turns.sort((a, b) => a.start - b.start);
}

/** The Claude session file of an agent on this machine, from its Paseo agent record. */
function sessionFile(home: string, id: string): string | null {
  const dir = join(home, "agents");
  if (!existsSync(dir)) return null;
  for (const d of readdirSync(dir)) {
    const f = join(dir, d, id + ".json");
    if (!existsSync(f)) continue;
    try {
      const a = JSON.parse(readFileSync(f, "utf8")); const sid = a.persistence?.sessionId; const cwd: string = a.cwd ?? "";
      if (!sid) return null;
      const roots = [join(homedir(), ".claude/projects")];
      for (const r of roots) { const p = join(r, cwd.replace(/[^A-Za-z0-9]/g, "-"), sid + ".jsonl"); if (existsSync(p)) return p; }
    } catch { return null; }
  }
  return null;
}

type Exact = { ttft: number[]; model: number[]; local: number[]; calls: number; retries: number };
type Samples = { ttft: [number, number][]; model: [number, number][]; local: [number, number][]; calls: number[]; retries: number[] };
/** The exact samples in [from, to), each at the time of its API request. */
const within = (x: Samples, from: number, to: number): Exact => {
  const inn = (t: number): boolean => t >= from && t < to; const v = (xs: [number, number][]): number[] => xs.filter(([t]) => inn(t)).map(([, n]) => n);
  return { ttft: v(x.ttft), model: v(x.model), local: v(x.local), calls: x.calls.filter(inn).length, retries: x.retries.filter(inn).length };
};
/** Exact times from a Claude session file, per hour of the API request: ttft (api-request line to the first line of the
 *  answer), model (api-request line to the last line of that answer), local (the last line of an answer that called a
 *  tool to the next api-request line: the tools, hooks, Paseo and the box), retries (an api-request with no answer
 *  before the next one). Main chain only; reads only lines at or after SINCE. */
function sessionTimes(file: string): Samples {
  const x: Samples = { ttft: [], model: [], local: [], calls: [], retries: [] };
  let pending: number | null = null; let cur: { id: string; req: number; last: number; tool: boolean } | null = null;
  const seen = new Set<string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.startsWith("{")) continue;
    const ts = line.indexOf('"timestamp":"'); if (ts < 0) continue;
    const at = Date.parse(line.slice(ts + 13, ts + 37)); if (Number.isNaN(at) || at < SINCE) continue;
    const kind = line.slice(9, 30);
    if (kind.startsWith("api-request")) {
      if (pending !== null) x.retries.push(pending);
      if (cur) { x.model.push([cur.req, cur.last - cur.req]); if (cur.tool) x.local.push([at, at - cur.last]); cur = null; }
      pending = at; x.calls.push(at);
      continue;
    }
    if (!line.includes('"type":"assistant"')) continue;
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type !== "assistant" || j.isSidechain) continue;
    const id = String(j.message?.id ?? ""); const tool = Array.isArray(j.message?.content) && j.message.content.some((b: any) => b?.type === "tool_use");
    if (pending !== null && id && !seen.has(id)) { seen.add(id); x.ttft.push([pending, at - pending]); cur = { id, req: pending, last: at, tool }; pending = null; }
    else if (cur && id === cur.id) { cur.last = Math.max(cur.last, at); cur.tool ||= tool; }
  }
  return x;
}

/** Stop-hook holds per lead (short id): time and kind (jobs, human). */
function holdTimes(): Record<string, { at: number; kind: string }[]> {
  const f = join(homedir(), ".cache/lead-budget/loop-hold.log"); const out: Record<string, { at: number; kind: string }[]> = {};
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, "utf8").split("\n")) { const [ts, id, , kind] = l.split(" "); const at = Date.parse(ts ?? ""); if (id && !Number.isNaN(at) && at >= SINCE) (out[id] ??= []).push({ at, kind: kind ?? "" }); }
  return out;
}
/** Stop-hook holds per lead (short id) per hour. */
function holds(): Record<string, Record<string, number>> {
  const f = join(homedir(), ".cache/lead-budget/loop-hold.log"); const out: Record<string, Record<string, number>> = {};
  if (!existsSync(f)) return out;
  for (const l of readFileSync(f, "utf8").split("\n")) {
    const [ts, id] = l.split(" "); const at = Date.parse(ts ?? ""); if (!id || Number.isNaN(at) || at < SINCE) continue;
    (out[id] ??= {})[hourOf(at)] = ((out[id] ??= {})[hourOf(at)] ?? 0) + 1;
  }
  return out;
}

/** One bucket [from, to): turns that start in it; steps, tool calls and mail at their own time in it. */
const summary = (ts: Turn[], from: number, to: number, mailAt: number[], exact?: Exact) => {
  const inn = (t: number): boolean => t >= from && t < to;
  const started = ts.filter((t) => inn(t.start)), dur = started.map((t) => t.end - t.start);
  const waits = ts.flatMap((t) => t.waitAt).filter(([t]) => inn(t)).map(([, v]) => v), tool = ts.flatMap((t) => t.toolAt).filter(([t]) => inn(t)).map(([, v]) => v);
  return {
    turns: started.length, turnMedS: q(dur, 0.5), turnP90S: q(dur, 0.9), toolCalls: ts.flatMap((t) => t.callAt).filter(inn).length,
    waitMedS: q(waits, 0.5), waitP90S: q(waits, 0.9), toolMedS: q(tool, 0.5), toolP90S: q(tool, 0.9), mailIn: mailAt.filter(inn).length,
    ...(exact ? { apiCalls: exact.calls, retries: exact.retries, ttftMedS: q(exact.ttft, 0.5), ttftP90S: q(exact.ttft, 0.9), modelMedS: q(exact.model, 0.5), modelP90S: q(exact.model, 0.9), localMedS: q(exact.local, 0.5), localP90S: q(exact.local, 0.9) } : {}),
  };
};

const cfg = { ...loadConfig(), paseoHome: HOME };
const c = await daemonClient(cfg, {}, 8000);
const [{ DaemonClient }, { createHostChannelTransport }] = await Promise.all([import("@getpaseo/client/internal/daemon-client"), import("@getpaseo/client/internal/hosts")]);
/** A client routed to a host through Mission's daemon, as server/daemon-port.ts hostPort makes one. */
async function routed(serverId: string): Promise<any> {
  const scopeId = "mission-speed-" + crypto.randomUUID();
  const routeId = await c.openHostRoute(serverId, scopeId);
  const codecs = c.getFrameCodecs?.() ?? [];
  const r: any = new DaemonClient({ url: "ws://routed-host/ws", clientId: scopeId, ...(codecs.length > 0 ? { frameCodecs: codecs } : {}), transportFactory: createHostChannelTransport(c, serverId, scopeId, routeId), reconnect: { enabled: false } } as any);
  await r.connect();
  return r;
}

const dir: any = await c.listHosts().catch(() => ({ hosts: [] }));
const self = { serverId: "self", label: (dir.self?.label ?? "home") + " (mission daemon)", home: HOME };
const targets: { serverId: string; label: string; home?: string }[] = [self, ...((dir.hosts ?? []) as any[]).filter((h) => h.enabled !== false).map((h) => ({ serverId: h.serverId, label: h.label ?? h.serverId, home: String(h.targetDescription ?? "").startsWith("tcp://127.0.0.1") ? join(homedir(), ".paseo-smith") : undefined }))];
const holdBy = holds(); const holdAt = holdTimes();
const leads: any[] = []; const errors: string[] = [];
for (const h of targets) {
  let cl: any = c;
  try { if (h.serverId !== "self") cl = await routed(h.serverId); }
  catch (err) { errors.push(h.label + ": " + (err as Error).message); continue; }
  try {
    const agents: any[] = []; let cursor: string | undefined;
    do { const r = await cl.fetchAgents({ filter: { includeBackground: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } }); agents.push(...r.entries.map((e: any) => e.agent)); cursor = r.pageInfo?.nextCursor ?? undefined; } while (cursor);
    for (const a of agents) {
      if (a.labels?.role !== "lead" || a.archivedAt) continue;
      if (Date.parse(a.updatedAt ?? "") < SINCE) continue;
      const key = (a.labels.project ?? "?") + "/" + (a.labels.mission ?? "?");
      const tl = await timeline(cl, a.id).catch((err) => { errors.push(key + ": " + (err as Error).message); return null; });
      if (!tl) continue;
      const turns = turnsOf(tl.entries);
      const file = h.home ? sessionFile(h.home, a.id) : null;
      const exact = file ? sessionTimes(file) : null;
      const mailAt = tl.entries.filter(isMail).map((e) => e.at);
      const hrs = [...new Set([...tl.entries.map((e) => hourOf(e.at)), ...(exact?.calls ?? []).map(hourOf)])].sort();
      const hours: Record<string, any> = {};
      for (const hr of hrs) {
        const t0 = Date.parse(day + "T" + hr + ":00Z");
        hours[hr] = { ...summary(turns, t0, t0 + 3600_000, mailAt, exact ? within(exact, t0, t0 + 3600_000) : undefined), holds: holdBy[a.id.slice(0, 7)]?.[hr] ?? 0 };
      }
      const windows: Record<string, any> = {};
      for (const [w, from, to] of WINDOWS) {
        windows[w] = { ...summary(turns, from, to, mailAt, exact ? within(exact, from, to) : undefined), holds: (holdAt[a.id.slice(0, 7)] ?? []).filter((x) => x.at >= from && x.at < to).length };
      }
      leads.push({ host: h.label, key, agentId: a.id, provider: a.provider + (a.model ? "/" + a.model : ""), status: a.status, entries: tl.entries.length, pages: tl.pages, complete: tl.complete, exactFrom: file ? "claude session file" : null, holdsTotal: Object.values(holdBy[a.id.slice(0, 7)] ?? {}).reduce((s, n) => s + n, 0), hours, windows,
        // each turn: start, seconds, tool calls, Stop-hook holds inside it (start to end + 5 s), mailbox messages in it
        turnList: turns.map((t) => [new Date(t.start).toISOString().slice(11, 19), Math.round((t.end - t.start) / 1000), t.tools, (holdAt[a.id.slice(0, 7)] ?? []).filter((x) => x.at >= t.start && x.at <= t.end + 5000).length, t.mail]),
        // each turn with a hold: seconds before the first hold (when the lead tried to end) and after it (what the hold added)
        heldTurns: turns.flatMap((t) => { const h = (holdAt[a.id.slice(0, 7)] ?? []).find((x) => x.at >= t.start && x.at <= t.end + 5000); return h ? [{ start: new Date(t.start).toISOString().slice(11, 19), seconds: Math.round((t.end - t.start) / 1000), beforeHoldS: Math.round((h.at - t.start) / 1000), afterHoldS: Math.max(0, Math.round((t.end - h.at) / 1000)), kind: h.kind }] : []; }) });
    }
  } catch (err) { errors.push(h.label + ": " + (err as Error).message); }
  finally { if (cl !== c) await cl.close().catch(() => {}); }
}
await c.close().catch(() => {});
const NOW = Date.now();
/** per host and window: sums of counts, the median of the leads' medians, and turns per hour (to now) */
const mid = (xs: (number | null | undefined)[]): number | null => { const v = xs.filter((x): x is number => typeof x === "number").sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
const pooled: Record<string, Record<string, any>> = {};
for (const host of [...new Set(leads.map((l) => String(l.host).split(" ")[0]))]) {
  const ls = leads.filter((l) => String(l.host).split(" ")[0] === host);
  const one = (pick: (l: any) => any) => {
    const xs = ls.map(pick).filter(Boolean);
    const sum = (k: string): number => xs.reduce((n: number, x: any) => n + (x[k] ?? 0), 0);
    return { leads: xs.filter((x: any) => x.toolCalls > 0 || x.turns > 0).length, turns: sum("turns"), toolCalls: sum("toolCalls"), mailIn: sum("mailIn"), holds: sum("holds"), apiCalls: sum("apiCalls"),
      turnMedS: mid(xs.map((x: any) => x.turnMedS)), waitMedS: mid(xs.map((x: any) => x.waitMedS)), toolMedS: mid(xs.map((x: any) => x.toolMedS)), ttftMedS: mid(xs.map((x: any) => x.ttftMedS)), modelMedS: mid(xs.map((x: any) => x.modelMedS)), localMedS: mid(xs.map((x: any) => x.localMedS)) };
  };
  pooled[host] = { ...Object.fromEntries(WINDOWS.map(([w, from, to]) => { const x = one((l) => l.windows[w]); return [w, { ...x, turnsPerHour: perHour(x.turns, from, to, SINCE, NOW) }]; })), hours: Object.fromEntries([...new Set(ls.flatMap((l) => Object.keys(l.hours)))].sort().map((hr) => [hr, one((l) => l.hours[hr])])) };
}
console.log(JSON.stringify({
  made: new Date().toISOString(), since: new Date(SINCE).toISOString(), marks: MARKS,
  how: {
    turn: "Paseo timeline entries with one turnId; start = first entry time, end = last entry time (s)",
    waitMedS: "Paseo: a tool call's time (its end) to the next reasoning or assistant entry (rough, both hosts)",
    toolMedS: "Paseo: the model entry before a tool call to the tool call's time (rough: includes writing the call)",
    exact: "this machine only, Claude session file, by the hour of the API request: ttft = api-request line to the first answer line; model = to the last answer line; local = last line of an answer with a tool call to the next api-request (tools, hooks, Paseo, box); retries = api-request with no answer.",
    mailIn: "user messages that start with Mailbox", holds: "~/.cache/lead-budget/loop-hold.log lines (this machine's hook only)",
    rough: "shared box: smith load 8-37 on 8 cores during the day; times include queueing on the box and the model service",
    turnsPerHour: "pooled per window: the turns that start in it / its hours from since to now at most",
  },
  errors, pooled, leads,
}, null, 1));
// the table: smith and vibea first, then any other host
const hostsShown = [...new Set(["smith", "vibea", ...Object.keys(pooled).sort()])].filter((h) => h in pooled);
process.stderr.write(speedTable(pooled, WINDOWS, hostsShown) + "\n");
