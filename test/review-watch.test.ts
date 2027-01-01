// What wakes a lead at rest ("Mission recovery", server/review-watch.ts): something new on a leg, once, through the mediator's
// looks over a real ledger file (mission/mediator-2, leg wake-repeats, 12-28).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { legs, type Line } from "../server/core/ledger.ts";
import { keepMail } from "../server/mediator.ts";
import { transition } from "../shared/review.ts";
import type { PaseoPort, PortAgent } from "../src/mission/types.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const LEAD = "aaaaaaaa-1111-4111-8111-111111111111", DOER = "bbbbbbbb-1111-4111-8111-111111111111", ME = "paseo-aaaaaaa", HIS = "paseo-bbbbbbb", MIN = 60_000;

/** One mission with its lead and a doer, both at rest, and a controller that can start again: only its files stay. */
function world(old: (w: { lead: Edit; doer: Edit }) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "wake-repeats-")), file = join(dir, "p", "s.jsonl"), lines: Line[] = [];
  roots.push(dir);
  mkdirSync(join(dir, "p"));
  const box = { now: Date.parse("2026-12-28T04:00:00Z") }, iso = () => new Date(box.now).toISOString().slice(0, 19) + "Z";
  const agent = (id: string, role: string): PortAgent => ({ id, status: "idle", title: "", cwd: "/", createdAt: "", updatedAt: iso(), background: false, workspaceId: "w",
    labels: { role, project: "p", mission: "s" }, metadata: { mission: { role, key: "p/s" } } });
  const lead = agent(LEAD, "lead"), doer = agent(DOER, "doer"), sent: string[] = [], words: string[] = [], asked: string[] = [], chat = new Set<string>(), said: string[] = [], from = new Set<string>();
  const f = { rows: [lead, doer], send: "ok" as "ok" | "lost" | "late", reads: 0, chat: true, fault: 0, silent: [] as string[], at: {} as Record<string, string> };
  const port = { agents: async () => { f.reads++; if (f.fault > 0) { f.fault--; throw new Error("the daemon does not answer"); } return structuredClone(f.rows); },
    silent: async () => f.silent,
    messageSeen: async (_: string, id: string) => { asked.push(id); if (!f.chat) throw new Error("Failed to look for the message"); return chat.has(id); },
    send: async (id: string, text: string, how: { messageId: string; from: string }) => {
      // the goal check on work that stands still is another one (goal-loop.test.ts)
      if (text.startsWith("Mission goal check")) return {};
      from.add(how.from);
      if (f.send !== "lost") { chat.add(how.messageId); words.push(text); sent.push(id === LEAD ? "lead" : "doer"); }
      if (f.send !== "ok") throw new Error("Failed to send message: the daemon does not answer");
      return {};
    } } as unknown as PaseoPort;
  const open = () => keepMail({ cfg: () => ({ mediator: "on" }), ledgerDir: dir, everyMs: 0, now: () => box.now, say: (l) => { said.push(l); },
    port: async () => ({ port, owner: (id: string) => f.at[id] ?? "home", hostOf: (s: string) => s, isHost: () => true, leadHosts: () => [], at: () => port, tokened: () => false, close: async () => {} }) });
  let k: ReturnType<typeof open> | undefined;
  /** a line as the commands write it, by the lead or the doer */
  const put = (by: string, role: "lead" | "doer") => (change: Line, at = by): void => {
    const batch = change.kind === "step" ? [{ ...change, t: iso(), by: at }] : transition(lines, legs(lines), { ...change, by: at, t: iso() }, role, DOER, () => true, (why) => { throw new Error(why); }, true);
    lines.push(...batch);
    appendFileSync(file, batch.map((l) => JSON.stringify(l) + "\n").join(""));
  };
  const edits = { lead: put(ME, "lead"), doer: put(HIS, "doer") };
  old(edits);
  return { dir, file, box, from, sent, words, asked, chat, said, f, ...edits, stop: () => { k = undefined; },
    look: async (min = 2) => { box.now += min * MIN; k ??= open(); await k.look(); },
    /** the doer took a turn that ends now */
    works: () => { doer.updatedAt = doer.lastUserMessageAt = new Date(box.now).toISOString(); }, changed: () => { doer.updatedAt = new Date(box.now).toISOString(); } };
}
type Edit = (change: Line, at?: string) => void;
const leg = (leg: string, state: string, text = leg, more: Line = {}): Line => ({ kind: "leg", leg, state, text, ...more });

test("a line that the lead wrote itself does not wake it, on a leg with no doer, with one at rest, or that waits; nothing is read of the agents for it again and again", async () => {
  for (const by of [ME, ME + "@box"]) {
    const w = world();
    await w.look();
    w.lead(leg("a", "next"), by); w.lead(leg("b", "now"), by); w.lead(leg("c", "next", "c", { waits: "b" }), by);
    // as mission/app had it: its own words on a leg that has a review mark and no doer
    appendFileSync(w.file, JSON.stringify({ t: new Date(w.box.now).toISOString(), by, ...leg("d", "now", "Release 47 is checked"), review: "building" }) + "\n");
    for (const _ of [1, 2, 3]) await w.look();
    const reads = w.f.reads;
    for (const _ of [1, 2, 3]) await w.look();
    expect([w.sent, w.f.reads]).toEqual([[], reads]);
    // it finishes what c waited for
    w.lead(leg("b", "done"), by);
    await w.look();
    expect(w.sent).toEqual([]);
  }
});

test("a leg that a doer takes and then leaves, returned work, and a line of another writer wake the lead, each once", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next"));
  await w.look();
  w.doer(leg("a", "now", "build"));  w.f.rows[1]!.status = "running";
  await w.look(); await w.look();
  expect(w.sent).toEqual([]);
  w.f.rows[1]!.status = "idle"; w.works();
  await w.look(); await w.look();
  expect(w.sent).toEqual(["lead"]);
  w.doer(leg("a", "now", "ready for check deadbeef"));
  await w.look(); await w.look();
  expect(w.sent).toEqual(["lead", "lead"]);
  // sent back: the lead's word; what the human then writes on it is not
  w.lead(leg("a", "next", "not yet"));
  await w.look();
  expect(w.sent).toHaveLength(2);
  w.lead(leg("a", "next", "first do this"), "human");
  await w.look(); await w.look();
  expect(w.sent).toHaveLength(3);
});

test("a leg that waits, written by the lead, wakes it when another one ends what it waits for", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next")); w.lead(leg("b", "next", "b", { waits: "a" }));
  await w.look();
  w.lead(leg("a", "done"), "human");
  await w.look(); await w.look();
  expect(w.sent).toEqual(["lead"]);
});

test("what another one wrote on a leg that is waited on is news when it came after the lead's own line, each time", async () => {
  const w = world();
  await w.look();
  // done by the human before the lead wrote b: the lead knew
  w.lead(leg("a", "next")); w.lead(leg("a", "done"), "human"); w.lead(leg("b", "next", "b", { waits: "a" }));
  await w.look(); await w.look();
  expect(w.sent).toEqual([]);
  // opened again by the lead, and done by the human again
  for (const n of [1, 2]) {
    w.lead(leg("a", "next", "again " + n));
    await w.look();
    expect(w.sent).toHaveLength(n - 1);
    w.lead(leg("a", "done"), "human");
    await w.look(); await w.look();
    expect(w.sent).toHaveLength(n);
  }
  w.lead(leg("a", "next", "a last time")); await w.look(); w.lead(leg("a", "done"));
  await w.look(); await w.look();
  expect(w.sent).toHaveLength(2);
});

test("a cut leg tells its doer to stop, whoever cut it, once", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
  w.f.rows[1]!.status = "running";
  await w.look();
  w.lead(leg("a", "cut"));
  await w.look(); await w.look();
  expect(w.sent).toEqual(["doer"]);
  // both words are the controller's, not the human's
  w.lead(leg("b", "next"), "human");
  await w.look();
  expect([w.sent, [...w.from]]).toEqual([["doer", "lead"], ["mission"]]);
});

test("a cut leg says stop for its own line only: not for what comes on a leg it once waited on, and again when it is cut anew", async () => {
  const cutOne = ({ lead, doer }: { lead: Edit; doer: Edit }): void => { lead(leg("a", "done")); lead(leg("b", "next", "b", { waits: "a" })); doer(leg("b", "now", "build")); lead(leg("b", "cut")); };
  const w = world(), before = world(cutOne);
  await w.look();
  cutOne(w);
  await w.look();
  expect(w.sent).toEqual(["doer"]);
  await before.look();
  for (const x of [w, before]) for (const state of ["now", "done"]) { x.lead(leg("a", state)); for (const _ of [1, 2, 3]) await x.look(); }
  // cut before the first start of this version: nothing is said of it at all
  expect([w.sent, before.sent]).toEqual([["doer"], []]);
  w.lead(leg("b", "next", "again")); w.doer(leg("b", "now", "build")); w.lead(leg("b", "cut"));
  for (const _ of [1, 2, 3]) await w.look();
  expect(w.sent).toEqual(["doer", "doer"]);
});

test("the same words on two legs that are waited on, in one second, are two lines", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next")); w.lead(leg("b", "done")); w.lead(leg("c", "next", "c", { waits: "a,b" }));
  await w.look();
  w.lead(leg("a", "done", "approved"), "human");
  await w.look(0);
  expect(w.sent).toEqual(["lead"]);
  w.lead(leg("b", "done", "approved"), "human");
  for (const _ of [1, 2, 3]) await w.look();
  expect(w.sent).toEqual(["lead", "lead"]);
});

test("the lead wrote on its doer's leg last: a doer that then works and rests, or goes, wakes it; one that was at rest or gone already, or that it stopped itself, does not", async () => {
  const cases: [string, (w: ReturnType<typeof world>) => Promise<void> | void, number][] = [
    ["at rest since before", () => {}, 0],
    ["worked after it and rests", async (w) => { w.f.rows[1]!.status = "running"; await w.look(); w.f.rows[1]!.status = "idle"; w.works(); }, 1],
    ["worked after it, between two looks of this", (w) => { w.box.now += MIN; w.works(); }, 1],
    ["its turn, begun before it, ended before the first look", (w) => { w.box.now += MIN; w.changed(); }, 1],
    ["at rest, and the human opened its chat", async (w) => { await w.look(); w.changed(); }, 0],
    ["worked after it, and is closed", (w) => { w.box.now += MIN; w.works(); w.f.rows[1]!.status = "closed"; }, 1],
    ["gone after it", async (w) => { await w.look(); w.f.rows.pop(); }, 1],
    ["gone after it, over a restart", async (w) => { await w.look(); w.stop(); w.f.rows.pop(); }, 1],
    ["gone before it: the watch cannot know when it went", (w) => { w.f.rows.pop(); }, 1],
    ["not listed in one look, then there, at rest", async (w) => { const [doer] = w.f.rows.splice(1); await w.look(); w.f.rows.push(doer!); }, 0],
    ["not listed in one look, then it worked and rests", async (w) => { const [doer] = w.f.rows.splice(1); await w.look(); w.f.rows.push(doer!); w.works(); }, 1],
    ["stopped by the lead", async (w) => { await w.look(); w.lead({ kind: "step", stream: "-", text: "decided: doer " + DOER + " stop: done here" }); w.f.rows.pop(); }, 0],
    ["returned its work, and was stopped by the lead then", async (w) => { w.doer(leg("a", "now", "ready for check deadbeef")); w.lead({ kind: "step", stream: "-", text: "decided: doer " + DOER + " stop: done here" }); w.f.rows.pop(); }, 1],
    ["stopped by the human", async (w) => { await w.look(); w.lead({ kind: "step", stream: "-", text: "decided: doer " + DOER + " stop: done here" }, "human"); w.f.rows.pop(); }, 1]];
  for (const [what, then, n] of cases) {
    const w = world();
    await w.look();
    w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
    w.f.rows[1]!.status = "running";
    await w.look();
    w.f.rows[1]!.status = "idle"; w.works();
    w.box.now += MIN;
    w.lead(leg("a", "now", "half of it is good"));
    await then(w);
    // twice ten minutes, and the looks between
    for (const _ of Array(14)) await w.look();
    // the goal check on work that stands still is another one (goal-loop.test.ts)
    expect([what, w.words.filter((x) => !x.startsWith("Mission goal check")).length]).toEqual([what, n]);
  }
});

test("a doer whose host does not answer is not taken as gone: the lead is woken when that host answers without it", async () => {
  // who wrote the leg's last line (the doer: its take, while its turn runs), which host is silent, and whether the controller starts again then
  for (const last of ["lead", "doer"]) for (const silent of ["x", "y"]) for (const again of [false, true]) {
    const w = world(), wakes = () => w.words.filter((x) => x.startsWith("Mission recovery")).length;
    w.f.at = { [DOER]: "x" };
    await w.look();
    w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
    w.f.rows[1]!.status = "running";
    await w.look();
    if (last === "lead") { w.f.rows[1]!.status = "idle"; w.works(); w.box.now += MIN; w.lead(leg("a", "now", "half of it is good")); }
    w.f.rows.pop(); w.f.silent = [silent];
    if (again) w.stop();
    for (const _ of Array(14)) await w.look();
    expect([last, silent, again, wakes()]).toEqual([last, silent, again, silent === "x" ? 0 : 1]);
    w.f.silent = [];
    for (const _ of Array(14)) await w.look();
    expect([last, silent, again, wakes()]).toEqual([last, silent, again, 1]);
  }
});

test("where a builder is gets noted also while the lead can not be reached", async () => {
  const w = world(), wakes = () => w.words.filter((x) => x.startsWith("Mission recovery")).length;
  w.f.at = { [DOER]: "x" };
  await w.look();
  w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
  w.f.rows[1]!.status = "running";
  await w.look();
  w.f.rows[1]!.status = "idle"; w.works(); w.box.now += MIN; w.lead(leg("a", "now", "half of it is good"));
  // the builder's host answers without it while the lead is not listed, and is silent after that
  const [lead] = w.f.rows.splice(0);
  await w.look();
  w.f.rows = [lead!]; w.f.silent = ["x"];
  for (const _ of Array(14)) await w.look();
  expect(wakes()).toBe(1);
});

test("a copy that this machine goes on showing does not make a builder on a silent host one that rests", async () => {
  const w = world(), wakes = () => w.words.filter((x) => x.startsWith("Mission recovery")).length;
  w.f.at = { [DOER]: "x" };
  await w.look();
  w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
  w.f.rows[1]!.status = "running";
  await w.look();
  w.f.rows[1]!.status = "idle"; w.works(); w.box.now += MIN; w.lead(leg("a", "now", "half of it is good"));
  // it worked after that line; its host is silent, and the list of this machine still has the copy, at rest
  w.box.now += MIN; w.works();
  w.f.at = {}; w.f.silent = ["x"];
  for (const _ of Array(14)) await w.look();
  expect(wakes()).toBe(0);
  w.f.at = { [DOER]: "x" }; w.f.silent = [];
  for (const _ of Array(14)) await w.look();
  expect(wakes()).toBe(1);
});

test("a blocker or a question of a doer reaches the lead once while the doer's host is silent", async () => {
  for (const what of ["blocked: no key for the host", "question: A or B?"]) {
    const w = world(), wakes = () => w.words.filter((x) => x.startsWith("Mission recovery"));
    w.f.at = { [DOER]: "x" };
    await w.look();
    w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
    w.f.rows[1]!.status = "running";
    await w.look();
    w.doer({ kind: "note", leg: "a", text: what });
    // the link is lost before the next look
    const [doer] = w.f.rows.splice(1); w.f.silent = ["x"];
    for (const _ of Array(14)) await w.look();
    expect([what, wakes().map((x) => x.includes("a blocker or a question on: a"))]).toEqual([what, [true]]);
    w.f.rows.push(doer!); w.f.silent = [];
    for (const _ of Array(14)) await w.look();
    expect([what, wakes().length, w.words.filter((x) => x.startsWith("Mission report"))]).toEqual([what, 1, []]);
  }
});

test("a correction of the human that the lead wrote down is the lead's own line, though the leg's new line names the doer", async () => {
  for (const [by, n] of [[ME, 0], [HIS, 1]] as const) {
    const w = world();
    await w.look();
    w.lead(leg("a", "next")); w.doer(leg("a", "now", "build"));
    await w.look();
    const had = w.sent.length;
    (by === ME ? w.lead : w.doer)({ kind: "note", leg: "a", text: "human: use the other colour" });
    await w.look(); await w.look();
    expect([by, w.sent.length - had]).toEqual([by, n]);
  }
});

test("a send that got no answer is not made again when the chat has it, also when another leg came meanwhile or the controller started again", async () => {
  for (const restart of [false, true]) {
    const w = world();
    await w.look();
    w.lead(leg("a", "next"), "human");
    w.f.send = "late";
    await w.look();
    expect(w.sent).toEqual(["lead"]);
    w.f.send = "ok";
    if (restart) w.stop();
    for (const _ of Array(30)) await w.look();
    expect([restart, w.sent, w.asked.length]).toEqual([restart, ["lead"], 1]);
    // the next one is a wake of its own
    w.lead(leg("b", "next"), "human");
    await w.look(); await w.look();
    expect(w.sent).toEqual(["lead", "lead"]);
  }
});

test("a send that got no answer and is not in the chat, or whose chat does not read, goes again half an hour later; the word to stop goes again after 5 minutes", async () => {
  for (const chat of [true, false]) for (const [who, before, after] of [["lead", 28, 34], ["doer", 4, 8]] as const) {
    const w = world();
    w.f.chat = chat;
    await w.look();
    w.lead(leg("a", "next"), who === "lead" ? "human" : ME);
    if (who === "doer") { w.doer(leg("a", "now", "build")); w.f.rows[1]!.status = "running"; w.lead(leg("a", "cut")); }
    w.f.send = "lost";
    await w.look(0);
    w.f.send = "ok";
    for (let i = 0; i < before; i += 2) await w.look();
    expect([who, w.sent]).toEqual([who, []]);
    for (let i = before; i < after; i += 2) await w.look();
    expect([who, w.sent]).toEqual([who, [who]]);
    expect(new Set(w.asked).size).toBe(1);
  }
});

test("what was sent is known after a restart, and also when the ledger was written again", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next"), "human");
  await w.look();
  expect(w.sent).toEqual(["lead"]);
  w.stop();
  await w.look(); await w.look();
  const text = readFileSync(w.file, "utf8");
  writeFileSync(w.file, JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "human", kind: "note", leg: "x", text: "a line more" }) + "\n" + text);
  w.stop();
  await w.look(); await w.look();
  expect(w.sent).toEqual(["lead"]);
  // its file holds no word of a leg
  const kept = readFileSync(join(w.dir, ".review-wakes.json"), "utf8");
  expect(kept).toContain("p/s/a");
  expect(kept).not.toContain("paseo-");
});

test("the first start of this version wakes nobody for a line from before it; what comes after it does", async () => {
  const before = ({ lead, doer }: { lead: Edit; doer: Edit }) => {
    lead(leg("a", "next"), "human"); lead(leg("b", "next")); doer(leg("b", "now", "build")); lead(leg("c", "next")); doer(leg("c", "now", "build")); doer(leg("c", "now", "ready for check deadbeef"));
    lead(leg("d", "next")); doer(leg("d", "now", "build")); lead(leg("d", "cut")); lead(leg("e", "next", "e", { waits: "a" }), "human");
  };
  for (const damaged of [false, true]) {
    const w = world(before);
    if (damaged) writeFileSync(join(w.dir, ".review-wakes.json"), "{");
    for (const _ of Array(10)) await w.look();
    expect([damaged, w.sent, existsSync(join(w.dir, ".review-wakes.json"))]).toEqual([damaged, [], true]);
    // the doer of b works on and rests
    w.works();
    for (const _ of Array(6)) await w.look();
    expect(w.sent).toEqual(["lead"]);
    // the old leg a is done, and e waited for it
    w.lead(leg("a", "done"), "human");
    await w.look(); await w.look();
    expect(w.sent).toEqual(["lead", "lead"]);
  }
});

test("a late word that a send arrived says nothing of a line that came after it", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next", "one"), "human");
  w.f.send = "late"; w.f.chat = false;
  await w.look();
  w.f.send = "ok";
  w.lead(leg("a", "next", "two"), "human");
  await w.look();
  expect(w.sent).toEqual(["lead", "lead"]);
  w.f.chat = true;
  for (const _ of Array(10)) await w.look();
  expect(w.sent).toEqual(["lead", "lead"]);
});

test("a late word that a send arrived says nothing of what came after it on a leg that is waited on", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next")); w.lead(leg("b", "next", "b", { waits: "a" }));
  await w.look();
  w.lead(leg("a", "done"), "human");
  w.f.send = "late"; w.f.chat = false;
  await w.look();
  w.f.send = "ok";
  w.lead(leg("a", "next", "not yet"), "human"); w.lead(leg("a", "done", "now it is"), "human");
  await w.look();
  expect(w.sent).toEqual(["lead", "lead"]);
  w.f.chat = true;
  for (const _ of Array(10)) await w.look();
  expect(w.sent).toEqual(["lead", "lead"]);
});

test("a damaged entry in the file of the watch is dropped, and the rest holds", async () => {
  const w = world(), kept = join(w.dir, ".review-wakes.json"), out = { id: "x", key: "p/s", agent: LEAD, at: 1, cut: false, legs: [] };
  await w.look();
  w.lead(leg("a", "next"), "human");
  await w.look();
  const bad = [{ out: [null, 5, { key: "p/s" }, { ...out, at: "now" }, { ...out, at: 9e99 }, { ...out, legs: [null] }] }, { legs: { "p/s/x": null, "p/s/c": { told: 5 } } }];
  for (const [i, more] of bad.entries()) {
    w.stop();
    const good = JSON.parse(readFileSync(kept, "utf8"));
    writeFileSync(kept, JSON.stringify({ ...good, ...more, legs: { ...good.legs, ...more.legs } }));
    await w.look(); await w.look();
    expect(w.sent).toHaveLength(1 + i);
    w.lead(leg("bc"[i]!, "next"), "human");
    await w.look();
    expect(w.sent).toHaveLength(2 + i);
  }
});

test("a fault in the watch of one mission does not end the look for the next", async () => {
  const w = world(), push = w.said.push.bind(w.said);
  await w.look();
  w.lead(leg("a", "next"), "human");
  writeFileSync(join(w.dir, "p", "a.jsonl"), readFileSync(w.file));
  w.f.fault = 1;
  w.said.push = (l) => { if (l.startsWith("review watch for p/a")) throw new Error("no room for a line"); return push(l); };
  await w.look();
  expect([w.f.fault, w.sent]).toEqual([0, ["lead"]]);
  expect(w.said).toEqual(["review watch: p/a: no room for a line; the other missions go on"]);
});

test("what a look saw and could not keep is written at the next look, also when nothing changed since", async () => {
  const w = world(({ lead }) => lead(leg("z", "next"))), kept = join(w.dir, ".review-wakes.json"), tmp = kept + "." + process.pid + ".tmp";
  await w.look();
  w.lead(leg("a", "next")); w.doer(leg("a", "now", "build")); w.lead(leg("a", "now", "half of it is good"));
  w.f.rows[1]!.status = "running";
  mkdirSync(tmp);
  await w.look();
  expect(readFileSync(kept, "utf8")).not.toContain("ran");
  rmSync(tmp, { recursive: true });
  await w.look();
  expect(readFileSync(kept, "utf8")).toContain("ran");
  w.stop(); w.f.rows[1]!.status = "idle";
  for (const _ of Array(6)) await w.look();
  expect(w.sent).toEqual(["lead"]);
});

test("nothing is sent when it cannot be kept, and it goes when that is over", async () => {
  const w = world();
  await w.look();
  w.lead(leg("a", "next"), "human");
  rmSync(join(w.dir, ".review-wakes.json"), { force: true });
  mkdirSync(join(w.dir, ".review-wakes.json"));
  await w.look();
  expect(w.sent).toEqual([]);
  expect(w.said.some((l) => l.includes("review watch for p/s waits"))).toBe(true);
  rmSync(join(w.dir, ".review-wakes.json"), { recursive: true });
  await w.look();
  expect(w.sent).toEqual(["lead"]);
});
