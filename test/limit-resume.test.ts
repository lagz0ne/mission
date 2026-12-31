// Work goes on by itself when a stated usage limit ends (mission/mediator-2, leg limit-resume, 12-31). On 12-31 a doer and its
// reviewer stopped at 01:38 on a limit that said "resets 3:40am (UTC)". Paseo closed both after an idle hour, and nobody told
// them to go on at 03:40. Until then their lead got the same recovery message three times, once for each leg.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resting } from "../server/doer-heal.ts";
import { moveFiles } from "../server/interrupt.ts";
import { keepMail } from "../server/mediator.ts";
import { keepAccounts } from "../server/rotation.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const LEAD = "aaaaaaaa-1111-4111-8111-111111111111", DOER = "bbbbbbbb-1111-4111-8111-111111111111", READER = "cccccccc-1111-4111-8111-111111111111";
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
  const f = { queued: false, room: false }, sent: { to: string; text: string; from: string; at: string }[] = [], moved: string[] = [], logs: string[] = [];
  const port = { agents: async () => structuredClone(rows), queued: async () => f.queued, workspaces: async () => rows.map((a) => ({ id: a.workspaceId, dir: a.cwd })), messageSeen: async () => false,
    providers: async () => ["claude", "other"], providerBases: async () => ({ other: "claude" }), providerModes: async () => ({ other: ["auto"], claude: ["auto"] }),
    // the lead's account has no room for another one
    usage: async () => [["claude", box.now < day("03:40:00") ? 100 : 5], ["other", f.room ? 10 : 99]].map(([id, usedPct]) => ({ id, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] })),
    switchProvider: async (to: string) => { moved.push(to); },
    send: async (to: string, text: string, how: { from: string }) => { sent.push({ to: rows.find((a) => a.id === to)!.labels.role!, text, from: how.from, at: iso().slice(11, 16) }); return {}; } } as unknown as PaseoPort;
  const cfg: Config = { projects: { p: dir }, ledgerDir: dir, lead: "claude", mode: "", thinking: "", reporterThinking: "", ctxMax: 1, checkTimeout: "1", checkTimeoutRun: "1", home: dir, paseoHome: dir, claudeHome: dir, cacheDir: dir, worktrees: {},
    rotation: { accounts: ["claude", "other"], switchAt: 95 }, rotationStrategy: { fallback: "same-family-first", running: "interrupt", recover: "stay" } } as Config;
  const accounts = () => keepAccounts({ cfg, moves: moveFiles(dir), say: (l) => logs.push(l), now: () => box.now, everyMs: 0, ports: async () => ({ ports: [{ id: "home", name: "home", port }], close: async () => {} }) });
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
const mails = async (w: ReturnType<typeof world>, from: string, to: string) => { for (let t = day(from); t <= day(to); t += 10_000) { w.box.now = t; const had = w.sent.length; await w.watch(); if (w.sent.length > had) t += 20_000; } };
/** Three legs that each came at a time of its own while the lead worked, as on 12-31: each has a clock of its own then. */
const lateLegs = async (w: ReturnType<typeof world>) => {
  w.box.now = day("01:31:00"); w.restart();
  w.doer.status = w.lead.status = "running";
  await mails(w, "01:31:00", "01:31:20"); w.leg("first", "now", "ready", "ready for check 43408479");
  await mails(w, "01:31:30", "01:31:40"); w.leg("second", "now", "ready", "ready for check " + SHA);
  await mails(w, "01:31:50", "01:32:10"); w.leg("third", "now", "building", "design only");
  await mails(w, "01:32:20", "01:38:00"); w.doer.status = "error";
  await mails(w, "01:38:10", "01:44:20"); w.lead.status = "idle";
};
const wakes = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.from === "mission").map((s) => s.to + " " + s.at);

test("while the doer waits for a stated end its lead gets no recovery message, and then one for all its legs", async () => {
  const w = world();
  await lateLegs(w);
  await mails(w, "01:44:30", "02:38:20"); w.close();
  await mails(w, "02:38:30", "03:39:50");
  expect(wakes(w)).toEqual([]);
  await mails(w, "03:40:00", "04:30:00");
  expect(wakes(w)).toEqual(["lead 03:43"]);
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
    await lateLegs(w); change(w);
    await mails(w, "01:44:30", "01:46:00");
    expect([what, wakes(w).length > 0]).toEqual([what, true]);
  }
});

test("a doer that goes on before the end is news again when it rests, and a new line of another writer waits as well", async () => {
  const w = world();
  await lateLegs(w);
  await mails(w, "01:44:30", "02:00:00");
  // moved by a person to another account, where it ends its turn
  w.doer.lastError = undefined; w.doer.updatedAt = new Date(day("02:01:00")).toISOString();
  await mails(w, "02:01:00", "02:20:00");
  expect(wakes(w)).toHaveLength(1);
  const x = world();
  await lateLegs(x);
  await mails(x, "01:44:30", "02:00:00");
  x.leg("fourth", "now", "ready", "ready for check deadbeef");
  await mails(x, "02:00:10", "03:42:50");
  expect(wakes(x)).toEqual([]);
  await mails(x, "03:43:00", "04:30:00");
  expect(wakes(x)).toEqual(["lead 03:43"]);
});
