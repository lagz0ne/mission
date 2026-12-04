#!/usr/bin/env bun
// notes-read: were the notes a lead was shown used? For each time a lead session saw notes (the card of mission leg
// show, the notes that leg <x> now prints, the card the compact hook gives), it takes the marks of those notes (a sha, a
// file path, an id such as T957 or GL9) and looks for them in the session's next tool calls. A note is "used" when a
// mark comes back in the next calls; "new" when that mark was not in the calls just before (so the note, not the work
// already in hand, brought it). A proxy, as citation rates of retrieval are: a mark can come back for another reason.
// Usage: bun scripts/notes-read.ts <transcript.jsonl>... [--since <iso with Z>] [--until <iso with Z>] [--window <calls>]
import { readFileSync } from "node:fs";

import { inWindow } from "./measure-context.ts";

// biome-ignore lint/suspicious/noExplicitAny: transcript lines are loose JSON
type J = any;
export type Via = "card" | "now" | "hook";
export interface Shown { t: string; at: number; key: string; leg: string; via: Via; notes: string[] }
export interface Read extends Shown { marks: string[]; used: string[]; before: string[] }
export interface Sum { shown: number; withMarks: number; used: number; fresh: number }

/** The text of a tool result or a hook, with what a code-mode result escapes in a returned object put back. */
const plain = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/'\s*\+\s*\n\s*['"]/g, "").replace(/\\n/g, "\n").replace(/\\'/g, "'").replace(/\\"/g, '"');
const textOf = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((p: J) => (p?.type === "text" ? String(p.text ?? "") : p?.type === "tool_result" ? textOf(p.content) : "")).join("\n") : "";

/** The notes a text shows: leg cards (leg show, the hook) and the notes of a leg that went now. */
export function shownIn(text: string, via: "card" | "hook"): { key: string; leg: string; via: Via; notes: string[] }[] {
  const s = plain(text), out: { key: string; leg: string; via: Via; notes: string[] }[] = [];
  for (const m of s.matchAll(/(?:^|['"`])leg (\S+\/\S+) (\S+) · [^\n]*\n([\s\S]*?)(?=^Streams \(|^leg \S+\/\S+ \S+ · |$(?![\s\S]))/gm)) {
    const body = m[3] ?? "", from = body.search(/^Notes \(/m);
    if (from === -1) continue;
    out.push({ key: m[1] ?? "", leg: m[2] ?? "", via, notes: notesOf(body.slice(from).split("\n").slice(1)) });
  }
  for (const m of s.matchAll(/(?:^|['"`])road (\S+\/\S+): (\S+) now\nnotes on \S+ \([^\n]*\n((?:  \d\d-\d\d \d\d:\d\d [^\n]*(?:\n|$))+)/gm))
    out.push({ key: m[1] ?? "", leg: m[2] ?? "", via: "now", notes: notesOf((m[3] ?? "").split("\n")) });
  return out;
}
/** Note rows: "  MM-DD HH:MM text", and the lines under one, indented 6. */
function notesOf(rows: string[]): string[] {
  const ns: string[] = [];
  for (const r of rows) {
    const m = /^  \d\d-\d\d \d\d:\d\d (.*)$/.exec(r);
    if (m) ns.push(m[1] ?? "");
    else if (/^      /.test(r) && ns.length > 0) ns[ns.length - 1] += "\n" + r.trim();
    else if (!/^\s*$/.test(r) || ns.length > 0) break;
  }
  return ns;
}

/** The marks of a note that a later call could name again: shas, file paths, ids such as T957, GL9, W976b. */
export function marksOf(text: string): string[] {
  const shas = text.match(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g) ?? [];
  const paths = (text.match(/[\w~.-]*\/[\w./-]*\.[A-Za-z]{1,5}\b/g) ?? []).map((p) => p.replace(/^(\.\/)+|^~?\/?(home\/[^/]+\/)?/, "")).filter((p) => p.length >= 6);
  // ids such as T957, GL9, W976b; not the common names of a standard (UTF8, ES2022, MD5, V8, S3, H264)
  const ids = (text.match(/\b[A-Z]{1,4}\d{1,5}[a-z]?\b/g) ?? []).filter((x) => !/^(UTF\d+|ES\d+|MD\d|SHA\d+|V8|S3|H26\d|X11|IE\d+|HTTP\d|TLS\d+|IPV\d|A11Y|I18N|L10N|P\d\d)$/.test(x));
  return [...new Set([...shas, ...paths, ...ids])];
}

/** Each showing in a session's lines (no subagent; no call inside a code-mode script, which the model does not see). */
export function showings(lines: J[]): Shown[] {
  const out: Shown[] = [];
  for (const l of lines) {
    if (l.isSidechain || l.isVirtual) continue;
    const t = String(l.timestamp ?? ""), at = Date.parse(t);
    if (l.attachment?.type === "hook_success" && String(l.attachment.hookName ?? "").startsWith("SessionStart"))
      for (const s of shownIn(String(l.attachment.content ?? ""), "hook")) out.push({ t, at, ...s });
    // a code-mode result can come as an event of the session (poll_events) as well as a tool result
    else if (Array.isArray(l.attachment?.envelopes)) for (const s of shownIn(l.attachment.envelopes.map(String).join("\n"), "card")) out.push({ t, at, ...s });
    else if (l.type === "user" && Array.isArray(l.message?.content))
      for (const p of l.message.content) if (p?.type === "tool_result") for (const s of shownIn(textOf(p.content), "card")) out.push({ t, at, ...s });
  }
  // one showing seen twice (as a tool result and as an event): the first within a minute counts
  return out.filter((s, i) => !out.slice(0, i).some((o) => o.key === s.key && o.leg === s.leg && o.via === s.via && o.notes.join() === s.notes.join() && s.at - o.at < 60_000));
}

/** The tool calls of the session, in order: one text per call (its inputs), by message id. */
function calls(lines: J[]): { at: number; text: string }[] {
  const by = new Map<string, { at: number; text: string }>();
  for (const l of lines) {
    if (l.type !== "assistant" || l.isSidechain || l.isVirtual || !Array.isArray(l.message?.content)) continue;
    const id = String(l.message.id ?? l.uuid), uses = l.message.content.filter((p: J) => p?.type === "tool_use").map((p: J) => JSON.stringify(p.input ?? {}));
    if (uses.length === 0) continue;
    const c = by.get(id) ?? { at: Date.parse(String(l.timestamp ?? "")), text: "" };
    c.text += uses.join("\n");
    by.set(id, c);
  }
  return [...by.values()];
}

/** Each showing with its marks, the marks its next `window` calls name, and those the `window` calls before it named. */
export function notesRead(lines: J[], window = 20): { reads: Read[]; sum: Sum; byVia: Record<string, Sum> } {
  const cs = calls(lines), reads: Read[] = [];
  for (const s of showings(lines)) {
    const marks = marksOf(s.notes.join("\n")), i = cs.findIndex((c) => c.at >= s.at), k = i === -1 ? cs.length : i;
    const after = cs.slice(k, k + window).map((c) => c.text).join("\n"), prior = cs.slice(Math.max(0, k - window), k).map((c) => c.text).join("\n");
    // a mark counts as a whole word: T9 is not named by T957, src/a.ts not by src/a.tsx
    const named = (m: string, text: string): boolean => new RegExp(`(?<![\\w/.-])${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(text);
    reads.push({ ...s, marks, used: marks.filter((m) => named(m, after)), before: marks.filter((m) => named(m, prior)) });
  }
  const sum = (rs: Read[]): Sum => ({ shown: rs.length, withMarks: rs.filter((r) => r.marks.length > 0).length, used: rs.filter((r) => r.used.length > 0).length,
    fresh: rs.filter((r) => r.used.some((m) => !r.before.includes(m))).length });
  const byVia: Record<string, Sum> = {};
  for (const v of ["card", "now", "hook"]) byVia[v] = sum(reads.filter((r) => r.via === v));
  return { reads, sum: sum(reads), byVia };
}

if (import.meta.main) {
  const args = process.argv.slice(2), files: string[] = [];
  let since = -Infinity, until = Infinity, window = 20;
  const utc = (s = "") => (/(Z|[+-]\d\d:?\d\d)$/.test(s) ? Date.parse(s) : NaN);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--since") since = utc(args[++i]);
    else if (args[i] === "--until") until = utc(args[++i]);
    else if (args[i] === "--window") window = Number(args[++i]);
    else files.push(args[i] ?? "");
  }
  if (!files.length || Number.isNaN(since) || Number.isNaN(until) || !(window > 0)) {
    console.error("usage: bun scripts/notes-read.ts <transcript.jsonl>... [--since <iso with Z>] [--until <iso with Z>] [--window <calls>]"); process.exit(2);
  }
  for (const f of files) {
    const lines = readFileSync(f, "utf8").split("\n").flatMap((s) => { try { return s ? [JSON.parse(s)] : []; } catch { return []; } });
    const r = notesRead(inWindow(lines, since, until), window);
    console.log(JSON.stringify({ file: f.split("/").pop(), ...r.sum, byVia: r.byVia, reads: r.reads.map((x) => ({ t: x.t, key: x.key, leg: x.leg, via: x.via, notes: x.notes.length, marks: x.marks.length, used: x.used, before: x.before })) }));
  }
}
