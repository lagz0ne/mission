// Work goes on by itself when a stated usage limit ends (mission/mediator-2, leg limit-resume, 12-31). On 12-31 a doer and its
// reviewer stopped at 01:38 on a limit that said "resets 3:40am (UTC)". Paseo closed both after an idle hour, and nobody told
// them to go on at 03:40. Until then their lead got the same recovery message three times, once for each leg.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { accountMemory, memoryFile } from "../server/account-memory.ts";
import { resting } from "../server/doer-heal.ts";
import { moveFiles } from "../server/interrupt.ts";
import { keepMail } from "../server/mediator.ts";
import { keepAccounts } from "../server/rotation.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const LEAD = "aaaaaaaa-1111-4111-8111-111111111111", DOER = "bbbbbbbb-1111-4111-8111-111111111111", READER = "cccccccc-1111-4111-8111-111111111111";
const ME = "paseo-aaaaaaa", HIS = "paseo-bbbbbbb";
const LIMIT = "You've hit your 5-hour limit · resets 3:40am (UTC)", SHA = "82f329ba", MIN = 60_000;
const day = (time: string, d = 31): number => Date.parse("2026-12-" + d + "T" + time + "Z");
type Row = Record<string, unknown>;

/** The mission as it stood at 01:38: a lead with room elsewhere, a doer on a leg, a reviewer with a leg to check, both cut by the limit of one account. */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "limit-resume-")), box = { now: day("01:39:00") }, file = join(dir, "p/m.jsonl");
  roots.push(dir);
  for (const d of ["p", "lead", "doer", "reader"]) mkdirSync(join(dir, d));
  const iso = (t = box.now) => new Date(t).toISOString().slice(0, 19) + "Z";
  const put = (...rows: Row[]) => { for (const r of rows) appendFileSync(file, JSON.stringify({ t: iso(), ...r }) + "\n"); };
  const step = (text: string, by = "paseo-aaaaaaa") => put({ kind: "step", stream: "-", by, text });
  const leg = (name: string, state: string, review: string, text: string, more: Row = {}) =>
    put({ kind: "leg", leg: name, state, review, text, by: "paseo-bbbbbbb", ...(state === "now" || state === "cut" ? { worker: DOER, owner: "paseo-bbbbbbb" } : {}), ...more });
  const agent = (id: string, role: string, at: string): PortAgent => ({ id, title: null, status: "error", busy: false, background: false, createdAt: new Date(day("00:43:52")).toISOString(),
    updatedAt: new Date(day(at)).toISOString(), lastUserMessageAt: new Date(day("00:43:53")).toISOString(), workspaceId: "w-" + role, cwd: join(dir, role === "reviewer" ? "reader" : role), provider: "claude", model: "m", mode: "auto",
    labels: { project: "p", mission: "m", role }, metadata: { mission: { key: "p/m", role, workspace: "w-" + role, by: LEAD } }, lastError: LIMIT });
  const lead = agent(LEAD, "lead", "01:30:00"), doer = agent(DOER, "doer", "01:38:07"), reader = agent(READER, "reviewer", "01:38:56"), rows = [lead, doer, reader];
  Object.assign(lead, { status: "idle", provider: "other", lastError: undefined });
  const place = (a: PortAgent) => ({ request: "r-" + a.id, agentId: a.id, state: "live", serverId: "", workspaceId: a.workspaceId, dir: a.cwd, branch: "b", reason: "", how: "start", by: LEAD, at: a.createdAt });
  const book = (hand: "crew" | "reviewer", ...places: PortAgent[]) => writeFileSync(join(dir, "p/.m." + hand), JSON.stringify({ version: 1, mission: "p/m", places: places.map(place) }));
  book("crew", doer); book("reviewer", reader);
  const now = box.now;
  box.now = day("00:43:54");
  step("worktree: " + lead.cwd + " on m-m"); step("decided: doer " + DOER + " start: by the lead"); step("doer worktree: " + doer.cwd + " on b for " + DOER); step("decided: reviewer " + READER + " start: by the lead");
  box.now = day("01:14:14"); leg("first", "now", "ready", "ready for check 43408479");
  box.now = day("01:25:48"); leg("second", "now", "ready", "ready for check " + SHA);
  box.now = day("01:31:02"); leg("third", "now", "building", "design only");
  box.now = now;
  const f = { queued: false, room: false, seen: false, lost: false }, sent: { to: string; text: string; from: string; at: string }[] = [], moved: string[] = [], logs: string[] = [];
  const port = { agents: async () => structuredClone(rows), queued: async () => f.queued, workspaces: async () => rows.map((a) => ({ id: a.workspaceId, dir: a.cwd })), messageSeen: async () => f.seen,
    providers: async () => ["claude", "other"], providerBases: async () => ({ other: "claude" }), providerModes: async () => ({ other: ["auto"], claude: ["auto"] }),
    // the lead's account has no room for another one
    usage: async () => [["claude", box.now < day("03:40:00") ? 100 : 5], ["other", f.room ? 10 : 99]].map(([id, usedPct]) => ({ id, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] })),
    switchProvider: async (to: string) => { moved.push(to); },
    send: async (to: string, text: string, how: { from: string }) => { sent.push({ to: rows.find((a) => a.id === to)!.labels.role!, text, from: how.from, at: iso().slice(11, 16) }); if (f.lost) throw new Error("no answer"); return {}; } } as unknown as PaseoPort;
  const cfg: Config = { projects: { p: dir }, ledgerDir: dir, lead: "claude", mode: "", thinking: "", reporterThinking: "", ctxMax: 1, checkTimeout: "1", checkTimeoutRun: "1", home: dir, paseoHome: dir, claudeHome: dir, cacheDir: dir, worktrees: {},
    rotation: { accounts: ["claude", "other"], switchAt: 95 }, rotationStrategy: { fallback: "same-family-first", running: "interrupt", recover: "stay" } } as Config;
  const accounts = () => keepAccounts({ cfg, moves: moveFiles(dir), memory: accountMemory(() => box.now, memoryFile(join(dir, ".account-memory.json"))), say: (l) => logs.push(l), now: () => box.now, everyMs: 0, ports: async () => ({ ports: [{ id: "home", name: "home", port }], close: async () => {} }) });
  const mail = () => keepMail({ cfg: () => ({ mediator: "on" }), ledgerDir: dir, everyMs: 0, now: () => box.now, say: (l) => { logs.push(l); }, port: async () => ({ port, owner: () => "home", at: () => port, tokened: () => false, close: async () => {} }) });
  let keeper = accounts(), watch = mail();
  return { dir, box, lead, doer, reader, rows, f, sent, moved, logs, put, step, leg, book,
    /** what Paseo does with an agent that was idle for an hour: its error and its change time stay */
    close: () => { for (const a of [doer, reader]) a.status = "closed"; },
    restart: () => { keeper = accounts(); watch = mail(); }, resume: () => keeper.look(), watch: () => watch.look(),
    at: async (time: string, d = 31, look = () => keeper.look() as Promise<unknown>) => { box.now = day(time, d); await look(); } };
}
const told = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.from === "" && s.to !== "lead").map((s) => s.to + " " + s.at);

test("a doer and a reviewer that Paseo closed go on once after the stated end, not before it, also over a restart", async () => {
  const w = world();
  await w.at("01:39:00"); w.close();
  for (const t of ["02:40:00", "03:39:00"]) await w.at(t);
  expect(told(w)).toEqual([]);
  await w.at("03:41:00");
  expect(told(w)).toEqual(["doer 03:41", "reviewer 03:41"]);
  await w.at("03:42:00"); w.restart();
  for (const t of ["03:43:00", "05:00:00"]) await w.at(t);
  expect([told(w).length, w.moved]).toEqual([2, []]);
});

test("they go on also when Paseo closed their lead after an idle hour, as on 12-31 at 03:39", async () => {
  const w = world();
  await w.at("01:39:00"); w.close(); w.lead.status = "closed";
  for (const t of ["03:39:00", "03:41:00", "03:42:00"]) await w.at(t);
  expect(told(w)).toEqual(["doer 03:41", "reviewer 03:41"]);
});

test("a doer and a reviewer that still stand in their error go on once too", async () => {
  for (const status of ["error", "idle"]) {
    const w = world();
    w.doer.status = w.reader.status = status;
    for (const t of ["01:39:00", "03:39:00", "03:41:00", "03:42:00"]) await w.at(t);
    expect([status, told(w)]).toEqual([status, ["doer 03:41", "reviewer 03:41"]]);
  }
});

test("the word to each names what it may do: a doer its own unfinished work, a reviewer the check of a leg that still waits for one", async () => {
  const w = world();
  w.close();
  await w.at("03:41:00");
  const [doer, reader] = w.sent.map((s) => s.text);
  expect(doer).toStartWith("Mission doer account recovery for p/m.");
  expect(reader).toStartWith("Mission reviewer account recovery for p/m.");
  expect(reader).toContain("still waits for a check");
  expect(reader).not.toContain("unfinished, unblocked work still assigned");
});

test("the same limit on a later day is another one: each is told once for each end", async () => {
  const w = world();
  w.close();
  await w.at("03:41:00", 30 + 1);
  for (const a of [w.doer, w.reader]) a.updatedAt = "2027-01-01T01:50:00.000Z";
  w.box.now = Date.parse("2027-01-01T02:00:00Z"); await w.resume();
  expect(told(w)).toHaveLength(2);
  for (const t of ["03:41", "03:42"]) { w.box.now = Date.parse("2027-01-01T" + t + ":00Z"); await w.resume(); }
  expect(told(w)).toHaveLength(4);
});

test("a reviewer in a mode that Mission starts no doer in is not told to go on: its lead hears why, once, after the end", async () => {
  for (const shut of [true, false]) {
    const w = world(), heard = () => w.sent.filter((s) => s.to === "lead" && s.text.startsWith("Reviewer ccccccc")).map((s) => s.at + " " + s.text);
    w.reader.mode = "plan";
    if (shut) w.close();
    for (const t of ["01:40:00", "03:39:00"]) await w.at(t);
    expect(heard()).toEqual([]);
    for (const t of ["03:41:00", "03:42:00"]) await w.at(t);
    w.restart();
    for (const t of ["03:50:00", "05:00:00"]) await w.at(t);
    expect([shut, heard()]).toEqual([shut, ["03:41 Reviewer ccccccc stopped on its account. Account recovery cannot resume it because its mode plan is not one that is allowed for doers."]]);
    expect(told(w).filter((s) => s.startsWith("reviewer"))).toEqual([]);
    // one that a person stopped needs no word
    const x = world();
    x.reader.mode = "plan"; if (shut) x.close();
    x.step("decided: reviewer " + READER + " stop: done");
    for (const t of ["03:41:00", "03:45:00"]) await x.at(t);
    expect(x.sent.filter((s) => s.text.startsWith("Reviewer"))).toEqual([]);
  }
});

const both: [string, (w: ReturnType<typeof world>) => void][] = [
  ["ended its turn", (w) => { w.doer.lastError = w.reader.lastError = undefined; }],
  ["was stopped in its turn", (w) => { w.doer.lastError = w.reader.lastError = LIMIT + " (interrupted)"; }],
  ["failed on something else", (w) => { w.doer.lastError = w.reader.lastError = "API Error: 500"; }],
  ["was stopped by the lead", (w) => { w.step("decided: doer " + DOER + " stop: done"); w.step("decided: reviewer " + READER + " stop: done"); }],
  ["was stopped by the human", (w) => { w.step("decided: doer " + DOER + " stop: done", "human"); w.step("decided: reviewer " + READER + " stop: done", "human"); }],
  ["was stopped, though a leg names it still", (w) => { w.step("decided: doer " + DOER + " stop: done"); w.step("decided: reviewer " + READER + " stop: done"); w.box.now += MIN; w.leg("second", "now", "ready", "ready for check " + SHA); w.leg("third", "now", "building", "design only"); }],
  ["had its leg cut", (w) => { for (const l of ["first", "second", "third"]) w.leg(l, "cut", "cut", "not now"); }],
  ["is of a mission that is parked", (w) => { w.step("retired: the human parked it"); }],
  ["was told to go on by its lead, and works", (w) => { w.doer.status = w.reader.status = "running"; w.doer.busy = w.reader.busy = true; w.doer.lastError = w.reader.lastError = undefined; }],
  ["has a message that waits in its queue", (w) => { w.f.queued = true; }],
  ["has an open question", (w) => { w.doer.asks = w.reader.asks = [{ id: "q", name: "", kind: "question" }] as PortAgent["asks"]; }],
  ["has no lead", (w) => { w.rows.shift(); }],
  ["has two leads", (w) => { w.rows.push({ ...structuredClone(w.lead), id: "dddddddd-1111-4111-8111-111111111111" }); }],
  ["has no place in the book", (w) => { w.book("crew"); w.book("reviewer"); }],
  ["has a place in another workspace", (w) => { w.book("crew", { ...w.doer, workspaceId: "w-old" }); w.book("reviewer", { ...w.reader, workspaceId: "w-old" }); }],
  ["has another mission's birth tag", (w) => { for (const a of [w.doer, w.reader]) a.metadata = { mission: { ...a.metadata.mission as object, key: "p/other" } }; }],
];
for (const [what, change] of both) test("no word to a doer or a reviewer that " + what, async () => {
  for (const shut of [true, false]) {
    const w = world();
    await w.at("01:39:00");
    if (shut) w.close();
    w.box.now = day("02:50:00"); change(w);
    for (const t of ["03:41:00", "03:45:00", "05:00:00"]) await w.at(t);
    expect([shut, told(w), w.moved]).toEqual([shut, [], []]);
  }
});

test("only one that a usage limit stopped may go on: the reason why another one does not", () => {
  const { doer, reader } = world(), refused = "Failed to authenticate. API Error: 401 Invalid authentication credentials";
  const says = (a: PortAgent, change: Partial<PortAgent>) => String(resting({ ...a, ...change }));
  for (const status of ["closed", "error", "idle"]) for (const a of [doer, reader]) expect(says(a, { status })).toBe("");
  for (const lastError of [undefined, "API Error: 500", refused]) for (const a of [doer, reader]) expect(says(a, { status: "closed", lastError })).toBe("its state is closed");
  for (const a of [doer, reader]) expect(says(a, { lastError: "API Error: 500" })).toStartWith("it is at rest, and its last turn did not stop on its account");
  expect([says(doer, { lastError: refused }), says(reader, { lastError: refused })]).toEqual(["", "its last turn did not stop on a usage limit"]);
  expect([says(doer, { status: "running" }), says(reader, { status: "running" })]).toEqual(["", "it works"]);
});

test("a reviewer goes on only for a leg that waited for a check when it stopped, waits still, and was not cut", async () => {
  const cases: [string, (w: ReturnType<typeof world>) => void, boolean][] = [
    ["nothing changed", () => {}, true],
    ["the lead wrote on the leg that it checks", (w) => w.leg("second", "now", "building", "ready for check " + SHA + ", read by the lead; now the reviewer", { by: "paseo-aaaaaaa" }), true],
    ["it is the only one, and the lead wrote on it", (w) => { w.leg("first", "done", "done", "accepted"); w.leg("second", "now", "building", "ready for check " + SHA + ", read by the lead; now the reviewer", { by: "paseo-aaaaaaa" }); }, true],
    ["one is done, one waits still", (w) => w.leg("first", "done", "done", "accepted"), true],
    ["one was cut: it may be the one that it checks", (w) => w.leg("second", "cut", "cut", "not now"), false],
    ["both went back or are done", (w) => { w.leg("first", "done", "done", "accepted"); w.leg("second", "next", "back", "two faults"); }, false],
    ["another came after it stopped, and the old ones are done", (w) => { w.leg("first", "done", "done", "a"); w.leg("second", "done", "done", "b"); w.leg("third", "now", "ready", "ready for check deadbeef"); }, false],
  ];
  for (const [what, change, goes] of cases) {
    const w = world();
    w.close(); w.box.now = day("02:50:00"); change(w);
    await w.at("03:41:00"); await w.at("03:42:00");
    expect([what, told(w).filter((s) => s.startsWith("reviewer")).length]).toEqual([what, goes ? 1 : 0]);
  }
});

test("a closed doer and a reviewer are not moved to an account with room: they wait for their own", async () => {
  const w = world();
  w.f.room = true; w.doer.status = "closed"; w.reader.status = "error";
  await w.at("01:45:00"); await w.at("01:46:00");
  expect([w.moved, told(w)]).toEqual([[], []]);
  // the account that they wait for is what holds them: one that still stands in its error is moved
  w.doer.status = "error";
  w.lead.status = "closed";
  await w.at("01:46:30");
  expect(w.moved).toEqual([]);
  w.lead.status = "idle";
  await w.at("01:47:00");
  expect(w.moved).toEqual([DOER]);
});

/** The looks of the mail keeper each 10 s from one time to another. */
const mails = async (w: ReturnType<typeof world>, from: string, to: string, every = 10_000) => { for (let t = day(from); t <= day(to); t += every) { w.box.now = t; const had = w.sent.length; await w.watch(); if (w.sent.length > had) t += 20_000; } };
/** Three legs that each came at a time of its own while the lead worked, as on 12-31: each has a clock of its own then. */
const lateLegs = async (w: ReturnType<typeof world>) => {
  w.box.now = day("01:31:00"); w.restart();
  w.doer.status = w.lead.status = "running";
  await mails(w, "01:31:00", "01:31:20"); w.leg("first", "now", "ready", "ready for check 82f329ba");
  await mails(w, "01:31:30", "01:31:40"); w.leg("second", "now", "ready", "ready for check " + BACK);
  await mails(w, "01:31:50", "01:32:10"); w.leg("third", "now", "building", "design only");
  await mails(w, "01:32:20", "01:38:00"); w.doer.status = "error";
  await mails(w, "01:38:10", "01:44:20"); w.lead.status = "idle";
};
const BACK = "1776bbb0" + "0".repeat(32);
/** The lead writes on a leg what it did with what came back: a new leg line, as only that answers a return. */
const answer = (w: ReturnType<typeof world>, leg: string) => w.leg(leg, "now", "building", "read, and what comes next", { by: ME });
const noted = (w: ReturnType<typeof world>, leg: string, text = "decided: read, and what comes next") => w.put({ kind: "note", leg, by: ME, text });
const wakes = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.from === "mission").map((s) => s.to + " " + s.at);

test("while the doer waits for a stated end its lead hears nothing of the legs that it answered or cannot act on, and then one word for them all", async () => {
  const w = world();
  await lateLegs(w);
  // as on 12-31: the lead had read both returns before it came to rest
  answer(w, "first"); answer(w, "second");
  await mails(w, "01:44:30", "02:38:20"); w.close();
  await mails(w, "02:38:30", "03:39:50");
  expect(wakes(w)).toEqual([]);
  await mails(w, "03:40:00", "04:30:00");
  expect(wakes(w)).toEqual(["lead 03:43"]);
});

test("after the end no word comes on work that the lead answered, or heard of with the same commit, when the doer works again on the rest", async () => {
  for (const [what, n] of [["answered", 0], ["heard", 1]] as const) {
    const w = world();
    await lateLegs(w);
    if (what === "answered") { answer(w, "first"); answer(w, "second"); }
    await mails(w, "01:44:30", "02:20:00", 30_000);
    if (what === "heard") w.leg("second", "now", "ready", "ready for check " + BACK);
    await mails(w, "02:20:10", "03:40:00", 60_000);
    Object.assign(w.doer, { status: "running", lastError: undefined });
    await mails(w, "03:41:00", "04:20:00", 60_000);
    expect([what, wakes(w).length]).toEqual([what, n]);
    // a new commit is news
    w.leg("second", "now", "building", "a mend"); w.leg("second", "now", "ready", "ready for check deadbeef");
    await mails(w, "04:21:00", "04:30:00", 60_000);
    expect([what, wakes(w).length]).toEqual([what, n + 1]);
  }
});

test("work that came back wakes the lead once while the doer waits: one word for all of it, not again for the same line, and again for each new return", async () => {
  const w = world();
  await lateLegs(w);
  await mails(w, "01:44:30", "02:20:00");
  expect(wakes(w)).toEqual(["lead 01:44"]);
  // the same line said twice is one return
  w.leg("second", "now", "ready", "ready for check " + BACK);
  await mails(w, "02:20:10", "02:40:00");
  w.restart();
  await mails(w, "02:40:10", "02:55:00");
  expect(wakes(w)).toHaveLength(1);
  w.leg("second", "now", "building", "a mend"); w.leg("second", "now", "ready", "ready for check deadbeef");
  await mails(w, "02:55:10", "03:10:00");
  expect(wakes(w)).toEqual(["lead 01:44", "lead 02:55"]);
  // sent back by the lead, the same commit is a new answer
  w.leg("second", "next", "back", "prove it", { by: ME }); w.leg("second", "now", "building", "prove it"); w.leg("second", "now", "ready", "ready for check deadbeef");
  await mails(w, "03:10:10", "03:30:00");
  expect(wakes(w)).toHaveLength(3);
});

for (const [text, by, n] of [["blocked: the key is missing", HIS, 1], ["BLOCKED on the form of the lead", HIS, 1], ["Blocker for lead: who owns this file", HIS, 1], ["question: which of the two forms", HIS, 1], ["found: BLOCKED, the tool refuses the file", HIS, 1], ["missing: the full sums", HIS, 1], ["need: a copy of the package", HIS, 1],
  ["found: the file is there", HIS, 0], ["dead end: the first way does not work", HIS, 0], ["blocked: of another doer", "paseo-ddddddd", 0], ["blocked: the lead's own note", ME, 0]] as const) test("in the wait the note \"" + text + "\" of " + (by === HIS ? "the doer" : "another one") + (n ? " wakes the lead once" : " wakes nobody"), async () => {
  const w = world();
  await lateLegs(w);
  answer(w, "first"); answer(w, "second");
  w.put({ kind: "note", leg: "third", by, text });
  await mails(w, "01:44:30", "02:10:00", 60_000);
  expect([text, wakes(w).length]).toEqual([text, n]);
  // the same words again, and a restart
  w.put({ kind: "note", leg: "third", by, text }); w.restart();
  await mails(w, "02:10:10", "02:40:00", 60_000);
  expect([text, wakes(w).length]).toEqual([text, n]);
  if (n) { w.put({ kind: "note", leg: "third", by, text: "question: another one" }); await mails(w, "02:40:10", "03:00:00", 60_000); expect(wakes(w)).toHaveLength(2); }
});

test("a blocker that the lead answered wakes nobody in the wait", async () => {
  const w = world();
  await lateLegs(w);
  answer(w, "first"); answer(w, "second");
  w.put({ kind: "note", leg: "third", by: HIS, text: "question: which form" }); noted(w, "third");
  await mails(w, "01:44:30", "03:39:00", 60_000);
  expect(wakes(w)).toEqual([]);
});

/** A return of the commit that the leg had before. It was lost for good: the lead's order to ship it came before it, and counted as its answer. */
const again: [string, (w: ReturnType<typeof world>) => void, number][] = [
  ["the lead accepted it, and the doer shipped it", (w) => { w.leg("second", "now", "building", "ship it", { by: ME }); w.leg("second", "now", "shipping", "shipping " + BACK); w.leg("second", "now", "ready", "ready for check " + BACK); }, 1],
  ["the lead asked for more proof on it", (w) => { w.leg("second", "now", "building", "prove it", { by: ME }); w.leg("second", "now", "ready", "ready for check " + BACK); }, 1],
  ["the lead sent it back", (w) => { w.leg("second", "next", "back", "prove it", { by: ME }); w.leg("second", "now", "building", "prove it"); w.leg("second", "now", "ready", "ready for check " + BACK); }, 1],
  ["words of the human made it build again", (w) => { noted(w, "second", "human: 'the first form'"); w.leg("second", "now", "building", "the same"); w.box.now += 5000; w.leg("second", "now", "ready", "ready for check " + BACK); }, 1],
  ["another commit came between", (w) => { w.leg("second", "now", "ready", "ready for check deadbeef"); w.leg("second", "now", "ready", "ready for check " + BACK); }, 1],
  ["and the lead answered this one too", (w) => { for (let i = 0; i < 2; i++) { w.leg("second", "now", "building", "ship it", { by: ME }); if (!i) w.leg("second", "now", "ready", "ready for check " + BACK); } }, 0],
];
for (const [what, change, n] of again) test("the same commit brought back a second time wakes the lead " + (n ? "once" : "never") + ": " + what, async () => {
  for (const heard of [false, true]) {
    const w = world();
    await lateLegs(w); answer(w, "first");
    // heard: the lead was told of the first return while the doer waited
    if (heard) await mails(w, "01:44:30", "01:55:00");
    expect(wakes(w)).toHaveLength(heard ? 1 : 0);
    change(w);
    await mails(w, heard ? "01:55:10" : "01:44:30", "02:20:00"); w.restart();
    await mails(w, "02:20:10", "03:39:00", 60_000);
    expect([heard, wakes(w).length]).toEqual([heard, heard ? 1 + n : n]);
  }
});

test("a note of the lead answers a blocker and no return; the words of the human that it writes down answer neither", async () => {
  for (const [text, back, left] of [["decided: read, and what comes next", 1, 0], ["human: 'go on with the first form'", 1, 1], ["Human: go on", 1, 1]] as const) {
    const w = world();
    await lateLegs(w); answer(w, "first"); noted(w, "second", text);
    await mails(w, "01:44:30", "02:10:00"); w.restart();
    await mails(w, "02:10:10", "03:39:00", 60_000);
    expect([text, wakes(w).length]).toEqual([text, back]);
    const x = world();
    await lateLegs(x); answer(x, "first"); answer(x, "second");
    x.put({ kind: "note", leg: "third", by: HIS, text: "question: which form" }); noted(x, "third", text);
    await mails(x, "01:44:30", "02:10:00"); x.restart();
    await mails(x, "02:10:10", "03:39:00", 60_000);
    expect([text, wakes(x).length]).toEqual([text, left]);
  }
});

test("what the lead heard of before the limit does not wake it in the wait: a blocker and a commit, also from the file of an older version", async () => {
  const w = world();
  await lateLegs(w); w.doer.lastError = undefined;
  w.put({ kind: "note", leg: "third", by: HIS, text: "question: which form" });
  await mails(w, "01:44:30", "01:50:00");
  const before = wakes(w).length, file = join(w.dir, ".review-wakes.json"), old = JSON.parse(readFileSync(file, "utf8"));
  // the doer goes on in the same turn of the leg and the limit stops it
  Object.assign(w.doer, { status: "error", lastError: LIMIT, updatedAt: new Date(day("01:50:05")).toISOString() });
  await mails(w, "01:50:10", "02:15:00");
  for (const l of Object.values<Record<string, string>>(old.legs)) delete l.ready;
  writeFileSync(file, JSON.stringify(old)); w.restart();
  await mails(w, "02:15:10", "02:40:00");
  expect([before > 0, wakes(w).length - before]).toEqual([true, 0]);
});

test("a word with no answer from the daemon is not sent again while the chat may have it, and is known once the chat has it", async () => {
  for (const seen of [true, false]) {
    const w = world();
    await lateLegs(w); w.doer.lastError = "You've hit your weekly limit · resets Jan 2, 9am (UTC)";
    answer(w, "first"); answer(w, "second");
    w.put({ kind: "note", leg: "third", by: HIS, text: "question: which form" });
    w.f.lost = true;
    await mails(w, "01:44:30", "01:45:00");
    w.f.lost = false; w.f.seen = seen; w.restart();
    await mails(w, "01:45:10", "02:10:00");
    expect([seen, wakes(w)]).toEqual([seen, ["lead 01:44"]]);
    await mails(w, "02:10:10", "02:35:00");
    expect([seen, wakes(w).length]).toEqual([seen, seen ? 1 : 2]);
  }
});

test("an end more than 5 hours after the stop is told once at the stop, for all legs of the doer, with the end; the word after the end stays", async () => {
  const week = "You've hit your weekly limit · resets Jan 2, 9am (UTC)";
  for (const [error, far] of [[week, true], ["You've hit your 5-hour limit · resets 6:38am (UTC)", false], ["You've hit your weekly limit · resets Dec 31, 6:39am (UTC)", true], ["You've hit your weekly limit · resets Dec 31, 5am (UTC)", false]] as const) {
    const w = world();
    await lateLegs(w); w.doer.lastError = error;
    answer(w, "first"); answer(w, "second");
    await mails(w, "01:44:30", "01:56:00"); w.close(); w.restart();
    await mails(w, "02:38:10", "02:52:00", 30_000);
    expect([error, wakes(w)]).toEqual([error, far ? ["lead 01:44"] : []]);
    if (error === week) {
      // a leg that it gets after the word: the lead knows of the stop
      w.leg("fourth", "now", "building", "a new one", { by: ME });
      await mails(w, "02:52:10", "03:20:00", 30_000);
      expect(wakes(w)).toEqual(["lead 01:44"]);
      expect(w.sent.at(-1)!.text).toContain("Doer bbbbbbb stopped on a usage limit until 2027-01-02 09:00 UTC. A reset date is not a plan");
      for (let t = Date.parse("2027-01-02T08:55:00Z"); t <= Date.parse("2027-01-02T09:10:00Z"); t += 10_000) { w.box.now = t; await w.watch(); }
      expect(wakes(w)).toEqual(["lead 01:44", "lead 09:03"]);
      expect(w.sent.at(-1)!.text).not.toContain("usage limit");
    }
  }
});

test("a stop with a far end is told also when the lead heard of the leg before, and not for a doer that a person stopped", async () => {
  const week = "You've hit your weekly limit · resets Jan 2, 9am (UTC)";
  const w = world();
  await lateLegs(w); w.doer.lastError = undefined;
  await mails(w, "01:44:30", "01:50:00");
  const before = wakes(w).length;
  // told to go on in words, with no new line on the leg; then the limit
  w.doer.status = "running"; await mails(w, "01:50:10", "02:00:00");
  Object.assign(w.doer, { status: "error", lastError: week, updatedAt: new Date(day("02:00:05")).toISOString() });
  await mails(w, "02:00:10", "02:40:00");
  expect([before > 0, wakes(w).length - before]).toEqual([true, 1]);
  expect(w.sent.at(-1)!.text).toContain("Doer bbbbbbb stopped on a usage limit until");
  const x = world();
  await lateLegs(x); x.doer.lastError = week; answer(x, "first"); answer(x, "second");
  x.step("decided: doer " + DOER + " stop: another takes it");
  await mails(x, "01:44:30", "02:10:00");
  expect(x.sent.filter((s) => s.text.includes("usage limit"))).toEqual([]);
});

test("a lead hears at once of a leg whose doer waits for no stated end: it says none, it was stopped by a person, it stopped on something else, or it is past", async () => {
  const cases: [string, (w: ReturnType<typeof world>) => void][] = [
    ["no end in its words", (w) => { w.doer.lastError = "You've hit your 5-hour limit"; }],
    ["another fault", (w) => { w.doer.lastError = "API Error: 500"; }],
    ["ended its turn", (w) => { w.doer.lastError = undefined; }],
    ["stopped by the human", (w) => { w.box.now = day("01:43:00"); w.step("decided: doer " + DOER + " stop: take another", "human"); }],
    ["the end is past", (w) => { w.doer.lastError = "You've hit your 5-hour limit · resets 1:40am (UTC)"; }],
  ];
  for (const [what, change] of cases) {
    const w = world();
    await lateLegs(w); answer(w, "first"); answer(w, "second"); change(w);
    await mails(w, "01:44:30", "01:46:00");
    expect([what, wakes(w).length > 0]).toEqual([what, true]);
  }
});

test("a doer that goes on before the end is news again when it rests, with one word for all its legs", async () => {
  const w = world();
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  await mails(w, "01:44:30", "02:00:00");
  // moved by a person to another account, where it ends its turn
  w.doer.lastError = undefined; w.doer.updatedAt = new Date(day("02:01:00")).toISOString();
  await mails(w, "02:01:00", "02:20:00");
  expect(wakes(w)).toHaveLength(1);
});
