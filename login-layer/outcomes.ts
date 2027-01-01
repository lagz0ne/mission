// How each request of a known profile ended. No key, body, header or word of the provider comes in here.
import { closeSync, constants, openSync, readdirSync, readFileSync, rmSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

/* outcomes-<UTC day>.jsonl, one file for each day. A request that goes to the proxy has two rows with one id, both in the
 * file of the day it was let in: who asked and which login serves it, then how it ended. One that is refused here has a
 * single row. A request with no end is still open, or its layer died: the next layer says "unknown" for it.
 * Each row starts with a newline of its own, so half a row of a full disk or a crash never damages the next one. */
export type Asked = { profile: string; login: string; project: string; mission: string; role: string; model?: string };
export type Outcome = "completed" | "failed" | "incomplete" | "cancelled" | "unknown" | "rejected";
export type Ending = { outcome: Outcome; reason?: string; status?: number };
export type Outcomes = Asked & { id: string; time: string; forwarded: boolean; end?: string } & Partial<Ending>;

const DAY = 86_400_000,
  KEPT = 7 * DAY;
const named = /^outcomes-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const now = () => new Date().toISOString();

function add(path: string, row: object, fresh = false) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | (fresh ? constants.O_CREAT : 0), 0o600);
  try {
    const line = Buffer.from("\n" + JSON.stringify(row));
    if (writeSync(fd, line) !== line.length) throw Error("The row is cut.");
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* The write tells whether the row is there. To take a whole one for lost would refuse its request or write it twice. */
    }
  }
}
const ends = ["completed", "failed", "cancelled", "incomplete", "unknown"] as const;
const isName = (s: unknown) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const isEnd = (outcome: unknown) => (ends as readonly unknown[]).includes(outcome);
/** Whether a request can be counted and named. */
const isWhole = (r: Outcomes) =>
  typeof r.time === "string" && !Number.isNaN(Date.parse(r.time)) &&
  [r.profile, r.project, r.mission, r.role].every(isName) && (r.login === "" || isName(r.login)) &&
  (r.forwarded === true ? r.outcome === undefined || isEnd(r.outcome) : r.forwarded === false && r.outcome === "rejected");
/** The requests of one file, each once. The first end counts. Also how many rows say nothing that can be used, and
 * whether the last one is cut or still being written. */
function requests(path: string) {
  const all = new Map<string, Outcomes>(),
    lines = readFileSync(path, "utf8").split("\n");
  let damaged = 0,
    torn = false;
  for (const [i, line] of lines.entries()) {
    // Each row brings the line break before it.
    if (!i && !line) continue;
    let row: Outcomes | null;
    try {
      row = JSON.parse(line);
    } catch {
      if (i === lines.length - 1) torn = true;
      else damaged++;
      continue;
    }
    const known = row && all.get(row.id);
    if (row?.id && !known && row.time) all.set(row.id, row);
    else if (row && known && isEnd(row.outcome)) {
      const { end, outcome, reason, status } = row;
      if (!known.outcome) all.set(row.id, { ...known, end, outcome, reason, status });
    } else damaged++;
  }
  return { all: [...all.values()], damaged, torn };
}
const files = (d: string) => readdirSync(d).filter((f) => named.test(f)).sort();
/** Every request that was let in or refused since this moment, and is still kept. */
export const outcomes = (d: string, since = 0) =>
  files(d)
    .flatMap((f) => requests(join(d, f)).all)
    .filter((r) => Date.parse(r.time) >= since);

export const periods = { "24h": { ms: DAY, words: "24 hours" }, "7d": { ms: KEPT, words: "7 days" } };
const shown = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const many = (n: number, one: string) => n + " " + one + (n === 1 ? "" : "s");
function table(head: string[], rows: (string | number)[][]) {
  const all = [head, ...rows].map((r) => r.map(String)),
    widths = head.map((_, i) => Math.max(...all.map((r) => r[i]!.length)));
  // Names to the left, numbers to the right.
  return all.map((r) => r.map((s, i) => (typeof rows[0]![i] === "number" ? s.padStart(widths[i]!) : s.padEnd(widths[i]!))).join("  ")).join("\n");
}
/** What the operator sees: the requests that were let in or refused in this period up to now. It only reads, so it works
 * with and without a layer. What it cannot count it says. */
export function stats(d: string, period: keyof typeof periods) {
  const read = files(d).map((file) => {
    try {
      const { all, damaged, torn } = requests(join(d, file)),
        whole = all.filter(isWhole);
      return { file, all: whole, damaged: damaged + all.length - whole.length, torn };
    } catch (error) {
      return { file, all: [], damaged: 0, torn: false, error: (error as NodeJS.ErrnoException).code ?? "unknown error" };
    }
  });
  // After the reading, so that a request that came in meanwhile is not taken for one of the future.
  const { ms, words } = periods[period],
    now = Date.now(),
    since = now - ms,
    all = read.flatMap((f) => f.all).map((r) => ({ ...r, at: Date.parse(r.time) })),
    asked = all.filter((r) => r.at >= since && r.at <= now),
    later = all.filter((r) => r.at > now).length;
  const out = ["Requests from " + shown(since) + " to " + shown(now) + " UTC, the past " + words + "."];
  const begin = all.reduce((least, r) => Math.min(least, r.at), Infinity);
  if (!read.length) out.push("There are no records.");
  // Whether the kit is that young or had no requests, nobody knows: the days before the period are gone or go soon.
  // An earlier row can stand in a file that cannot be read or has a damaged row, also in the file of the first record's
  // day. Then nobody knows which record is the first. A row that is not whole is the last one of its file: later.
  else if (
    begin > since &&
    begin <= now &&
    !read.some(({ file, error, damaged, torn }) => {
      const day = Date.parse(named.exec(file)![1]!);
      return ((error || damaged) && day <= begin) || (torn && day + DAY <= begin);
    })
  )
    out.push("The first record is of " + shown(begin) + " UTC. For the time before it there is none: no request, or no records yet.");
  for (const { file, damaged, torn, error } of read) {
    // Each row is in the file of its own day. So a file from before the period has nothing to miss here.
    if (Date.parse(named.exec(file)![1]!) + DAY <= since) continue;
    if (error) out.push("NOT COUNTED: " + file + " cannot be read (" + error + ").");
    if (damaged) out.push("NOT COUNTED: " + many(damaged, "damaged row") + " in " + file + ". A request can be missing, or stand under OPEN.");
    if (torn) out.push("NOT COUNTED: the last row of " + file + " is not whole. It is being written, or was cut.");
  }
  if (later) out.push("NOT COUNTED: " + many(later, "request") + " with a time after now. The clock was set back.");
  if (!asked.length) return [...out, "", "No requests are recorded in this period."].join("\n");

  const counted = [...ends, "open", "rejected"] as const;
  const by = (head: string[], names: (r: Outcomes) => string[]) => {
    const groups = new Map<string, Outcomes[]>();
    for (const r of asked) {
      const key = names(r).join("\n");
      if (!groups.get(key)?.push(r)) groups.set(key, [r]);
    }
    const rows = [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, rs]) => [
      ...key.split("\n"),
      rs.filter((r) => r.forwarded).length,
      ...counted.map((what) => rs.filter((r) => (r.outcome ?? "open") === what).length),
    ]);
    return ["", table([...head, "FORWARDED", ...counted.map((w) => w.toUpperCase())], rows)];
  };
  const account = (r: Outcomes) => r.login || "-";
  out.push(...by(["ACCOUNT"], (r) => [account(r)]));
  out.push(...by(["PROFILE", "ACCOUNT", "ASSIGNMENT"], (r) => [r.profile, account(r), r.project + "/" + r.mission + " " + r.role]));
  out.push("", "FORWARDED went to the proxy and is the sum of the next six. REJECTED was refused by the layer and is not in it.");
  if (asked.some((r) => !r.login)) out.push("ACCOUNT - means that the profile had no account then.");
  if (asked.some((r) => !r.outcome)) out.push("OPEN has no end yet: the request still runs, or the layer stopped before its end.");
  return out.join("\n");
}

/** The records of one layer. Make it when no other layer runs on this kit. */
export function recorder(d: string) {
  // Ends that could not be written yet. Each has its first row on the disk.
  let late: { path: string; row: object }[] = [];
  const lost = () => console.error("outcome-not-saved");
  let day = "";
  const today = () => {
    const time = now();
    if (time.slice(0, 10) !== day) {
      day = time.slice(0, 10);
      clean();
    }
    return { time, path: join(d, "outcomes-" + day + ".jsonl") };
  };
  /** A day goes once its last moment is more than 7 days ago. */
  function clean() {
    try {
      for (const f of files(d)) if (Date.parse(named.exec(f)![1]!) + DAY + KEPT <= Date.now()) rmSync(join(d, f), { force: true });
    } catch {
      console.error("old-outcomes-not-removed");
    }
  }
  function flush() {
    late = late.filter(({ path, row }) => {
      try {
        add(path, row);
        return false;
      } catch (error) {
        // Without the file its day is gone, and the request with it.
        return (error as NodeJS.ErrnoException).code !== "ENOENT";
      }
    });
  }
  today();
  try {
    for (const f of files(d))
      for (const { id, outcome } of requests(join(d, f)).all)
        if (!outcome) add(join(d, f), { id, end: now(), outcome: "unknown", reason: "layer-stopped" });
  } catch {
    console.error("open-outcomes-not-closed");
  }
  return {
    /** Refused here: nothing went to the proxy. */
    reject(asked: Asked, reason: string) {
      try {
        const { time, path } = today();
        flush();
        add(path, { id: randomUUID(), time, ...asked, forwarded: false, outcome: "rejected", reason }, true);
      } catch {
        lost();
      }
    },
    /** Before a request goes to the proxy. An error means that it has no record, so it must not go. Gives what writes its
     * end: the first call counts, and it never throws. */
    forward(asked: Asked) {
      const { time, path } = today(),
        id = randomUUID();
      flush();
      add(path, { id, time, ...asked, forwarded: true }, true);
      let open = true;
      return (outcome: Outcome, reason?: string, status?: number) => {
        if (!open) return;
        open = false;
        late.push({ path, row: { id, end: now(), outcome, reason, status } });
        flush();
        if (late.length) lost();
      };
    },
  };
}
