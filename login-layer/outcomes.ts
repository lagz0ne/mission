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
/** The requests of one file, each once. The first end counts. */
function requests(path: string) {
  const all = new Map<string, Outcomes>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    let row: Outcomes | undefined;
    try {
      row = JSON.parse(line);
    } catch {
      /* Empty, or cut. */
    }
    if (!row?.id) continue;
    const known = all.get(row.id);
    if (!known) {
      if (row.time) all.set(row.id, row);
    } else if (!known.outcome) all.set(row.id, { ...known, ...row });
  }
  return [...all.values()];
}
const files = (d: string) => readdirSync(d).filter((f) => named.test(f)).sort();
/** Every request that was let in or refused since this moment, and is still kept. */
export const outcomes = (d: string, since = 0) =>
  files(d)
    .flatMap((f) => requests(join(d, f)))
    .filter((r) => Date.parse(r.time) >= since);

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
      for (const { id, outcome } of requests(join(d, f)))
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
