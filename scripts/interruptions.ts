// Baseline for mission/mission-mediator: every message that reached a lead, who sent it, and what the turn it started
// cost. Reads Paseo's db and agent records and the Claude transcripts, read-only. No machine facts here: paths are args.
// bun scripts/interruptions.ts --paseo <paseo home> --claude <claude home> --since <iso> --out <file.json>
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (k: string, d = "") => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const paseo = arg("--paseo"), claude = arg("--claude"), since = arg("--since"), out = arg("--out");
if (!paseo || !claude || !since || !out) throw new Error("give --paseo --claude --since --out");
const sinceMs = Date.parse(since);

type Agent = { id: string; mission: string; role: string; session: string; cwd: string };
const agents = new Map<string, Agent>();
for (const dir of readdirSync(join(paseo, "agents"))) {
  for (const f of readdirSync(join(paseo, "agents", dir))) {
    if (!f.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(paseo, "agents", dir, f), "utf8"));
      const l = r.labels ?? {};
      if (!l.project || !l.mission) continue;
      agents.set(r.id, { id: r.id, mission: l.project + "/" + l.mission, role: l.role ?? "", session: r.persistence?.sessionId ?? r.runtimeInfo?.sessionId ?? "", cwd: r.cwd ?? "" });
    } catch { /* a record being written */ }
  }
}

/** who sent it, from the text: the senders mark their messages (src/mission/lead-cmds.ts cmdSend, the sender CLI) */
export function classOf(text: string): { kind: string; from: string } {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^\(from the lead of ([^,]+), on another host\)/))) return { kind: "far-lead", from: m[1] };
  // a lead on this host, marked since mission-mediator inbox.1 (src/mission/lead-cmds.ts cmdSend)
  if ((m = text.match(/^\(from the lead of ([^,)]+)\) /))) return { kind: "near-lead", from: m[1] };
  if ((m = text.match(/^From the reporter of (\S+?) \(the human's word\)/))) return { kind: "reporter-word", from: m[1] + "/reporter" };
  if ((m = text.match(/^Question from the reporter of (\S+?) /))) return { kind: "reporter-ask", from: m[1] + "/reporter" };
  if ((m = text.match(/^From (\S+) on host /))) return { kind: "sender", from: m[1] };
  if (/^\/\w/.test(text)) return { kind: "command", from: "" };
  if (/^ship \S+-paseo-\S+ /.test(text)) return { kind: "ship-notice", from: "ship" };
  if (/^\[genui\] /.test(text)) return { kind: "plugin-nudge", from: "genui" };
  if (/^(First, in your worktree|You work in the main folder)/.test(text)) return { kind: "start", from: "mission start" };
  return { kind: "human-or-unmarked", from: "" };
}

const db = new Database(join(paseo, "paseo.db"), { readonly: true });
const scopes = db.query("select id, agent_id from timeline_scopes where subagent_id is null").all() as { id: number; agent_id: string }[];
type Msg = { mission: string; role: string; agent: string; t: string; kind: string; from: string; text: string; promptDiffers: boolean;
  idleGapS: number | null; turnCalls: number; turnS: number; turnTokens: number | null; ctxTokens: number | null; turnId: string; ack: boolean; cost: number | null; overhead: number | null };
const full = new Map<Msg, string>();
let unmatched = 0;
const msgs: Msg[] = [];
const rowsQ = db.query("select seq_start, turn_id, item_type, json_extract(row, '$.timestamp') t, case when item_type = 'user_message' then row end r from timeline_rows where scope_id = ? and item_type in ('user_message', 'tool_call', 'assistant_message') order by seq_start");
for (const s of scopes) {
  const a = agents.get(s.agent_id);
  if (!a) continue;
  const rows = rowsQ.all(s.id) as { seq_start: number; turn_id: string; item_type: string; t: string; r: string | null }[];
  const turns = new Map<string, { first: number; last: number; calls: number }>();
  for (const r of rows) {
    const ms = Date.parse(r.t), x = turns.get(r.turn_id) ?? { first: ms, last: ms, calls: 0 };
    x.first = Math.min(x.first, ms); x.last = Math.max(x.last, ms); if (r.item_type === "tool_call") x.calls++;
    turns.set(r.turn_id, x);
  }
  let prevEnd: number | null = null, prevTurn = "";
  for (const r of rows) {
    const ms = Date.parse(r.t);
    if (r.item_type === "user_message" && r.r && ms >= sinceMs) {
      const o = JSON.parse(r.r), text: string = o.item?.text ?? "", c = classOf(text), tu = turns.get(r.turn_id)!;
      const mm: Msg = { mission: a.mission, role: a.role, agent: a.id, t: r.t, ...c, text: text.slice(0, 160), promptDiffers: typeof o.providerPromptText === "string" && o.providerPromptText !== text,
        idleGapS: prevEnd === null ? null : Math.round((ms - prevEnd) / 1000), turnCalls: tu.calls, turnS: Math.round((tu.last - tu.first) / 1000), turnTokens: null, ctxTokens: null, turnId: r.turn_id, cost: null, overhead: null,
        ack: /^(\([^)]*\) )?\S*:?\s*(thanks|thank you|noted|ack|got it|ok\b)/i.test(text) || /thanks for watching/i.test(text) };
      msgs.push(mm); full.set(mm, text);
    }
    if (r.turn_id !== prevTurn) { prevTurn = r.turn_id; }
    prevEnd = turns.get(r.turn_id)!.last;
  }
}

// tokens: the Claude transcript of each lead. Each Paseo message takes one transcript user entry, in time order, whose
// text starts the same (one to one: no entry is charged twice). Usage is counted once per API message id (a streamed
// reply repeats it). overhead: the turn's first call, the read of the context; work: the rest of the turn.
const byAgent = new Map<string, Msg[]>();
for (const m of msgs) byAgent.set(m.agent, [...(byAgent.get(m.agent) ?? []), m]);
const weigh = (u: any) => (u.input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0) + 5 * (u.output_tokens ?? 0);
for (const [id, ms] of byAgent) {
  const a = agents.get(id)!, f = join(claude, "projects", a.cwd.replace(/[^A-Za-z0-9]/g, "-"), a.session + ".jsonl");
  if (!a.session || !existsSync(f)) continue;
  type U = { text: string; t: number; tokens: number; ctx: number | null; cost: number; overhead: number | null; used: boolean; seen: Set<string> };
  const us: U[] = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line) continue;
    let e: any; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "user" && !e.isMeta) {
      const c = e.message?.content, text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x: any) => x.type === "text").map((x: any) => x.text).join("") : "";
      if (text && !(Array.isArray(c) && c.some((x: any) => x.type === "tool_result"))) us.push({ text, t: Date.parse(e.timestamp ?? ""), tokens: 0, ctx: null, cost: 0, overhead: null, used: false, seen: new Set() });
    } else if (e.type === "assistant" && us.length > 0 && e.message?.usage) {
      const cur = us[us.length - 1], mid = e.message.id ?? e.requestId ?? e.uuid;
      if (cur.seen.has(mid)) continue;
      cur.seen.add(mid);
      const u = e.message.usage, inp = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      cur.tokens += inp + (u.output_tokens ?? 0);
      cur.cost += weigh(u);
      if (cur.ctx === null) { cur.ctx = inp; cur.overhead = weigh(u); }
    }
  }
  for (const m of [...ms].sort((x, y) => x.t.localeCompare(y.t))) {
    const key = (full.get(m) ?? m.text).slice(0, 120), at = Date.parse(m.t);
    const u = us.find((x) => !x.used && x.text.startsWith(key) && Math.abs(x.t - at) < 10 * 60_000);
    if (!u) { unmatched++; continue; }
    u.used = true; m.turnTokens = u.tokens; m.ctxTokens = u.ctx; m.cost = Math.round(u.cost); m.overhead = u.overhead === null ? null : Math.round(u.overhead);
  }
}

/** deliveries if each receiver got its messages folded: a window opens at the first message and takes all until it closes */
const foldOf = (xs: Msg[], w: number) => { const per = new Map<string, number[]>(); for (const m of xs) per.set(m.agent, [...(per.get(m.agent) ?? []), Date.parse(m.t)]);
  let d = 0; for (const v of per.values()) { v.sort((a, b) => a - b); let open = -Infinity; for (const x of v) if (x - open > w * 60_000) { d++; open = x; } } return d; };
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const summary: Record<string, unknown> = {};
for (const k of [...new Set(msgs.map((m) => m.kind))]) {
  const xs = msgs.filter((m) => m.kind === k), tk = xs.flatMap((m) => (m.turnTokens === null ? [] : [m.turnTokens]));
  summary[k] = { count: xs.length, woke_idle_over_60s: xs.filter((m) => (m.idleGapS ?? 0) > 60).length, median_calls: med(xs.map((m) => m.turnCalls)),
    median_turn_s: med(xs.map((m) => m.turnS)), with_tokens: tk.length, median_turn_tokens: med(tk), sum_turn_tokens: tk.reduce((a, b) => a + b, 0),
    median_ctx: med(xs.flatMap((m) => (m.ctxTokens === null ? [] : [m.ctxTokens]))), acks: xs.filter((m) => m.ack).length,
    median_cost: med(xs.flatMap((m) => (m.cost === null ? [] : [m.cost]))), sum_cost: xs.reduce((a, m) => a + (m.cost ?? 0), 0),
    sum_overhead: xs.reduce((a, m) => a + (m.overhead ?? 0), 0), unmatched: xs.filter((m) => m.cost === null).length,
    fold15: foldOf(xs, 15), fold30: foldOf(xs, 30),
    reply_after_30m: xs.filter((m) => msgs.some((o) => o.from === m.mission && o.mission === m.from && Date.parse(o.t) > Date.parse(m.t) && Date.parse(o.t) - Date.parse(m.t) < 30 * 60_000)).length };
}
writeFileSync(out, JSON.stringify({ since, leads: new Set(msgs.map((m) => m.agent)).size, summary, msgs }, null, 1));
console.log(JSON.stringify({ since, unmatched, messages: msgs.length, leads: new Set(msgs.map((m) => m.agent)).size, summary }, null, 1));
