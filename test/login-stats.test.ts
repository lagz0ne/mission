// control stats: what the operator reads from the records of the requests. test/login-proxy.test.ts has the counts of a run
// through the real proxy.
import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grant, setRoute, setup } from "../login-layer/layer.ts";
import { type Outcome, recorder, stats } from "../login-layer/outcomes.ts";

setDefaultTimeout(30000);
const undo: (() => unknown)[] = [];
afterEach(() => {
  setSystemTime();
  for (const f of undo.splice(0).reverse()) f();
});
const json = JSON.stringify,
  HOUR = 3_600_000,
  DAY = 24 * HOUR,
  // Not at noon, so a period begins in the middle of a day.
  NOW = Date.parse("2026-12-20T09:30:00.000Z"),
  iso = (at: number) => new Date(at).toISOString(),
  name = (at: number) => "outcomes-" + iso(at).slice(0, 10) + ".jsonl";
type Who = { profile?: string; login?: string; project?: string; mission?: string; role?: string };

/** An empty kit folder, and what writes rows as the layer does. The clock stands at NOW. */
function world() {
  const d = mkdtempSync(join(tmpdir(), "stats-"));
  undo.push(() => rmSync(d, { recursive: true, force: true }));
  setSystemTime(NOW);
  let n = 0;
  const add = (at: number, line: string) => {
    const path = join(d, name(at));
    writeFileSync(path, (existsSync(path) ? readFileSync(path, "utf8") : "") + "\n" + line);
  };
  const row = (at: number, more: object = {}) => json({ id: "r" + ++n, time: iso(at), profile: "p1", login: "a", project: "toy", mission: "one", role: "doer", model: "secret-model", forwarded: true, ...more });
  /** One request, let in at this moment. */
  const put = (at: number, outcome?: Outcome, who: Who = {}) => {
    if (outcome === "rejected") return add(at, row(at, { ...who, forwarded: false, outcome, reason: "no-route" }));
    add(at, row(at, who));
    if (outcome) add(at, json({ id: "r" + n, end: iso(at + 1000), outcome, reason: "some-reason", status: 200 }));
  };
  /** The lines before the tables, and the two tables by their names, without the zeros. */
  const read = (period: "24h" | "7d" = "24h") => {
    const text = stats(d, period),
      [head, ...parts] = text.split("\n\n"),
      tables = parts.filter((p) => /^(ACCOUNT|PROFILE) /.test(p)).map((p) => {
        const [titles, ...rows] = p.split("\n").map((l) => l.trim().split(/ {2,}/)),
          names = titles!.filter((t) => ["PROFILE", "ACCOUNT", "ASSIGNMENT"].includes(t)).length;
        return Object.fromEntries(
          rows.map((r) => [
            r.slice(0, names).join(" | "),
            Object.fromEntries(titles!.slice(names).flatMap((t, i) => (r[names + i] === "0" ? [] : [[t.toLowerCase(), Number(r[names + i])]]))) as Record<string, number>,
          ]),
        );
      });
    return { text, head: head!.split("\n"), accounts: tables[0] ?? {}, profiles: tables[1] ?? {} };
  };
  return { d, add, row, put, read };
}

test("stats: a success, a rate limit, a failed stream and a local denial are three forwarded, two failed, one rejected", () => {
  const w = world();
  for (const o of ["completed", "failed", "failed", "rejected"] as const) w.put(NOW - HOUR, o);
  const counts = { forwarded: 3, completed: 1, failed: 2, rejected: 1 };
  const { accounts, profiles } = w.read();
  expect(accounts).toEqual({ a: counts });
  expect(profiles).toEqual({ "p1 | a | toy/one doer": counts });
});

test("stats: cancelled, incomplete, unknown and open stand apart, and forwarded is the sum of the six", () => {
  const w = world(),
    ends: (Outcome | undefined)[] = ["completed", "failed", "cancelled", "incomplete", "unknown", undefined];
  ends.forEach((o, i) => {
    for (let n = 0; n <= i; n++) w.put(NOW - HOUR, o);
  });
  const { text, accounts } = w.read();
  expect(accounts).toEqual({ a: { forwarded: 21, completed: 1, failed: 2, cancelled: 3, incomplete: 4, unknown: 5, open: 6 } });
  expect(text).toContain("OPEN has no end yet");
  expect(text).not.toMatch(/capacity|left|remain/i);
});

test("stats: the whole text", () => {
  const w = world();
  w.put(NOW - 30 * HOUR, "completed");
  w.put(NOW - HOUR, "completed");
  w.put(NOW - HOUR, "failed", { login: "second-login", mission: "two" });
  w.put(NOW, "rejected", { login: "" });
  expect(stats(w.d, "24h").replace(/ +$/gm, "")).toBe(`Requests from 2026-12-19 09:30:00 to 2026-12-20 09:30:00 UTC, the past 24 hours.

ACCOUNT       FORWARDED  COMPLETED  FAILED  CANCELLED  INCOMPLETE  UNKNOWN  OPEN  REJECTED
-                     0          0       0          0           0        0     0         1
a                     1          1       0          0           0        0     0         0
second-login          1          0       1          0           0        0     0         0

PROFILE  ACCOUNT       ASSIGNMENT    FORWARDED  COMPLETED  FAILED  CANCELLED  INCOMPLETE  UNKNOWN  OPEN  REJECTED
p1       -             toy/one doer          0          0       0          0           0        0     0         1
p1       a             toy/one doer          1          1       0          0           0        0     0         0
p1       second-login  toy/two doer          1          0       1          0           0        0     0         0

FORWARDED went to the proxy and is the sum of the next six. REJECTED was refused by the layer and is not in it.
ACCOUNT - means that the profile had no account then.`);
});

test("stats: a period begins exactly 24 hours or 7 days ago, by the time of the request and not by its file", () => {
  const w = world();
  // The day of NOW began 9.5 hours ago.
  for (const at of [0, -9.5 * HOUR, -9.5 * HOUR - 1, -DAY, -DAY - 1, -7 * DAY, -7 * DAY - 1]) w.put(NOW + at, "completed");
  expect(w.read("24h").accounts).toEqual({ a: { forwarded: 4, completed: 4 } });
  expect(w.read("7d").accounts).toEqual({ a: { forwarded: 6, completed: 6 } });
  // Now it is midnight, to the ms.
  const m = world();
  for (const at of ["2026-12-18T23:59:59.999Z", "2026-12-19T00:00:00.000Z", "2026-12-19T23:59:59.999Z", "2026-12-20T00:00:00.000Z"]) m.put(Date.parse(at), "failed");
  setSystemTime(Date.parse("2026-12-20T00:00:00.000Z"));
  expect(m.read("24h").accounts).toEqual({ a: { forwarded: 3, failed: 3 } });
});

test("stats: a request counts when it was let in, also when it ends on the next day", () => {
  const w = world(),
    began = Date.parse("2026-12-19T23:59:59.000Z");
  setSystemTime(began);
  const ended = recorder(w.d).forward({ profile: "p1", login: "a", project: "toy", mission: "one", role: "doer", model: "m" });
  setSystemTime(began + 2 * HOUR);
  ended("completed", undefined, 200);
  setSystemTime(began + DAY);
  expect(w.read().accounts).toEqual({ a: { forwarded: 1, completed: 1 } });
  setSystemTime(began + DAY + 1);
  expect(w.read().accounts).toEqual({});
  expect(w.read("7d").accounts).toEqual({ a: { forwarded: 1, completed: 1 } });
});

test("stats: after a reassignment each request stays with its login, and a name used again for another mission has a row of its own", () => {
  const w = world();
  w.put(NOW - 3 * HOUR, "completed");
  w.put(NOW - 2 * HOUR, "failed", { login: "b" });
  w.put(NOW - HOUR, "completed", { login: "b", mission: "two" });
  w.put(NOW - HOUR, "cancelled", { login: "b", mission: "two", role: "reviewer" });
  w.put(NOW - HOUR, "completed", { profile: "p2", login: "b" });
  const { accounts, profiles } = w.read();
  expect(accounts).toEqual({ a: { forwarded: 1, completed: 1 }, b: { forwarded: 4, completed: 2, failed: 1, cancelled: 1 } });
  expect(profiles).toEqual({
    "p1 | a | toy/one doer": { forwarded: 1, completed: 1 },
    "p1 | b | toy/one doer": { forwarded: 1, failed: 1 },
    "p1 | b | toy/two doer": { forwarded: 1, completed: 1 },
    "p1 | b | toy/two reviewer": { forwarded: 1, cancelled: 1 },
    "p2 | b | toy/one doer": { forwarded: 1, completed: 1 },
  });
});

test("stats: it says when the first record is inside the period, and when there are none", () => {
  const w = world();
  expect(w.read().head.slice(1)).toEqual(["There are no records."]);
  w.put(NOW - 30 * HOUR, "completed");
  expect(w.read("24h").head).toHaveLength(1);
  expect(w.read("24h").text).toContain("No requests are recorded in this period.");
  expect(w.read("7d").head).toEqual([
    "Requests from 2026-12-13 09:30:00 to 2026-12-20 09:30:00 UTC, the past 7 days.",
    "The first record is of 2026-12-19 03:30:00 UTC. For the time before it there is none: no request, or no records yet.",
  ]);
  // One ms before the period is as long as the records, and at that moment.
  setSystemTime(NOW - 30 * HOUR + DAY - 1);
  expect(w.read("24h").head[1]).toContain("The first record is of 2026-12-19 03:30:00 UTC.");
  setSystemTime(NOW - 30 * HOUR + DAY);
  expect(w.read("24h").head).toHaveLength(1);
});

test("stats: it does not say there is no earlier record while an earlier row can be one it cannot read", () => {
  const w = world(),
    first = "The first record is of 2026-12-19 03:30:00 UTC. For the time before it there is none: no request, or no records yet.";
  w.put(NOW - 30 * HOUR, "completed");
  expect(w.read("7d").head.slice(1)).toEqual([first]);
  // A damaged row in the file of the first record's day, or a whole earlier day of which only a torn row is left.
  for (const [at, line, said] of [
    [NOW - 30 * HOUR, "null", "NOT COUNTED: 1 damaged row in " + name(NOW - 30 * HOUR) + ". A request can be missing, or stand under OPEN."],
    [NOW - 2 * DAY, '{"id":', "NOT COUNTED: the last row of " + name(NOW - 2 * DAY) + " is not whole. It is being written, or was cut."],
  ] as const) {
    const path = join(w.d, name(at)),
      was = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (line === "null") w.add(at, line);
    else writeFileSync(path, line);
    expect(w.read("7d").head.slice(1)).toEqual([said]);
    if (was === null) rmSync(path);
    else writeFileSync(path, was);
  }
  // A damaged row of a later day says nothing about what came before the first record.
  w.add(NOW - HOUR, "null");
  expect(w.read("7d").head[1]).toBe(first);
});

test("stats: a kit that has all 7 days does not say that they cover less", () => {
  const w = world(),
    today = Date.parse("2026-12-20T00:00:00.000Z"),
    who = { profile: "p1", login: "a", project: "toy", mission: "one", role: "doer", model: "m" };
  setSystemTime(today - 30 * DAY);
  const r = recorder(w.d);
  // 7 days ago the first request came at 11:00, today at 08:00. That one removes the file of 8 days ago.
  for (let k = 30; k >= 0; k--) {
    setSystemTime(today - k * DAY + (k === 7 ? 11 : k ? 9 : 8) * HOUR);
    r.forward(who)("completed", undefined, 200);
  }
  setSystemTime(today + 8.5 * HOUR);
  const { head, accounts } = w.read("7d");
  expect(accounts).toEqual({ a: { forwarded: 8, completed: 8 } });
  expect(head.slice(1)).toEqual(["The first record is of 2026-12-13 11:00:00 UTC. For the time before it there is none: no request, or no records yet."]);
});

test("stats: a forwarded row that begins with an outcome that is none is not counted", () => {
  const w = world(),
    odd = ["", 0, false, null];
  w.put(NOW - 30 * HOUR, "completed");
  w.put(NOW - HOUR, "completed");
  for (const outcome of odd) w.add(NOW - HOUR, w.row(NOW - HOUR, { outcome }));
  w.put(NOW - HOUR);
  const { head, accounts } = w.read();
  expect(head.slice(1)).toEqual(["NOT COUNTED: 4 damaged rows in outcomes-2026-12-20.jsonl. A request can be missing, or stand under OPEN."]);
  expect(accounts).toEqual({ a: { forwarded: 2, completed: 1, open: 1 } });
});

test("stats: an end that comes twice counts once, and the first one counts", () => {
  const w = world();
  w.put(NOW - 30 * HOUR, "completed");
  w.put(NOW - HOUR, "completed");
  w.add(NOW - HOUR, json({ id: "r2", end: iso(NOW), outcome: "completed" }));
  w.add(NOW - HOUR, json({ id: "r2", end: iso(NOW), outcome: "unknown", reason: "layer-stopped" }));
  expect(w.read().accounts).toEqual({ a: { forwarded: 1, completed: 1 } });
  expect(w.read().head).toHaveLength(1);
});

test("stats: a damaged row is said with its file, and what stands before and after it counts", () => {
  const w = world(),
    at = NOW - HOUR;
  w.put(NOW - 30 * HOUR, "completed");
  w.put(at, "completed");
  for (const line of [
    '{"id":"x","time":"2026-12',
    "null",
    "17",
    "",
    json({ id: "lost", end: iso(at), outcome: "completed" }),
    w.row(at, { time: "yesterday" }),
    w.row(at, { profile: "Bearer secret\x1b[2J" }),
    w.row(at, { login: undefined }),
    w.row(at, { forwarded: "yes" }),
    w.row(at, { forwarded: false }),
    // Its end says something that nobody knows, so it has none.
    w.row(at, { id: "odd" }),
    json({ id: "odd", end: iso(at), outcome: "great" }),
  ])
    w.add(at, line);
  w.put(at, "failed");
  const { text, head, accounts } = w.read();
  expect(head.slice(1)).toEqual(["NOT COUNTED: 11 damaged rows in outcomes-2026-12-20.jsonl. A request can be missing, or stand under OPEN."]);
  expect(accounts).toEqual({ a: { forwarded: 3, completed: 1, failed: 1, open: 1 } });
  for (const s of ["secret", "Bearer", "\x1b", "yesterday"]) expect(text).not.toContain(s);
});

test("stats: a last row that is not whole is said, for a first row and for an end", () => {
  const w = world(),
    path = join(w.d, name(NOW));
  w.put(NOW - 30 * HOUR, "completed");
  w.put(NOW - HOUR, "completed");
  w.put(NOW - HOUR, "completed");
  const whole = readFileSync(path, "utf8"),
    said = "NOT COUNTED: the last row of outcomes-2026-12-20.jsonl is not whole. It is being written, or was cut.",
    now = () => [w.read().head.slice(1), w.read().accounts];
  writeFileSync(path, whole.slice(0, -5));
  expect(now()).toEqual([[said], { a: { forwarded: 2, completed: 1, open: 1 } }]);
  writeFileSync(path, whole.slice(0, whole.lastIndexOf('{"id":"r3","time"') + 20));
  expect(now()).toEqual([[said], { a: { forwarded: 1, completed: 1 } }]);
  writeFileSync(path, whole);
  expect(now()).toEqual([[], { a: { forwarded: 2, completed: 2 } }]);
});

test("stats: a file that cannot be read is said, and one from before the period is not", () => {
  const w = world(),
    [old, today] = [join(w.d, name(NOW - 3 * DAY)), join(w.d, name(NOW))];
  w.put(NOW - 3 * DAY, "completed");
  w.put(NOW - DAY + HOUR, "failed");
  w.put(NOW, "completed");
  chmodSync(today, 0);
  expect(w.read().head.slice(1)).toEqual(["NOT COUNTED: outcomes-2026-12-20.jsonl cannot be read (EACCES)."]);
  expect(w.read().accounts).toEqual({ a: { forwarded: 1, failed: 1 } });
  chmodSync(today, 0o600);
  rmSync(old);
  mkdirSync(old);
  expect(w.read().head).toHaveLength(1);
  // It is the first one, so nobody knows when the records begin.
  expect(w.read("7d").head.slice(1)).toEqual(["NOT COUNTED: outcomes-2026-12-17.jsonl cannot be read (EISDIR)."]);
  expect(w.read("7d").accounts).toEqual({ a: { forwarded: 2, completed: 1, failed: 1 } });
});

test("stats: a request with a time after now is said and not counted", () => {
  const w = world();
  for (const at of [-30 * HOUR, 0, 1]) w.put(NOW + at, "completed");
  expect(w.read().head.slice(1)).toEqual(["NOT COUNTED: 1 request with a time after now. The clock was set back."]);
  expect(w.read().accounts).toEqual({ a: { forwarded: 1, completed: 1 } });
});

/** The kit as prepare.sh leaves it, without the proxy. The clock is the real one. */
function kit() {
  const w = world();
  setSystemTime();
  setup(w.d, [{ name: "a", provider: "codex" }]);
  for (const f of ["kit.ts", "layer.ts", "outcomes.ts", "common.ts", "control", "certificates.sh"]) copyFileSync(join(import.meta.dir, "../login-layer", f), join(w.d, f));
  execFileSync("bash", [join(w.d, "certificates.sh")], { stdio: "pipe" });
  symlinkSync(process.execPath, join(w.d, "bun"));
  const control = async (...args: string[]) => {
    const child = Bun.spawn([join(w.d, "control"), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, out, err: err.trim() };
  };
  return { ...w, control };
}

test("control stats: it takes 24h or 7d, needs no layer, changes nothing and shows nothing that opens anything", async () => {
  const w = kit(),
    t = Date.now();
  setRoute(w.d, "p1", { project: "toy", mission: "one", role: "doer", login: "a", models: ["gpt-5.4"] });
  const { ticket } = grant(w.d, "p1");
  w.put(t - HOUR, "completed");
  w.put(t - 2 * DAY, "failed");
  // Half a row stays as it is too.
  w.add(t - 2 * DAY, '{"id":');
  const all = () =>
      readdirSync(w.d, { recursive: true, encoding: "utf8" }).sort().map((f) => {
        const s = statSync(join(w.d, f));
        return [f, s.mode, s.mtimeMs, s.isFile() && f !== "bun" ? readFileSync(join(w.d, f), "utf8") : ""];
      }),
    before = all();
  const said = [await w.control("stats"), await w.control("stats", "24h"), await w.control("stats", "7d")];
  for (const r of said) expect([r.code, r.err]).toEqual([0, ""]);
  expect(said.map((r) => /^a +(\d+) +(\d+) +(\d+) /m.exec(r.out)!.slice(1).map(Number))).toEqual([[1, 1, 0], [1, 1, 0], [2, 1, 1]]);
  expect(said.map((r) => /the past (.+)\./.exec(r.out)![1])).toEqual(["24 hours", "24 hours", "7 days"]);
  for (const args of [["1h"], ["24h", "x"], ["constructor"], ["--help"]])
    expect(await w.control("stats", ...args)).toEqual({ code: 1, out: "", err: "Expected stats, stats 24h or stats 7d." });
  expect(all()).toEqual(before);
  for (const s of [ticket, ticket.split(".")[1]!, readFileSync(join(w.d, "internal"), "utf8"), readFileSync(join(w.d, "management"), "utf8"), "secret-model", "some-reason"])
    expect(said[2]!.out).not.toContain(s);
});

test("control stats: it reads while a layer writes, and every request is there in the end", async () => {
  const w = kit(),
    N = 3000,
    code = `const { recorder } = await import(${json(join(import.meta.dir, "../login-layer/outcomes.ts"))});
const r = recorder(${json(w.d)}), who = { profile: "p1", login: "a", project: "toy", mission: "one", role: "doer", model: "m" };
console.log("on");
for (let i = 0; i < ${N}; i++) { r.forward(who)("completed", undefined, 200); if (i % 20 === 0) await Bun.sleep(1); }`,
    writer = Bun.spawn([process.execPath, "--no-env-file", "-e", code], { stdout: "pipe", stderr: "ignore" });
  undo.push(() => writer.kill(9));
  await writer.stdout.getReader().read();
  const seen: number[] = [];
  let over = false;
  void writer.exited.then(() => (over = true));
  while (!over) {
    const { accounts, head } = w.read(),
      a = accounts.a ?? {};
    // Rows are whole, or the last one is not. None is damaged.
    expect(head.filter((l) => l.includes("damaged"))).toEqual([]);
    expect((a.open ?? 0) <= 1).toBe(true);
    seen.push(a.forwarded ?? 0);
    await Bun.sleep(5);
  }
  expect(await writer.exited).toBe(0);
  expect(seen).toEqual(seen.toSorted((x, y) => x - y));
  expect(new Set(seen).size).toBeGreaterThan(2);
  expect(w.read("7d").accounts).toEqual({ a: { forwarded: N, completed: N } });
  expect((await w.control("stats")).out).toMatch(new RegExp("^a +" + N + " +" + N + " ", "m"));
});
