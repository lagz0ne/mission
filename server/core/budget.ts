// How full the context of a lead is: read from the end of its Claude transcript, so a long session costs no more than a short one.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { agentRecord } from "./ctx.ts";

/** The transcript of a Claude session, or null. */
export function transcriptOf(cfg: Config, sessionId: unknown): string | null {
  const root = join(cfg.claudeHome, "projects");
  let dirs: string[] = [];
  try { dirs = readdirSync(root); } catch { return null; }
  for (const d of dirs) { const f = join(root, d, `${sessionId}.jsonl`); if (existsSync(f)) return f; }
  return null;
}

/** The lines of a file, the last first. */
export function* linesFromEnd(file: string, chunk = 1 << 18): Generator<string> {
  const fd = openSync(file, "r");
  try {
    let pos = fstatSync(fd).size, rest: Buffer = Buffer.alloc(0);
    while (pos > 0) {
      const n = Math.min(chunk, pos); pos -= n;
      const buf = Buffer.alloc(n + rest.length);
      readSync(fd, buf, 0, n, pos); rest.copy(buf, n);
      let end = buf.length;
      for (;;) {
        const i = end > 0 ? buf.lastIndexOf(10, end - 1) : -1;
        if (i === -1) break;
        yield buf.toString("utf8", i + 1, end);
        end = i;
      }
      rest = buf.subarray(0, end);
    }
    yield rest.toString("utf8");
  } finally { closeSync(fd); }
}

/** The tokens in the context at the last answer of the model. */
export function tokensOf(file: string): number {
  for (const l of linesFromEnd(file)) {
    if (!l.includes('"usage"')) continue;
    try {
      const j = JSON.parse(l), u = j.message?.usage;
      if (j.type === "assistant" && u && j.message.model !== "<synthetic>") return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    } catch { /* not a full line of JSON */ }
  }
  return 0;
}

/** The context size of an agent, in tokens; 0 when it cannot be read. */
export function contextTokens(cfg: Config, agentId: string): number {
  try {
    const r = agentRecord(cfg, agentId), f = r && transcriptOf(cfg, r.persistence?.sessionId);
    return f ? tokensOf(f) : 0;
  } catch { return 0; }
}
