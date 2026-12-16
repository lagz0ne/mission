#!/usr/bin/env bun
// msg-kinds: what leads send each other, by kind, and the conflicts `who` and `claim` showed them. For the proof leg of
// mission better-retrieval (Done when 4): the same count after merge-first as the rough 589 before. It reads Claude
// transcripts: each `mission send <key> "<text>"` in a Bash call and each call of the MCP send tool is one message
// (not to a reporter, not --ask); each line "<file> conflicts with <who> ... (git merge-tree" in the output of a who or
// claim call is one conflict shown.
// Kinds, first match wins: permission (may I edit, free your claim), question (a "?"), human (the human's word passed
// on), ship (shipped, pushed, a sha), file (a claim, a path), ops (prod, deploy, a host or daemon), other. A regex count:
// rough, as the 589 was.
// Usage: bun scripts/msg-kinds.ts <transcript.jsonl or folder>... [--since <iso with Z>] [--until <iso with Z>] [--ended]
// --ended: exit 1 while --until is still ahead (the window is not over yet).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// biome-ignore lint/suspicious/noExplicitAny: transcript lines are loose JSON
type J = any;
export type Kind = "permission" | "question" | "human" | "ship" | "file" | "ops" | "other";
export interface Sent { at: string; to: string; text: string; kind: Kind }
export interface Shown { at: string; file: string; with: string }

const RULES: [Kind, RegExp][] = [
  ["permission", /\b(may|can|could) i (edit|touch|change|take)\b|\bok(ay)? (if|to) i\b|\b(free|release|drop) (your|the|its) claim|\bpermission\b/i],
  ["question", /\?/],
  ["human", /\bthe human\b|\bfrom the reporter\b|\bhuman's (word|yes)\b|\bduke\b/i],
  ["ship", /\b(shipped|pushed|landed|merged|deployed to main)\b|\bon (origin\/)?main\b|\b[0-9a-f]{7,40}\b/i],
  ["file", /\bclaim(s|ed)?\b|\bfreed?\b|\b(i|we) (touch|edit|change)\b|\b[\w./-]+\.(ts|tsx|js|md|json|sh|go|py|css|html)\b/i],
  ["ops", /\b(prod|deploy|daemon|host|server|restart|install|outage|down|build)\b/i],
];
export const kindOf = (text: string): Kind => RULES.find(([, re]) => re.test(text))?.[0] ?? "other";

const unq = (s: string): string => s.startsWith("'") ? s.slice(1, -1).replace(/'\\''/g, "'") : s.startsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, "$1") : s;
/** The sends a shell command makes: mission send <key> [--flag [value]]... <text>, quoted or not. A send with --ask is a
 *  reporter's own question, not a message between leads: left out. */
export function sendsIn(cmd: string): { to: string; text: string }[] {
  const out: { to: string; text: string }[] = [];
  for (const m of cmd.replace(/\\\n/g, " ").matchAll(/\bmission send\s+((?:(?:'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"|[^\s;&|'"]+)\s*)+)/g)) {
    const words = [...(m[1] ?? "").matchAll(/'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"|[^\s;&|'"]+/g)].map((w) => w[0]);
    const to = unq(words[0] ?? ""), rest = words.slice(1);
    let i = 0, ask = false;
    while (i < rest.length && (rest[i] ?? "").startsWith("--")) { if (rest[i] === "--ask") ask = true; i += rest[i] === "--behavior" ? 2 : 1; }
    if (!ask && rest[i] !== undefined) out.push({ to, text: unq(rest[i] ?? "") });
  }
  return out;
}
/** A real mission key, not a placeholder in a doc or a test (<project>/<slug>, $p/$s). */
const KEY = /^[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*$/i;
const textOf = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((p: J) => (p?.type === "text" ? String(p.text ?? "") : p?.type === "tool_result" ? textOf(p.content) : "")).join("\n") : "";
const blocksOf = (l: J): J[] => [...(Array.isArray(l?.message?.content) ? l.message.content : []), ...(l?.block ? [l.block] : [])];

/** The messages and the conflicts in transcript lines between since and until (ms), each tool call once. */
export function kindsIn(lines: J[], since = -Infinity, until = Infinity): { sent: Sent[]; shown: Shown[] } {
  const sent: Sent[] = [], shown: Shown[] = [], seen = new Set<string>(), done = new Set<string>(), who = new Set<string>();
  for (const l of lines) {
    const t = Date.parse(l?.timestamp ?? "");
    if (Number.isNaN(t) || t < since || t >= until) continue;
    for (const b of blocksOf(l)) {
      if (b?.type === "tool_use") {
        if (b.id) { if (seen.has(b.id)) continue; seen.add(b.id); }
        if (b.id && (b.name === "Bash" ? /\bmission (who|claim)\b/.test(String(b.input?.command ?? "")) : /mission__(who|claim)$/.test(b.name ?? ""))) who.add(b.id);
        const found = b.name === "Bash" ? sendsIn(String(b.input?.command ?? "")) : /mission__send$/.test(b.name ?? "") && !b.input?.ask ? [{ to: String(b.input?.mission ?? ""), text: String(b.input?.text ?? "") }] : [];
        for (const s of found) if (s.text && KEY.test(s.to) && !/\/_?reporter$/.test(s.to)) sent.push({ at: l.timestamp, ...s, kind: kindOf(s.text) });
      } else if (b?.type === "tool_result" && who.has(b.tool_use_id) && !done.has(b.tool_use_id)) {
        done.add(b.tool_use_id);
        for (const m of textOf(b.content).matchAll(/^(?:[\w./-]+: )?(\S+)\s+conflicts with (\S+?):? [^\n]*\(git merge-tree/gm)) shown.push({ at: l.timestamp, file: m[1] ?? "", with: m[2] ?? "" });
      }
    }
  }
  return { sent, shown };
}

/** Counts by kind; file, ship and permission together are the "name a file or a commit" share of the 589. */
export function sum(sent: Sent[], shown: Shown[]) {
  const by = Object.fromEntries(["permission", "question", "human", "ship", "file", "ops", "other"].map((k) => [k, sent.filter((s) => s.kind === k).length]));
  const fileOrCommit = (by.file ?? 0) + (by.ship ?? 0) + (by.permission ?? 0);
  return { messages: sent.length, by, fileOrCommit, pctFileOrCommit: sent.length ? Math.round((100 * fileOrCommit) / sent.length) : 0,
    conflictsShown: shown.length, conflictsDistinct: new Set(shown.map((s) => s.file + " " + s.with)).size };
}

const filesOf = (p: string): string[] => statSync(p).isDirectory() ? readdirSync(p, { recursive: true }).map(String).filter((f) => f.endsWith(".jsonl")).map((f) => join(p, f)) : [p];

if (import.meta.main) {
  const args = process.argv.slice(2), opt = (k: string) => { const i = args.indexOf(k); return i === -1 ? undefined : args.splice(i, 2)[1]; };
  const since = Date.parse(opt("--since") ?? ""), until = Date.parse(opt("--until") ?? ""), ended = args.includes("--ended");
  if (ended && Number.isNaN(until)) { console.error("msg-kinds: --ended needs --until"); process.exit(2); }
  const paths = args.filter((a) => a !== "--ended").flatMap(filesOf);
  const lines = paths.flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((s) => { try { return s ? [JSON.parse(s)] : []; } catch { return []; } }));
  const { sent, shown } = kindsIn(lines, Number.isNaN(since) ? -Infinity : since, Number.isNaN(until) ? Infinity : until);
  console.log(JSON.stringify({ files: paths.length, ...sum(sent, shown) }));
  if (ended && !(Date.now() >= until)) { console.error("msg-kinds: the window is not over yet"); process.exit(1); }
}
