// Measures lead sessions from Claude Code transcripts (JSONL): context per call, compactions, what fills the context,
// files read again after a compaction, legs done between compactions. Read only. Usage:
//   bun scripts/measure-context.ts <transcript.jsonl> [--done <ledger.jsonl>]... [--since <iso>] [--until <iso>]   (prints JSON)
// $ of a call comes from its usage and the list prices (PRICE); a subagent's calls are not counted.
// Sizes of kinds are rough tokens (4 characters a token); context per call is the real count from the API usage
// (messages Claude Code makes itself, model "<synthetic>", are no call).
import { readFileSync } from "node:fs";

type J = Record<string, any>;
export interface Kinds { toolIn: number; toolOut: number; thinking: number; text: number; human: number; summary: number }
export interface Seg { from: string; calls: number; usd: number; ctxAvg: number; ctxMax: number; preTokens: number | null; kinds: Kinds;
  byTool: Record<string, number>; legsDone: number; reads: number; reread: number; images: number }
/** Tool outputs by size (rough tokens): how much of the output comes from big ones. */
export interface Outs { n: number; p50: number; p90: number; max: number; over2k: number; over5k: number; pctOver2k: number; pctOver5k: number }
export interface Report { outs: Outs; images: number; calls: number; usd: number; usdPerCall: number; unpriced: number; ctxAvg: number; ctxMax: number; outTokens: number; compactions: number; legsDone: number;
  kinds: Kinds; byTool: Record<string, number>; segs: Seg[] }

const REREAD_WINDOW = 30;
const rough = (v: unknown) => Math.ceil((typeof v === "string" ? v : JSON.stringify(v ?? "")).length / 4);
const kinds = (): Kinds => ({ toolIn: 0, toolOut: 0, thinking: 0, text: 0, human: 0, summary: 0 });
const add = (a: Record<string, number>, b: Record<string, number>) => { for (const k in b) a[k] = (a[k] ?? 0) + b[k]; };
/** An image costs about (width x height) / 750 tokens, at most about 1600; its base64 text is not what the model reads. */
const IMAGE = 1600;
/** $ a million tokens: input, output, cache read (list prices of 2026-12). A cache write costs 1.25x input (5 minutes) or 2x (1 hour).
 *  Checked against the cost-state lines of a transcript (Opus 5.5 and Fable 5.2 within 0.1%). */
const PRICE: Record<string, [number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2], "claude-opus-5-6": [4, 20, 0.2], "claude-fable-5-2": [8, 40, 0.2], "claude-sonnet-5-5": [2, 10, 0.1], "claude-haiku-5-5": [0.1, 0.5, 0.01] };
/** $ of one call from its usage and its output tokens; null for a model with no price, or Haiku above 100k (its second tier).
 *  Fast mode (usage.speed "fast") costs twice the list price on Opus 5.5. */
export function usdOf(model: string | undefined, u: J, out: number): number | null {
  const p = PRICE[model ?? ""];
  const prompt = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  if (!p || (model === "claude-haiku-5-5" && prompt > 100000)) return null;
  const fast = u.speed === "fast" ? 2 : 1, w = u.cache_creation ?? {}, w1h = w.ephemeral_1h_input_tokens ?? 0;
  const w5m = w.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - w1h);
  return (fast * ((u.input_tokens ?? 0) * p[0] + out * p[1] + (u.cache_read_input_tokens ?? 0) * p[2] + w5m * p[0] * 1.25 + w1h * p[0] * 2)) / 1e6;
}
/** The lines from since (ms) up to until; a line with no time (cost-state), or a time that does not parse, goes with the line before it. */
export function inWindow(lines: J[], since = -Infinity, until = Infinity): J[] {
  let at = -Infinity;
  return lines.filter((l) => { const t = Date.parse(l.timestamp ?? ""); if (!Number.isNaN(t)) at = t; return at >= since && at < until; });
}
/** Rough tokens of a tool output, and how many images it holds (each counted as IMAGE). */
const outSize = (c: unknown): [number, number] => {
  if (!Array.isArray(c)) return [rough(c), 0];
  let n = 0, im = 0;
  for (const p of c) if (p?.type === "image") { n += IMAGE; im++; } else n += rough(p?.text ?? p);
  return [n, im];
};

/** The paths a tool call reads: the Read tool, file()/Read() in a code-mode script, cat/head/tail in a shell line. */
export function readsOf(name: string, input: J): string[] {
  if (name === "Read" && typeof input.file_path === "string") return [input.file_path];
  const s = String(input.code ?? input.command ?? ""), out: string[] = [];
  for (const m of s.matchAll(/\b(?:file|Read)\(\s*(?:\{\s*file_path:\s*)?["'`]([^"'`\n]+)["'`]/g)) out.push(m[1]);
  for (const m of s.matchAll(/(?:^|[;&|\n(`])[ \t]*(?:cat|head|tail)[ \t]+(?:-[^\s;|&]+[ \t]+(?:\d+[ \t]+)?)*([^\s|;&<>()'"`]+)/g)) if (!m[1].includes("$" + "{") && !m[1].startsWith("-")) out.push(m[1]);
  return out;
}

export function measure(lines: J[], doneTimes: number[] = []): Report {
  type Work = Seg & { ctx: number[]; readSet: Set<string>; prevReads: Set<string>; uses: number; at: number };
  const segs: Work[] = [], ids = new Map<string, Call>(), calls: Call[] = [];
  type Call = { seg: Work; model: string | undefined; u: J; out: number };
  let seg!: Work;
  const open = (from: string, preTokens: number | null, prevReads: Set<string>) => {
    seg = { from, calls: 0, usd: 0, ctxAvg: 0, ctxMax: 0, preTokens, kinds: kinds(), byTool: {}, legsDone: 0, reads: 0, reread: 0, images: 0,
      ctx: [], readSet: new Set(), prevReads, uses: 0, at: Date.parse(from) || 0 };
    segs.push(seg);
  };
  open(lines.find((l) => l.timestamp)?.timestamp ?? "", null, new Set());
  let seen = "";
  const outs: number[] = [];
  const lastAt = Date.parse(lines.findLast((l) => l.timestamp)?.timestamp ?? "") || Infinity;
  for (const l of lines) {
    if (l.isSidechain || l.isVirtual) continue; // a subagent, or a tool call run inside a code-mode script: not in the context
    if (l.type === "system" && l.subtype === "compact_boundary") { open(l.timestamp ?? seen, l.compactMetadata?.preTokens ?? null, seg.readSet); continue; }
    if (l.timestamp) seen = l.timestamp;
    const here = (f: string) => (l.cwd && f.startsWith(l.cwd + "/") ? f.slice(l.cwd.length + 1) : f);
    const c = l.message?.content;
    if (l.type === "assistant" && l.message) {
      const u = l.message.usage, id = l.message.id ?? l.uuid;
      const prev = id === undefined ? undefined : ids.get(id);
      if (u && prev) prev.out = Math.max(prev.out, u.output_tokens ?? 0); // one call is written as several lines; the last has the full output
      else if (u && l.message.model !== "<synthetic>") {
        const call: Call = { seg, model: l.message.model, u, out: u.output_tokens ?? 0 };
        calls.push(call); if (id !== undefined) ids.set(id, call);
        seg.calls++; seg.ctx.push((u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
      }
      for (const p of Array.isArray(c) ? c : []) {
        if (p?.type === "text") seg.kinds.text += rough(p.text);
        else if (p?.type === "thinking") seg.kinds.thinking += rough(p.thinking);
        else if (p?.type === "tool_use") {
          const n = rough(p.input); seg.kinds.toolIn += n; seg.byTool[p.name] = (seg.byTool[p.name] ?? 0) + n; seg.uses++;
          for (const f of readsOf(p.name, p.input ?? {}).map(here)) { seg.reads++; if (seg.uses <= REREAD_WINDOW && seg.prevReads.has(f) && !seg.readSet.has(f)) seg.reread++; seg.readSet.add(f); }
        }
      }
    } else if (l.type === "user" && l.message) {
      if (l.isCompactSummary) { seg.kinds.summary += rough(c); continue; }
      if (typeof c === "string") { if (!l.isMeta) seg.kinds.human += rough(c); continue; }
      for (const p of Array.isArray(c) ? c : []) {
        if (p?.type === "tool_result") { const [n, im] = outSize(p.content); seg.kinds.toolOut += n; seg.images += im; outs.push(n); }
        else if (p?.type === "text" && !l.isMeta) seg.kinds.human += rough(p.text);
        else if (p?.type === "image") { seg.images++; seg.kinds.human += IMAGE; }
      }
    }
  }
  let usd = 0, unpriced = 0;
  for (const c of calls) { const d = usdOf(c.model, c.u, c.out); if (d === null) unpriced++; else { usd += d; c.seg.usd += d; } }
  const outTokens = calls.reduce((a, c) => a + c.out, 0), cents = (n: number) => Math.round(n * 1e4) / 1e4;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], end = segs[i + 1]?.at ?? lastAt + 1;
    s.legsDone = doneTimes.filter((t) => t >= s.at && t < end).length;
    s.ctxAvg = s.ctx.length ? Math.round(s.ctx.reduce((a, b) => a + b, 0) / s.ctx.length) : 0;
    s.ctxMax = s.ctx.reduce((a, b) => Math.max(a, b), 0);
    s.usd = cents(s.usd);
  }
  const all = segs.flatMap((s) => s.ctx), k = kinds(), byTool: Record<string, number> = {};
  for (const s of segs) { add(k as any, s.kinds as any); add(byTool, s.byTool); }
  const clean: Seg[] = segs.map(({ ctx, readSet, prevReads, uses, at, ...s }) => s);
  const so = [...outs].sort((a, b) => a - b), tot = so.reduce((a, b) => a + b, 0) || 1, big = (lo: number) => so.filter((n) => n > lo);
  const pct = (lo: number) => Math.round((100 * big(lo).reduce((a, b) => a + b, 0)) / tot);
  const rank = (q: number) => so[Math.max(0, Math.ceil(so.length * q) - 1)] ?? 0; // nearest rank
  const o: Outs = { n: so.length, p50: rank(0.5), p90: rank(0.9), max: so.at(-1) ?? 0,
    over2k: big(2000).length, over5k: big(5000).length, pctOver2k: pct(2000), pctOver5k: pct(5000) };
  return { outs: o, images: clean.reduce((a, s) => a + s.images, 0), calls: all.length, usd: cents(usd),
    usdPerCall: calls.length > unpriced ? cents(usd / (calls.length - unpriced)) : 0, unpriced, ctxAvg: all.length ? Math.round(all.reduce((a, b) => a + b, 0) / all.length) : 0, ctxMax: all.reduce((a, b) => Math.max(a, b), 0),
    outTokens, compactions: segs.length - 1, legsDone: clean.reduce((a, s) => a + s.legsDone, 0), kinds: k, byTool, segs: clean };
}

/** Times (ms) of the legs a ledger marked done. */
export function doneTimesOf(ledger: string): number[] {
  return ledger.split("\n").flatMap((s) => { try { const l = JSON.parse(s); return l.kind === "leg" && l.state === "done" ? [Date.parse(l.t) || l.t * 1000] : []; } catch { return []; } });
}

if (import.meta.main) {
  const args = process.argv.slice(2), done: number[] = [], files: string[] = [];
  let since = -Infinity, until = Infinity;
  const utc = (s = "") => (/(Z|[+-]\d\d:?\d\d)$/.test(s) ? Date.parse(s) : NaN); // a time with no zone is refused
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--done") done.push(...doneTimesOf(readFileSync(args[++i], "utf8")));
    else if (args[i] === "--since") since = utc(args[++i]);
    else if (args[i] === "--until") until = utc(args[++i]);
    else files.push(args[i]);
  }
  if (!files.length || Number.isNaN(since) || Number.isNaN(until)) {
    console.error("usage: bun scripts/measure-context.ts <transcript.jsonl> [--done <ledger.jsonl>]... [--since <iso with Z>] [--until <iso with Z>]"); process.exit(2);
  }
  for (const f of files) {
    const lines = readFileSync(f, "utf8").split("\n").flatMap((s) => { try { return s ? [JSON.parse(s)] : []; } catch { return []; } });
    console.log(JSON.stringify(measure(inWindow(lines, since, until), done.filter((t) => t >= since && t < until))));
  }
}
