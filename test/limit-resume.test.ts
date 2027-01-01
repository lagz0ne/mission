// Work goes on by itself when a stated usage limit ends (mission/mediator-2, leg limit-resume, 12-31). On 12-31 a doer and its
// reviewer stopped at 01:38 on a limit that said "resets 3:40am (UTC)". Paseo closed both after an idle hour, and nobody told
// them to go on at 03:40. Until then their lead got the same recovery message three times, once for each leg.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { capsule, createScope, operation } from "@tinkered/core";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { accountMemory, memoryFile } from "../server/account-memory.ts";
import { resting } from "../server/doer-heal.ts";
import { moveFiles } from "../server/interrupt.ts";
import { portOn } from "../server/daemon-port.ts";
import { keepMail } from "../server/mediator.ts";
import { keepAccounts } from "../server/rotation.ts";
import { type Limit, planResumes, turnLimits } from "../src/mission/accounts.ts";
import { cfg } from "../src/mission/deps.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

// some of these tests make some hundred looks: on a busy box they come near the 5 s of bun
setDefaultTimeout(30_000);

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
  return { dir, box, cfg, port, lead, doer, reader, rows, f, sent, moved, logs, put, step, leg, book,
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

test("a doer whose background job runs on through the limit, as on 12-31 at 23:40, goes on once after the end and is not moved; one that is busy with more hears nothing", async () => {
  for (const status of ["error", "idle"]) {
    const w = world();
    Object.assign(w.doer, { status, busy: true, jobOnly: true }); w.f.room = true;
    for (const t of ["01:45:00", "03:39:00"]) await w.at(t);
    expect([status, w.moved, told(w)]).toEqual([status, [], []]);
    expect(w.logs.filter((l) => l.includes("doer bbbbbbb")).join("\n")).toContain("a background job of it runs still, and a move would end that: it goes on here when its limit ends");
    await w.at("03:41:00"); w.restart();
    for (const t of ["03:42:00", "04:30:00"]) await w.at(t);
    expect([status, w.moved, told(w)]).toEqual([status, [], ["doer 03:41", "reviewer 03:41"]]);
  }
  // a turn or a message waits, it waits on another agent, or its daemon does not say with what it is busy
  const w = world();
  w.doer.busy = true;
  for (const t of ["01:45:00", "03:41:00", "03:42:00"]) await w.at(t);
  expect(told(w)).toEqual(["reviewer 03:41"]);
  // nor one that did not stop on a limit
  const other = world();
  Object.assign(other.doer, { busy: true, jobOnly: true, lastError: "API Error: 500" });
  for (const t of ["01:45:00", "03:41:00", "03:42:00"]) await other.at(t);
  expect(told(other)).toEqual(["reviewer 03:41"]);
});

test("when that background job ends before the limit does, the doer may be moved to an account with room as any other", async () => {
  const w = world();
  Object.assign(w.doer, { busy: true, jobOnly: true }); w.f.room = true;
  await w.at("01:45:00");
  expect(w.moved).toEqual([]);
  w.doer.busy = false; w.doer.jobOnly = undefined;
  await w.at("01:46:00");
  expect(w.moved).toEqual([DOER]);
});

test("the daemon's row says when only background work of its own keeps an agent busy", async () => {
  const row = async (more: object) => {
    const agent = { id: DOER, status: "error", labels: {}, cwd: "/", createdAt: "", pendingPermissions: [], waitingOn: 0, ...more };
    const [a] = await portOn({ fetchAgents: async () => ({ entries: [{ agent }], pageInfo: {} }) }).agents("all");
    return [a!.busy, a!.jobOnly];
    // Paseo counts each job in waitingOn too: a live row with two jobs had backgroundWork.count 2 and waitingOn 2
  }, job = { backgroundWork: { count: 2 }, waitingOn: 2 };
  expect(await row(job)).toEqual([true, true]);
  expect(await row({ backgroundWork: { count: 3, heartbeatCount: 1 }, waitingOn: 2 })).toEqual([true, true]);
  expect(await row({})).toEqual([false, undefined]);
  expect(await row({ backgroundWork: { count: 1, heartbeatCount: 1 } })).toEqual([false, undefined]);
  for (const more of [{ activeTurn: { turnId: "t" } }, { nextTurnPending: true }, { pendingPermissions: [{ id: "q" }] }, { waitingOn: 3 }]) {
    expect(await row({ ...job, ...more })).toEqual([true, undefined]);
    expect(await row(more)).toEqual([true, undefined]);
  }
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
/** The words of the goal loop are another matter (goal-loop.test.ts). */
const loops = (s: { text: string }): boolean => /^Mission goal check|Work stands still/.test(s.text);
const wakes = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.from === "mission" && !loops(s)).map((s) => s.to + " " + s.at);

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
      await mails(w, "02:52:10", "03:06:00", 30_000);
      expect(wakes(w)).toEqual(["lead 01:44"]);
      expect(w.sent.at(-1)!.text).toContain("Doer bbbbbbb stopped on a usage limit until 2027-01-02 09:00 UTC. A reset date is not a plan");
      for (let t = Date.parse("2027-01-02T08:55:00Z"); t <= Date.parse("2027-01-02T09:10:00Z"); t += 10_000) { w.box.now = t; await w.watch(); }
      expect(wakes(w)).toEqual(["lead 01:44", "lead 09:03"]);
      expect(w.sent.at(-1)!.text).not.toContain("usage limit");
    }
  }
});

test("a stop on a limit is told in the same way when a background job of the doer runs on: a far end at once, a near one after it", async () => {
  for (const [error, heard] of [["You've hit your weekly limit · resets Jan 2, 9am (UTC)", ["lead 01:44"]], [LIMIT, ["lead 03:43"]],
    // what stopped on something else has its job to wait for, as before
    ["API Error: 500", []]] as const) {
    const w = world();
    await lateLegs(w); Object.assign(w.doer, { lastError: error, busy: true, jobOnly: true });
    answer(w, "first"); answer(w, "second");
    await mails(w, "01:44:30", "03:50:00");
    expect([error, wakes(w)]).toEqual([error, [...heard]]);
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

/** What Pi gives as the error of a turn that OpenCode Go refused, as Paseo kept it of three agents on 12-30; the workspace is made up. */
const goSays = (window: string): string => '429: {"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (' + window + '). To keep going now, turn on Use balance at https://opencode.ai/console/wrk_EXAMPLE/go?use_balance=1 (it switches back to your Go allowance when the limit resets), or upgrade to Go Plus at https://opencode.ai/console/wrk_EXAMPLE/go?upgrade=1."} (stopReason=error, model=opencode-go/deepseek-v4.1-flash)';
const GO = goSays("weekly, resets in 4d 14h"), PI = { pi: { models: ["opencode-go/deepseek-v4.1-flash"], effort: "high" } };
/** The end that GO states: the stop at 01:38:07, 4 days, 14 hours, and the hour that may be left out of it. */
const GO_END = Date.parse("2027-01-04T16:38:07.000Z");
/** The mission with its doer on Pi, which has no modes: a provider for doers only, in no rotation. shows: the daemon's own row of the failed turn. */
function goWorld(text = GO, shows = true) {
  const w = world(), entries = shows ? [{ type: "assistant_message", at: "2026-12-31T01:38:07.000Z", error: true as const, said: text }] : [];
  Object.assign(w.doer, { provider: "pi", mode: null, model: "opencode-go/deepseek-v4.1-flash", lastError: text });
  w.cfg.doerOnly = structuredClone(PI);
  w.port.timeline = async () => ({ whole: true, entries: [{ type: "user_message", at: "2026-12-31T00:43:53.000Z" }, ...entries] });
  return w;
}
const doerTold = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.to === "doer").length, farWords = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.to === "lead" && !loops(s) && s.text.includes("usage limit until")).map((s) => s.text);
const FAR = "Doer bbbbbbb stopped on a usage limit until 2027-01-04 16:38 UTC.";

const ends = capsule({ label: "go-limit.test", config: {}, exports: { limits: operation({ label: "go-limit.test.limits", depends: { turnLimits }, run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input: { ...input, all: true } }) }) } })({});
test("the end of an OpenCode Go limit is counted from the stop, and never too early: it leaves out what is smaller than its last unit", async () => {
  const { doer } = goWorld(), stop = Date.parse(doer.updatedAt!), H = 60 * MIN, live = await createScope({ capsules: [ends] }).ready;
  try {
    const read = async (text: string) => (await live.run(ends.limits, { input: { agents: [{ ...doer, lastError: text }], now: stop + 9 * H } })).map((l) => [l.id, l.stated, l.model, l.until - stop]);
    for (const [said, ms] of [["weekly, resets in 4d 14h", 111 * H], ["monthly, resets in 9d 7h", 224 * H], ["5-hour, resets in 3h 34m", 215 * MIN], ["5-hour, resets in 12m", 13 * MIN], ["5-hour, resets in 2m 30s", 151_000], ["weekly, resets in 4d", 120 * H], ["weekly, resets in 1h", 2 * H]] as const)
      expect([said, await read(goSays(said))]).toEqual([said, [["pi", true, undefined, ms]]]);
    for (const said of ["weekly", "weekly, resets in", "weekly, resets soon", "weekly, resets in ", "weekly, resets in 4 days", "weekly, resets in 4d 14x", "weekly, resets in 14h 4d", "weekly, resets in d", "weekly, resets on Monday", "weekly, resets in 4d 14h or later"]) expect([said, await read(goSays(said))]).toEqual([said, []]);
    for (const text of ["Tool Bash failed: " + GO, "OpenCode Go usage limit reached (weekly, resets in 4d 14h).".replace("OpenCode Go", "The other plan's"), GO.replace("GoUsageLimitError", "RateLimitError")]) expect([text, await read(text)]).toEqual([text, []]);
  } finally { await live.close(); }
});

test("a doer stopped by the weekly limit of OpenCode Go: its lead hears it once, at the stop, with the end, also over a restart and when the agent changes later", async () => {
  for (const shows of [true, false]) {
    const w = goWorld(GO, shows);
    await lateLegs(w); answer(w, "first"); answer(w, "second");
    await mails(w, "01:44:30", "01:46:00");
    // with no row for the failed turn it is looked for a short time first
    if (!shows) { expect(wakes(w)).toEqual([]); await mails(w, "01:46:10", "01:51:00"); }
    expect([shows, farWords(w).length, farWords(w)[0]?.includes(FAR)]).toEqual([shows, 1, true]);
    w.restart(); await mails(w, "01:51:10", "02:30:00");
    // a new title or label is a change of the agent, and no new stop
    if (shows) w.doer.updatedAt = "2026-12-31T02:31:00.000Z";
    w.doer.status = "closed"; w.restart();
    await mails(w, "02:31:10", "05:00:00", 60_000);
    expect([shows, wakes(w).length]).toEqual([shows, 1]);
  }
});

test("the end that the lead hears is that of the stop, not of the look or of a later change", async () => {
  const w = goWorld();
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  w.box.now = day("09:20:00"); await w.watch(); w.box.now += 61_000; await w.watch();
  expect([farWords(w).length, farWords(w)[0]?.includes(FAR)]).toEqual([1, true]);
  // a change 7 hours after a stop that was not known yet reads as a new stop with the same words: the end is late by those hours, never early
  const x = goWorld();
  await lateLegs(x); answer(x, "first"); answer(x, "second");
  x.doer.updatedAt = "2026-12-31T09:12:00.000Z";
  await looks(x, day("09:20:00"), 10);
  expect([farWords(x).length, farWords(x)[0]?.includes("until 2027-01-05 00:12 UTC")]).toEqual([1, true]);
});

test("an older error row is not the row of this stop, with other words or with the same; the row that shows later gives no second word", async () => {
  const OLD = "2026-12-30T22:38:00.000Z", NEW = "2026-12-31T01:38:00.000Z", end = Date.parse("2027-01-04T16:38:00.000Z");
  for (const [said, at] of [[goSays("weekly, resets in 4d 17h"), OLD], ["the network was gone", OLD], ["the network was gone", "2026-12-31T01:10:00.000Z"], [GO, OLD]] as const) for (const again of [false, true]) {
    const w = goWorld(), person = { type: "user_message", at: "2026-12-30T07:00:00.000Z" }, old = { type: "assistant_message", at, error: true as const, said }, go = async (from: number, minutes: number) => { if (again) w.restart(); for (let i = 0; i < minutes; i++) { w.box.now = from + i * MIN; await w.watch(); await w.resume(); } };
    w.f.room = true;
    Object.assign(w.doer, { lastUserMessageAt: person.at, updatedAt: NEW });
    w.port.timeline = async () => ({ whole: true, entries: [person, old] });
    await lateLegs(w); answer(w, "first"); answer(w, "second");
    await go(Date.parse(NEW) + MIN, 8); await go(Date.parse(NEW) + 11 * MIN, 3);
    expect([said, again, farWords(w).length, farWords(w)[0]?.includes("until 2027-01-04 16:38 UTC")]).toEqual([said, again, 1, true]);
    w.port.timeline = async () => ({ whole: true, entries: [person, old, { type: "assistant_message", at: NEW, error: true, said: GO }] });
    await go(Date.parse(NEW) + 25 * MIN, 4); await go(end - 183 * MIN, 5); await go(end - 4 * MIN, 4);
    expect([said, again, farWords(w).length, doerTold(w)]).toEqual([said, again, 1, 0]);
    await go(end + MIN, 2);
    expect([said, again, farWords(w).length, doerTold(w)]).toEqual([said, again, 1, 1]);
  }
});

test("a stop that is known, and the same words again: a touch keeps the end, a turn after it makes another one", async () => {
  const row = { type: "assistant_message", at: ROW, error: true as const, said: GO }, turn = { type: "tool_call", at: "2026-12-31T04:36:00.000Z" };
  for (const again of [false, true]) for (const how of ["touch", "turn", "row", "work"] as const) {
    const w = goWorld(), go = async (from: number, minutes: number) => { for (let i = 0; i < minutes; i++) { w.box.now = from + i * MIN; await w.watch(); await w.resume(); } };
    w.f.room = true;
    await lateLegs(w); answer(w, "first"); answer(w, "second");
    await go(day("01:45:00"), 10); expect(farWords(w)).toHaveLength(1);
    // it is seen at work, and its timeline does not show that
    if (how === "work") { Object.assign(w.doer, { status: "running", lastError: undefined }); await go(day("04:20:00"), 12); Object.assign(w.doer, { status: "error", lastError: GO }); }
    w.doer.updatedAt = "2026-12-31T04:38:07.000Z"; if (again) w.restart();
    w.port.timeline = async () => ({ whole: true, entries: [row, ...(how === "touch" || how === "work" ? [] : [turn]), ...(how === "row" ? [{ ...row, at: "2026-12-31T04:38:07.000Z" }] : [])] });
    await go(day("04:40:00"), 20);
    expect([again, how, farWords(w).length, farWords(w).at(-1)?.includes(how === "touch" ? FAR : "until 2027-01-04 19:38 UTC")]).toEqual([again, how, how === "touch" ? 1 : 2, true]);
    await go(GO_END + MIN, 2);
    expect([again, how, doerTold(w)]).toEqual([again, how, how === "touch" ? 1 : 0]);
    if (how !== "touch") await go(GO_END + 181 * MIN, 2);
    expect([again, how, doerTold(w)]).toEqual([again, how, 1]);
  }
});

test("a doer that was told to go on by hand and stopped on the same Go limit again gives no second word; the limit of the next week does", async () => {
  const w = goWorld();
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  await mails(w, "01:44:30", "01:50:00");
  const stopAgain = (at: string, said: string) => { Object.assign(w.doer, { status: "error", lastUserMessageAt: at, updatedAt: at, lastError: goSays(said) }); w.port.timeline = async () => ({ whole: true, entries: [{ type: "assistant_message", at, error: true, said: goSays(said) }] }); };
  stopAgain("2026-12-31T04:10:00.000Z", "weekly, resets in 4d 11h");
  await mails(w, "04:10:10", "05:00:00", 60_000);
  expect(farWords(w)).toHaveLength(1);
  stopAgain("2027-01-06T04:10:00.000Z", "weekly, resets in 4d 19h");
  for (let i = 1; i < 30; i++) { w.box.now = Date.parse("2027-01-06T04:10:00Z") + i * MIN; await w.watch(); }
  expect([farWords(w).length, farWords(w)[1]?.includes("until 2027-01-11 00:10 UTC")]).toEqual([2, true]);
});

test("a near Go limit is silent until its end, as any other", async () => {
  const w = goWorld(goSays("5-hour, resets in 2h 1m"));
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  await mails(w, "01:44:30", "03:39:00", 30_000);
  expect(wakes(w)).toEqual([]);
});

test("the doer on Go goes on once after that end, not before it, closed or not, also over a restart; it is moved nowhere", async () => {
  for (const [shut, touched] of [[true, false], [false, false], [true, true]]) {
    const w = goWorld();
    if (shut) w.close();
    w.f.room = true;
    const at = async (ms: number) => { w.box.now = ms; await w.resume(); };
    // its stop is known before it is touched, and stays that over a restart
    await at(day("01:40:00"));
    if (touched) { w.doer.updatedAt = "2026-12-31T09:12:00.000Z"; w.restart(); }
    for (const t of [ day("03:41:00"), GO_END - 3 * 24 * 60 * MIN, GO_END - 60 * MIN, GO_END - MIN]) await at(t);
    expect([shut, touched, doerTold(w)]).toEqual([shut, touched, 0]);
    w.restart(); await at(GO_END + MIN);
    expect([shut, touched, doerTold(w)]).toEqual([shut, touched, 1]);
    expect(w.sent.at(-1)!.text).toStartWith("Mission doer account recovery for p/m.");
    w.restart();
    for (const t of [2, 15, 60, 26 * 60]) await at(GO_END + t * MIN);
    expect([shut, touched, doerTold(w), w.moved.filter((x) => x === DOER)]).toEqual([shut, touched, 1, []]);
  }
});

test("the doer on Go stays when its text gives no end, when it stopped on something else, or when Pi is not a provider for doers only", async () => {
  const cases: [string, (w: ReturnType<typeof world>) => void][] = [
    ["no end in the text", (w) => { w.doer.lastError = goSays("weekly"); }],
    ["an end that does not read", (w) => { w.doer.lastError = goSays("weekly, resets in 4 days"); }],
    ["another limit text", (w) => { w.doer.lastError = "usage limit reached"; }],
    ["another fault", (w) => { w.doer.lastError = "429: Too Many Requests"; }],
    ["no word in the config", (w) => { delete w.cfg.doerOnly; }],
    ["stopped by the lead", (w) => { w.step("decided: doer " + DOER + " stop: done"); }],
    ["a mode it should not have", (w) => { w.doer.mode = "full-access"; }],
  ];
  for (const [what, change] of cases) {
    const w = goWorld();
    change(w);
    for (const t of [day("01:40:00"), day("06:45:00"), GO_END + MIN, GO_END + 24 * 60 * MIN]) { w.box.now = t; await w.resume(); }
    expect([what, doerTold(w), w.moved.filter((x) => x === DOER)]).toEqual([what, 0, []]);
    // its lead hears that nothing will help it there
    if (what === "no word in the config") expect(w.sent.filter((s) => s.to === "lead" && s.text.includes("pi is outside the rotation here. It will not resume automatically"))).toHaveLength(1);
  }
  // no mode is a fault with any other text
  const none = { ...goWorld().doer };
  expect([resting(none), String(resting({ ...none, lastError: LIMIT }))]).toEqual(["", expect.stringContaining("its mode or its account is not known")]);
  // and its lead hears no end that nobody stated
  const w = goWorld(goSays("weekly"));
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  await mails(w, "01:44:30", "02:30:00");
  expect([farWords(w), wakes(w).length]).toEqual([[], 1]);
});

const plans = capsule({ label: "go-limit.plans", config: { cfg }, exports: { goOn: operation({ label: "go-limit.plans.go-on", depends: { planResumes }, run: ({ planResumes }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits?: Limit[] } }) => planResumes.run({ input }) }) } });
test("the plan to go on, for a provider for doers only: only on a Go text, only after its end, and whatever a usage reading says there", async () => {
  const { doer, cfg: config } = goWorld(), p = plans({ cfg: config }), live = await createScope({ capsules: [p] }).ready;
  const usage: PortUsage[] = [{ id: "pi", status: "available", error: "", windows: [{ id: "weekly", usedPct: 100, resetsAt: "2027-02-01T00:00:00.000Z" }] }];
  try {
    const goes = async (change: Partial<PortAgent>, now: number) => (await live.run(p.goOn, { input: { leads: [{ ...doer, ...change }], usage, now, limits: [] } })).map((r) => [r.account, r.end]);
    const end = GO_END + 959; // the doer's last change is within the second of its stop
    expect(await goes({ updatedAt: "2026-12-31T01:38:07.959Z" }, end - 1)).toEqual([]);
    expect(await goes({ updatedAt: "2026-12-31T01:38:07.959Z" }, end)).toEqual([["pi", end]]);
    for (const lastError of ["usage limit reached", LIMIT, goSays("weekly")]) expect([lastError, await goes({ lastError }, end + 24 * 60 * MIN)]).toEqual([lastError, []]);
  } finally { await live.close(); }
});

test("an error row from before the last message to the doer is not its stop: the last change counts then", async () => {
  const w = goWorld();
  w.port.timeline = async () => ({ whole: true, entries: [{ type: "assistant_message", at: "2026-12-30T20:10:00.000Z", error: true, said: GO }, { type: "user_message", at: "2026-12-31T00:43:53.000Z" }] });
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  await mails(w, "01:44:30", "01:51:00");
  expect([farWords(w).length, farWords(w)[0]?.includes(FAR)]).toEqual([1, true]);
});

/** How the timeline of the doer reads: it fails, it shows no error, or it shows the row of the failed turn at that time. */
const reads = (w: ReturnType<typeof world>, how: "fail" | "empty" | (string & {}), said = w.doer.lastError ?? "") => { w.port.timeline = async () => { if (how === "fail") throw new Error("no answer"); return { whole: true, entries: how === "empty" ? [] : [{ type: "assistant_message", at: how, error: true, said }] }; }; };
const ROW = "2026-12-31T01:38:07.000Z", SOON = "2026-12-31T02:08:07.000Z", LATER = "2026-12-31T03:38:07.000Z", LATE_FAR = "until 2027-01-04 18:38 UTC";
/** The doer stopped at ROW and changed after it; its lead rests from 04:00 on and answered what came back. SOON is within the hour that the text leaves open, LATER is not. */
const touchedWorld = async (at = SOON) => { const w = goWorld(); await lateLegs(w); answer(w, "first"); answer(w, "second"); w.doer.updatedAt = at; return w; };
/** A look each minute, from a time and for so many minutes. */
const looks = async (w: ReturnType<typeof world>, from: number, minutes: number) => { for (let i = 0; i < minutes; i++) { w.box.now = from + i * MIN; await w.watch(); } };

test("one stop gives one far word when the timeline fails, reads and is empty in turn, also with a restart between", async () => {
  for (const touched of [SOON, LATER]) for (const again of [false, true]) {
    const w = await touchedWorld(touched);
    for (const [i, how] of ["fail", ROW, "empty", ROW, "fail", ROW, "fail", "empty"].entries()) { reads(w, how); if (again) w.restart(); await looks(w, day("04:00:00") + i * 12 * MIN, 12); }
    expect([again, farWords(w).length]).toEqual([again, 1]);
    // and with a flip at each look
    const x = await touchedWorld(touched);
    for (let i = 0; i < 90; i++) { reads(x, ["fail", ROW, "empty", ROW][i % 4]!); if (again) x.restart(); await looks(x, day("04:00:00") + i * MIN, 1); }
    expect([again, farWords(x).length, farWords(x)[0]?.includes(touched === SOON ? FAR : LATE_FAR), wakes(x).length]).toEqual([again, 1, true, 1]);
  }
});

test("a timeline that does not read is asked again for 5 minutes, also over a restart; then the last change counts, and that end stays", async () => {
  for (const how of ["fail", "empty"]) {
    const w = await touchedWorld(LATER);
    reads(w, how);
    await looks(w, day("04:00:00"), 3); w.restart(); await looks(w, day("04:03:00"), 2);
    // the goal loop waits with it
    expect([how, w.sent.filter((s) => s.to === "lead")]).toEqual([how, []]);
    await looks(w, day("04:05:00"), 2);
    expect([how, farWords(w).length, farWords(w)[0]?.includes(LATE_FAR)]).toEqual([how, 1, true]);
    // the row shows now: the end that was told stays, so the word after the end comes after that one
    reads(w, ROW); w.restart(); await looks(w, day("04:10:00"), 60); await looks(w, GO_END - 30 * MIN, 120);
    expect([how, wakes(w).length]).toEqual([how, 1]);
    await looks(w, GO_END + 120 * MIN, 30);
    expect([how, wakes(w).length, farWords(w).length]).toEqual([how, 2, 1]);
  }
  // it reads within that time: its own end counts
  const w = await touchedWorld();
  reads(w, "fail"); await looks(w, day("04:00:00"), 3); reads(w, ROW); await looks(w, day("04:03:00"), 3);
  expect([farWords(w).length, farWords(w)[0]?.includes(FAR)]).toEqual([1, true]);
});

test("the end from the row stays when the timeline fails later: the word after it is not late", async () => {
  const w = await touchedWorld();
  await looks(w, day("04:00:00"), 5); expect(farWords(w)).toHaveLength(1);
  reads(w, "fail"); w.restart(); await looks(w, GO_END - 30 * MIN, 30);
  expect(wakes(w)).toHaveLength(1);
  await looks(w, GO_END, 20);
  expect([wakes(w).length, farWords(w).length]).toEqual([2, 1]);
});

test("one stop gives one far word also when the leg with that word is done, and when a leg comes while the send has no answer", async () => {
  const w = await touchedWorld();
  await looks(w, day("04:00:00"), 5); expect(farWords(w)).toHaveLength(1);
  const finish = (...legs: string[]) => { for (const leg of legs) w.leg(leg, "done", "done", "read " + SHA, { by: ME }); };
  w.leg("fourth", "now", "building", "a new one", { by: ME }); finish("first", "second", "third"); await looks(w, day("04:05:00"), 5); w.restart(); await looks(w, day("04:10:00"), 60);
  expect(farWords(w)).toHaveLength(1);
  // nor for a second stop with the same end
  Object.assign(w.doer, { updatedAt: "2026-12-31T06:00:00.000Z", lastError: goSays("weekly, resets in 4d 10h") }); reads(w, "2026-12-31T06:00:00.000Z"); await looks(w, day("06:01:00"), 15);
  w.leg("fifth", "now", "building", "one more", { by: ME }); finish("fourth"); await looks(w, day("06:16:00"), 30);
  expect(farWords(w)).toHaveLength(1);
  const x = await touchedWorld();
  x.f.lost = true; await looks(x, day("04:00:00"), 3); expect(farWords(x)).toHaveLength(1);
  x.leg("fourth", "now", "building", "a new one", { by: ME }); await looks(x, day("04:03:00"), 20);
  expect(farWords(x)).toHaveLength(1);
});

test("a new stop: none for the same end, also in days only; one for another end, also when the words and the last message are the same", async () => {
  const w = await touchedWorld(), stop = (at: string, said: string) => { Object.assign(w.doer, { updatedAt: at, lastError: goSays(said) }); reads(w, at); };
  await looks(w, day("04:00:00"), 5); expect(farWords(w)).toHaveLength(1);
  stop("2026-12-31T12:00:00.000Z", "weekly, resets in 4d"); await looks(w, day("12:01:00"), 30);
  expect(farWords(w)).toHaveLength(1);
  stop("2027-01-06T01:38:07.000Z", "weekly, resets in 4d"); await looks(w, Date.parse("2027-01-06T01:39:00Z"), 30);
  expect([farWords(w).length, farWords(w)[1]?.includes("until 2027-01-11 01:38 UTC")]).toEqual([2, true]);
  stop("2027-01-13T01:38:07.000Z", "weekly, resets in 4d"); w.restart(); await looks(w, Date.parse("2027-01-13T01:39:00Z"), 30);
  expect([farWords(w).length, farWords(w)[2]?.includes("until 2027-01-18 01:38 UTC")]).toEqual([3, true]);
  // the row of the stop before is no time of a new one: it is looked for, and then the last change counts
  Object.assign(w.doer, { updatedAt: "2027-01-20T01:38:07.000Z", lastError: goSays("weekly, resets in 4d 1h") });
  await looks(w, Date.parse("2027-01-20T01:39:00Z"), 4); expect(farWords(w)).toHaveLength(3);
  await looks(w, Date.parse("2027-01-20T01:43:00Z"), 10);
  expect([farWords(w).length, farWords(w)[3]?.includes("until 2027-01-24 03:38 UTC")]).toEqual([4, true]);
});

test("the file of the watch: one with no stops reads, and its word on a leg still counts; a damaged stop is left out", async () => {
  const w = await touchedWorld(), path = join(w.dir, ".review-wakes.json"), saved = () => JSON.parse(readFileSync(path, "utf8"));
  await looks(w, day("04:00:00"), 5); expect(farWords(w)).toHaveLength(1);
  const file = saved(), name = "p/m " + DOER;
  // what an older version reads: the same version, and words only on a leg
  expect([file.version, Object.values(file.legs).flatMap((l) => Object.values(l as object)).every((v) => typeof v === "string"), Object.keys(file.stops), file.stops[name].end]).toEqual([1, true, [name], GO_END]);
  for (const stops of [undefined, { [name]: { of: 1, end: "x" }, other: null }, [], "x"]) {
    writeFileSync(path, JSON.stringify({ ...file, stops })); w.restart();
    // it reads a little later than what the word said: the end of the word counts
    reads(w, "2026-12-31T01:41:07.000Z"); await looks(w, day("04:10:00"), 30);
    expect([stops, farWords(w).length, saved().stops[name].end, Object.keys(saved().stops)]).toEqual([stops, 1, GO_END, [name]]);
  }
});

test("a timeline that fails and reads in turn gives a doer on Go no word before the end and no second one after it", async () => {
  for (const order of [["fail", ROW, "empty"], [ROW, "fail", "empty"], ["empty", "fail", ROW]]) for (const again of [false, true]) {
    const w = goWorld(), at = async (ms: number, how: string) => { reads(w, how); if (again) w.restart(); w.box.now = ms; await w.resume(); };
    w.close(); w.doer.updatedAt = LATER;
    let i = 0;
    for (const t of [day("04:00:00"), day("04:01:00"), day("04:02:00"), GO_END - 3 * MIN, GO_END - 2 * MIN, GO_END - MIN]) await at(t, order[i++ % 3]!);
    expect([order, again, doerTold(w)]).toEqual([order, again, 0]);
    // it takes the word and still stands there with the error, as when its turn never came; then it changes once more
    for (let t = GO_END + MIN; t < GO_END + 200 * MIN; t += 7 * MIN) await at(t, order[i++ % 3]!);
    expect([order, again, doerTold(w)]).toEqual([order, again, 1]);
    w.doer.updatedAt = new Date(GO_END + 200 * MIN).toISOString(); w.restart();
    for (const d of [1, 2, 5, 6, 8]) for (const how of order) await at(GO_END + d * 24 * 60 * MIN + 3 * MIN * i++, how);
    expect([order, again, doerTold(w)]).toEqual([order, again, 1]);
    // nor does a row of another error after the word to go on
    w.doer.updatedAt = new Date(GO_END + 9 * 24 * 60 * MIN).toISOString();
    for (const m of [1, 20, 40]) { reads(w, w.doer.updatedAt, "the network was gone"); w.box.now = GO_END + 14 * 24 * 60 * MIN + m * MIN; await w.resume(); }
    expect([order, again, doerTold(w)]).toEqual([order, again, 1]);
  }
});

test("two texts that leave the same end open by a second still mean the same end; the kept end does not move", async () => {
  // the first one came just after an hour was full, the second one just before
  const w = await touchedWorld(), end = Date.parse("2027-01-04T00:00:00Z"), H = 60 * MIN, stop = (at: number, said: string) => { const t = new Date(at).toISOString(); Object.assign(w.doer, { updatedAt: t, lastError: goSays(said) }); reads(w, t); };
  stop(end - 86 * H + 2000, "weekly, resets in 3d 14h"); await looks(w, end - 86 * H + MIN, 5);
  expect([farWords(w).length, farWords(w)[0]?.includes("until 2027-01-04 01:00 UTC")]).toEqual([1, true]);
  stop(end - 72 * H + 1000, "weekly, resets in 2d 23h"); await looks(w, end - 72 * H + MIN, 30);
  expect(farWords(w)).toHaveLength(1);
  await looks(w, end + 5 * MIN, 40); expect(wakes(w)).toHaveLength(1);
  await looks(w, end + 64 * MIN, 10); expect(wakes(w)).toHaveLength(2);
});

test("a word with no answer counts also when an older version dropped the stop; a doer that is gone for a month leaves none", async () => {
  const w = await touchedWorld(), path = join(w.dir, ".review-wakes.json"), saved = () => JSON.parse(readFileSync(path, "utf8")), gone = "p/m eeeeeeee-2222-4222-8222-222222222222";
  w.f.lost = true; await looks(w, day("04:00:00"), 3); expect(farWords(w)).toHaveLength(1);
  const old = { of: "x", at: 1, unit: 1 }, file = { ...saved(), stops: { [gone]: { ...old, end: day("04:00:00") - 31 * 24 * 60 * MIN }, [gone + "f"]: { ...old, end: day("04:00:00") - 29 * 24 * 60 * MIN } } };
  writeFileSync(path, JSON.stringify(file)); w.restart(); w.leg("fourth", "now", "building", "a new one", { by: ME });
  // the row reads a little later than what the word said
  reads(w, "2026-12-31T01:40:07.000Z"); await looks(w, day("04:04:00"), 20);
  expect([farWords(w).length, Object.keys(saved().stops).sort()]).toEqual([1, ["p/m " + DOER, gone + "f"]]);
});

test("when all legs of the doer are known to the lead, the time of the stop is still looked for each minute, and for 5 minutes over a restart", async () => {
  for (const later of [ROW, "fail"]) {
    const w = goWorld(), stops = () => JSON.parse(readFileSync(join(w.dir, ".review-wakes.json"), "utf8")).stops[`p/m ${DOER}`], step = async (n: number) => { for (let i = 0; i < n; i++) { w.box.now += MIN; await w.watch(); } };
    await lateLegs(w); for (const leg of ["first", "second", "third"]) answer(w, leg);
    // it works on after those lines and rests with no fault: the lead hears that, and knows all its legs then
    Object.assign(w.doer, { status: "running", lastError: undefined }); w.box.now = day("01:45:00"); await step(12);
    w.doer.status = "idle"; await step(18);
    const before = wakes(w).length;
    expect(before).toBe(1);
    reads(w, "fail"); Object.assign(w.doer, { status: "error", lastError: GO, updatedAt: "2026-12-31T02:16:07.000Z" });
    for (let i = 0; i < 12 && !stops()?.open; i++) await step(1);
    expect([later, stops().open[1], wakes(w).length]).toEqual([later, w.box.now, before]);
    if (later === ROW) { reads(w, "2026-12-31T02:15:07.000Z"); await step(1); expect(farWords(w)).toHaveLength(1); continue; }
    await step(3); w.restart(); await step(1); expect(farWords(w)).toEqual([]);
    await step(2); expect(farWords(w)).toHaveLength(1);
  }
});

test("a doer on Go that stopped again with other words goes on after that end also when its timeline does not read", async () => {
  const w = goWorld(), again = GO_END + 24 * 60 * MIN;
  w.box.now = GO_END + MIN; await w.resume(); expect(doerTold(w)).toBe(1);
  reads(w, "fail"); Object.assign(w.doer, { updatedAt: new Date(again).toISOString(), lastError: goSays("weekly, resets in 3d 1h") });
  for (const h of [1, 73]) { w.box.now = again + h * 60 * MIN; await w.resume(); }
  expect(doerTold(w)).toBe(1);
  w.box.now = again + 74 * 60 * MIN + MIN; await w.resume(); expect(doerTold(w)).toBe(2);
});

test("a doer on Go that went on and stopped again with the same words goes on once more after the new end", async () => {
  const w = goWorld(), again = GO_END + 24 * 60 * MIN, at = async (ms: number) => { w.box.now = ms; await w.resume(); };
  await at(GO_END + MIN); expect(doerTold(w)).toBe(1);
  reads(w, new Date(again).toISOString()); w.doer.updatedAt = new Date(again).toISOString(); w.restart();
  for (const h of [1, 60, 110]) await at(again + h * 60 * MIN);
  expect(doerTold(w)).toBe(1);
  for (const h of [111, 112, 130]) await at(again + h * 60 * MIN + MIN);
  expect(doerTold(w)).toBe(2);
});

test("two doers of one mission that stop on the same Go limit: the lead hears of each, once", async () => {
  const w = goWorld(), two = "dddddddd-1111-4111-8111-111111111111", other = { ...structuredClone(w.doer), id: two, workspaceId: "w-two", cwd: join(w.dir, "two"), metadata: { mission: { key: "p/m", role: "doer", workspace: "w-two", by: LEAD } } } as PortAgent;
  mkdirSync(other.cwd!); w.rows.push(other); w.book("crew", w.doer, other);
  w.step("decided: doer " + two + " start: by the lead"); w.step("doer worktree: " + other.cwd + " on c for " + two);
  await lateLegs(w); answer(w, "first"); answer(w, "second");
  w.leg("fourth", "now", "building", "its own work", { by: "paseo-ddddddd", worker: two, owner: "paseo-ddddddd" });
  Object.assign(other, { status: "running", lastError: undefined });
  await mails(w, "01:44:30", "02:00:00");
  expect(farWords(w)).toHaveLength(1);
  // the lead heard of the first one: the second one stops after that, and its end is nearly the same
  w.port.timeline = async (id) => ({ whole: true, entries: [{ type: "assistant_message", ...(id === two ? { at: "2026-12-31T02:01:00.000Z", said: other.lastError! } : { at: ROW, said: GO }), error: true }] });
  Object.assign(other, { status: "error", updatedAt: "2026-12-31T02:01:00.000Z", lastError: goSays("weekly, resets in 4d 13h") });
  await mails(w, "02:01:10", "02:40:00");
  const all = farWords(w).join("\n");
  expect([all.split("Doer bbbbbbb stopped on a usage limit until").length - 1, all.split("Doer ddddddd stopped on a usage limit until").length - 1]).toEqual([1, 1]);
});

test("a second doer on the same Go plan that stopped later holds the first one back until the later end", async () => {
  const w = goWorld(), later = { ...structuredClone(w.doer), id: "eeeeeeee-1111-4111-8111-111111111111", workspaceId: "w-other", labels: { project: "p", mission: "other", role: "doer" }, updatedAt: "2026-12-31T05:38:07.000Z", lastUserMessageAt: "2026-12-31T05:00:00.000Z" };
  w.rows.push(later);
  w.port.timeline = async (id) => ({ whole: true, entries: [{ type: "assistant_message", at: id === later.id ? later.updatedAt : "2026-12-31T01:38:07.000Z", error: true, said: GO }] });
  w.box.now = GO_END + MIN; await w.resume();
  expect(doerTold(w)).toBe(0);
  w.box.now = GO_END + 4 * 60 * MIN + MIN; await w.resume();
  expect(doerTold(w)).toBe(1);
});
