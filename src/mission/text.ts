// The text helpers with the meaning the bash CLI got from jq and coreutils, so the output is the same byte for byte.
// A library: pure functions, no state, no input or output. jq counts and cuts a string by code point; glob and sort
// use the locale order.
import { resource } from "@tinkered/core";

/** A column of a table the paseo CLI prints. */
export interface Col { header: string; field: string; width?: number }

/** jq order (by code point; null first, numbers by value). Its own resource: the text helpers sort with it. */
export const order = resource({
  label: "mission.order",
  factory: () => ({
    cmp: (a: unknown, b: unknown): number => {
      if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1;
      if (typeof a === "number" && typeof b === "number") return a - b;
      const x = Array.from(String(a)), y = Array.from(String(b));
      for (let i = 0; i < x.length && i < y.length; i++) { const d = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0); if (d) return d; }
      return x.length - y.length;
    },
  }),
});

export const text = resource({
  label: "mission.text",
  depends: { order },
  factory: ({ order }) => {
    const letters = new Intl.Collator("en-US", { sensitivity: "variant", caseFirst: "lower" }), bare = new Map<string, string>();
    return {
      cps: (s: string): string[] => Array.from(s),
      clen: (s: string): number => { let n = 0; for (const _ of s) n++; return n; },
      /** jq .[a:b] on a string. null stays null. */
      sl: (s: string | null | undefined, a: number, b?: number): string | null => (s == null ? null : Array.from(s).slice(a, b).join("")),
      /** jq string interpolation: null prints as "null". */
      S: (v: unknown): string => (v === null || v === undefined ? "null" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v)),
      /** jq: (x // ""), a text or empty */
      txt: (v: unknown): string => (v == null || v === false ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v)),
      pad: (s: string, n: number): string => { let l = 0; for (const _ of s) l++; return l < n ? s + " ".repeat(n - l) : s; },
      /** printf '%-<n>s' of bash: it counts bytes */
      padBytes: (s: string, n: number): string => { const l = Buffer.byteLength(s); return l < n ? s + " ".repeat(n - l) : s; },
      cut: (s: string, n: number): string => { const c = Array.from(s); return c.length > n ? c.slice(0, n - 1).join("") + "…" : s; },
      rep: (c: string, n: number): string => c.repeat(Math.max(0, n)),
      sortBy: <T>(xs: readonly T[], key: (x: T) => unknown): T[] => xs.map((x, i) => ({ x, i })).sort((a, b) => order.cmp(key(a.x), key(b.x)) || a.i - b.i).map((e) => e.x),
      /** jq group_by: groups in key order, members in input order. */
      groupBy: <T>(xs: readonly T[], key: (x: T) => unknown): T[][] => {
        const out: T[][] = []; let lastKey: unknown;
        const sorted = xs.map((x, i) => ({ x, i, k: key(x) })).sort((a, b) => order.cmp(a.k, b.k) || a.i - b.i);
        for (const { x, k } of sorted) { const g = out[out.length - 1]; if (g && order.cmp(k, lastKey) === 0) g.push(x); else out.push([x]); lastKey = k; }
        return out;
      },
      unique: (xs: readonly string[]): string[] => [...new Set(xs)].sort(order.cmp),
      last: <T>(xs: readonly T[]): T | null => xs[xs.length - 1] ?? null,
      /** How long ago a time was, short: 5m, 3h, 2d; "" for no time or one in the future. */
      askedAgo: (since: string, now: number): string => {
        const ms = now - Date.parse(since);
        if (Number.isNaN(ms) || ms < 0) return "";
        const m = Math.floor(ms / 60000);
        return m < 1 ? "" : m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
      },
      /** The words of a text in lines of at most n signs (code points), as the road wraps an ask. */
      wrapWords: (s: string, n: number): string[] => {
        const out = [""];
        for (const x of s.split(" ").filter((y) => y !== "")) {
          const l = out[out.length - 1] ?? "", ll = Array.from(l).length;
          if (ll === 0) out[out.length - 1] = x; else if (ll + 1 + Array.from(x).length > n) out.push(x); else out[out.length - 1] = l + " " + x;
        }
        return out.filter((y) => y !== "");
      },
      /** jq @tsv read by bash "IFS=<tab> read -r a b c" */
      tsvRead: (fields: readonly unknown[], n: number): string[] => {
        const esc = (v: unknown): string => (v == null ? "" : String(v).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r"));
        const line = fields.map(esc).join("\t").replace(/^\t+|\t+$/g, "");
        const parts = line === "" ? [] : line.split(/\t+/), out: string[] = [];
        for (let i = 0; i < n; i++) out.push(i < n - 1 ? parts[i] ?? "" : parts.slice(i).join("\t"));
        return out;
      },
      /** A rough token count: 4 ASCII signs make one token, each other sign is one (the leg card budget). */
      tokens: (s: string): number => { let a = 0, o = 0; for (const c of s) { if (c.charCodeAt(0) < 128) a++; else o++; } return Math.ceil(a / 4) + o; },
      /** An ISO time as "12-01 04:00". */
      stamp: (iso: string): string => Array.from(iso).slice(5, 16).join("").replace("T", " "),
      /** A text on one line ("a / b" for "a\nb"), cut to n signs. */
      oneLine: (v: unknown, n: number): string => { const s = Array.from((v == null || v === false ? "" : typeof v === "string" ? v : JSON.stringify(v)).replace(/\s*\n\s*/g, " / ")); return s.length > n ? s.slice(0, n - 1).join("") + "…" : s.join(""); },
      /** A text of several lines, the lines after the first set in by 6 spaces. */
      indent: (v: unknown): string => (v == null || v === false ? "" : typeof v === "string" ? v : JSON.stringify(v)).replace(/\n+$/, "").replace(/\n/g, "\n      "),
      /** cut -c1-n */
      cutChars: (s: string, n: number): string => Array.from(s).slice(0, n).join(""),
      /** tail -1 */
      lastLine: (s: string): string => s.split("\n").pop() ?? "",
      /** The order of bash globs and sort in an en_US.UTF-8 locale: letters and digits first (signs do not count), where
       *  an accent and then the case break a tie (lower before upper); then the signs. */
      collate: (a: string, b: string): number => {
        // the letters and digits of a name, kept for the length of a command: a sort asks for each name many times
        let sa = bare.get(a), sb = bare.get(b);
        if (sa === undefined) { sa = a.replace(/[^\p{L}\p{N}]/gu, ""); bare.set(a, sa); }
        if (sb === undefined) { sb = b.replace(/[^\p{L}\p{N}]/gu, ""); bare.set(b, sb); }
        const d = letters.compare(sa, sb);
        if (d !== 0) return d;
        const la = a.toLowerCase(), lb = b.toLowerCase();
        for (let i = 0; i < la.length && i < lb.length; i++) {
          const ca = la[i] ?? "", cb = lb[i] ?? "";
          if (ca === cb) continue;
          // then the signs, in the locale order: a space before - before . before _ before a digit before a letter
          const e = (" -._".indexOf(ca) + 1 || (/[0-9]/.test(ca) ? 5 : 6)) - (" -._".indexOf(cb) + 1 || (/[0-9]/.test(cb) ? 5 : 6));
          return e !== 0 ? e : ca < cb ? -1 : 1;
        }
        return la.length - lb.length;
      },
      /** The order in which bash lists the keys of an associative array: by FNV-1 hash bucket (1024 buckets); in one
       *  bucket, the key put in last comes first. */
      bashKeys: (keys: readonly string[]): string[] => {
        return keys.map((k, i) => { let h = 2166136261; for (const b of Buffer.from(k)) h = (Math.imul(h, 16777619) ^ b) >>> 0; return { k, i, b: h & 1023 }; }).sort((x, y) => x.b - y.b || y.i - x.i).map((x) => x.k);
      },
      /** date -u +%FT%TZ */
      iso: (ms: number): string => new Date(ms).toISOString().slice(0, 19) + "Z",
      /** date -u '+%m-%d %H:%M' */
      mdhm: (ms: number): string => { const s = new Date(ms).toISOString(); return `${s.slice(5, 10)} ${s.slice(11, 16)}`; },
      /** jq fromdate: seconds; only the form 2026-11-29T06:00:00Z. */
      fromdate: (v: unknown): number => {
        if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)) throw new Error(`date "${typeof v === "string" ? v : JSON.stringify(v) ?? "null"}" does not match format "%Y-%m-%dT%H:%M:%SZ"`);
        return Date.parse(v) / 1000;
      },
      /** A head line and one row, as the paseo CLI prints a table: each cell as wide as its head, its value or its least width. */
      table: (cols: readonly Col[], row: Record<string, unknown>): string => {
        const cells = cols.map((c) => String(row[c.field] ?? ""));
        const w = cols.map((c, i) => Math.max(c.header.length, (cells[i] ?? "").length, c.width ?? 0));
        return cols.map((c, i) => c.header.padEnd(w[i] ?? 0)).join("  ") + "\n" + cells.map((x, i) => x.padEnd(w[i] ?? 0)).join("  ");
      },
      /** A value of an object, or undefined: a ledger line or a record read from JSON. */
      get: (o: unknown, k: string): unknown => (o !== null && typeof o === "object" ? Object.getOwnPropertyDescriptor(o, k)?.value : undefined),
      /** An object read from JSON, or an empty one. */
      obj: (v: unknown): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        if (v !== null && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) out[k] = x;
        return out;
      },
      str: (v: unknown): string => (typeof v === "string" ? v : ""),
    };
  },
});

export const TABLES = {
  SEND: [{ header: "AGENT ID", field: "agentId", width: 12 }, { header: "STATUS", field: "status", width: 12 }, { header: "MESSAGE", field: "message", width: 40 }],
  ARCHIVE: [{ header: "AGENT ID", field: "agentId" }, { header: "STATUS", field: "status" }, { header: "ARCHIVED AT", field: "archivedAt" }],
  WS_ARCHIVE: [{ header: "WORKSPACE ID", field: "workspaceId", width: 20 }, { header: "STATUS", field: "status", width: 10 }, { header: "ARCHIVED AT", field: "archivedAt", width: 26 }],
  SCHEDULE: [{ header: "ID", field: "id", width: 10 }, { header: "NAME", field: "name", width: 20 }, { header: "CADENCE", field: "cadence", width: 20 },
    { header: "TARGET", field: "target", width: 20 }, { header: "STATUS", field: "status", width: 12 }, { header: "NEXT RUN", field: "nextRunAt", width: 24 }],
} satisfies Record<string, Col[]>;
