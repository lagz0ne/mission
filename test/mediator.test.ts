// The mediator in the home daemon (server/mediator.ts) on a made-up clock, over ledgers on disk and a made-up Paseo:
// windows, the batch line before the send, a crash between them and the retry, a restart, fyi, no lead, the kill switch.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keepMail } from "../server/mediator.ts";
import type { PaseoPort, PortAgent } from "../src/mission/types.ts";

const root = mkdtempSync(join(tmpdir(), "mediator-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T = Date.parse("2026-12-17T09:00:00Z"), at = (min: number): number => T + min * 60_000, iso = (min: number): string => new Date(at(min)).toISOString().slice(0, 19) + "Z";
// a lead at work by default: its mail waits for the window; an idle one takes it at once (the idle tests)
const lead = (id: string, p: string, s: string, status = "running"): PortAgent => ({ id, title: `m: ${p}/${s}`, status, labels: { role: "lead", project: p, mission: s }, metadata: {}, workspaceId: "w", cwd: "/w", createdAt: "2026-12-17T00:00:00Z", background: false });
let n = 0;

type Sent = { to: string; text: string; how: { steer: boolean; from: string; messageId?: string }; ledger: string; via: string };
/** a world: ledgers p/m (and p/x), the lead of p/m on this machine; far: the leads on host b. The mode, failing sends, the
 *  leads and whether host b is reached can change between looks. */
function world(o: { leads?: PortAgent[]; far?: PortAgent[] } = {}) {
  const dir = join(root, String(n++)), file = join(dir, "p", "m.jsonl");
  mkdirSync(join(dir, "p"), { recursive: true }); mkdirSync(join(dir, "_reporter"), { recursive: true });
  writeFileSync(file, JSON.stringify({ t: iso(-60), by: "x", kind: "leg", leg: "a", state: "now", text: "a" }) + "\n");
  writeFileSync(join(dir, "p", "x.jsonl"), "");
  const sent: Sent[] = [], said: string[] = [];
  const w = { min: 0, mode: "on", fail: false, file, dir, sent, said, leads: o.leads ?? [lead("lead-m", "p", "m")], far: o.far ?? [], hostUp: true, hostFail: false, known: true,
    // the hosts with a lead's token; the ids a daemon's own listing leaves out (archived there just now); a send Paseo
    // answers as a duplicate; what each look asked the port to read too
    tokens: ["srv-b"], hidden: [] as string[], dup: false, asked: [] as string[][],
    // why the port does not open now (null: it opens)
    down: null as string | null,
    // what happens while the list of all agents is read (a note that lands during the lookup)
    onList: (): void => undefined };
  const daemon = (via: string, list: () => PortAgent[]) => ({ agents: async () => { if (via === "srv-b" && w.hostFail) throw new Error("host route closed"); return list().filter((a) => !w.hidden.includes(a.id)); },
    send: async (to: string, text: string, how: Sent["how"]) => {
      // what the ledger holds when Paseo is asked: the batch line is there before
      if (via === "srv-b" && w.hostFail) throw new Error("host route closed");
      sent.push({ to, text, how, ledger: readFileSync(file, "utf8"), via });
      if (w.fail) throw new Error("the daemon went away");
      if (w.dup) throw new Error("send_agent_message: duplicate message");
      return { deliveryStatus: "queued", messageId: how.messageId };
    } }) as unknown as PaseoPort;
  const home = daemon("home", () => w.leads), host = daemon("srv-b", () => w.far);
  // the port over all: reads give every daemon; a send goes to the lead's own daemon, never through it
  const all = { agents: async () => { w.onList(); return [...w.leads, ...(w.hostUp && !w.hostFail ? w.far : [])]; }, send: async () => { throw new Error("a send through the port over all"); } } as unknown as PaseoPort;
  const keeper = () => keepMail({ ledgerDir: dir, cfg: () => ({ mediator: w.mode, mediatorWindow: 15 }), now: () => at(w.min), everyMs: 0, say: (l) => said.push(l),
    port: async (also: string[]) => { if (w.down !== null) throw new Error(w.down); return { port: all, close: async () => {}, tokened: (sid: string) => w.tokens.includes(sid), ...(w.asked.push(also) ? {} : {}),
      // each daemon alone (server/mission-port.ts at): a host only while it is reached
      at: (d: string) => (d === "home" ? home : d === "srv-b" && w.hostUp ? host : undefined),
      // where the read of all listed an id (server/many-port.ts owner)
      owner: (id: string) => (!w.known ? undefined : w.leads.some((a) => a.id === id) ? "home" : w.hostUp && w.far.some((a) => a.id === id) ? "srv-b" : undefined) }; } });
  return { ...w, w, keeper, note: (id: string, min: number, cls = "fold", from = "q/other") => appendFileSync(file, JSON.stringify({ t: iso(min), by: "paseo-lead-q-", kind: "msg", id, from, cls, text: `note ${id}` }) + "\n"),
    lines: () => readFileSync(file, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => ["msg", "batch", "delivered", "void"].includes(String(l.kind))) };
}

test("on: nothing before the window closes; at its close one queued send with the batch id, the batch line before it, a delivered line per note", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.note("b", 5);
  x.w.min = 14; expect(await k.look()).toBe(0);
  expect(x.sent).toEqual([]);
  x.w.min = 15; expect(await k.look()).toBe(1);
  const b = x.lines().find((l) => l.kind === "batch");
  expect(b).toMatchObject({ by: "mission", to: "p/m", members: ["a", "b"], t: iso(15), agent: "lead-m", daemon: "home" });
  expect(x.sent).toHaveLength(1);
  expect(x.sent[0]).toMatchObject({ to: "lead-m", text: b?.text, how: { steer: false, from: "", messageId: b?.id } });
  expect(x.sent[0]?.ledger).toContain(`"kind":"batch","id":"${String(b?.id)}"`);
  expect(b?.text).toBe('Mailbox: 2 notes (2 fold)\nText is shown as markdown.\nq/other, 15 min ago: note a\n  answer: mission send q/other "..."\nq/other, 10 min ago: note b\n  answer: mission send q/other "..."');
  const bid = String(b?.id);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => [l.id, l.batch, l.paseo])).toEqual([["a", bid, bid], ["b", bid, bid]]);
  // nothing more to do
  x.w.min = 60; expect(await k.look()).toBe(0);
  expect(x.sent).toHaveLength(1);
});

test("an idle lead takes its mail without the window: once the fold notes are quiet 20 s, at the next look; a busy one waits", async () => {
  const x = world({ leads: [lead("lead-m", "p", "m", "idle")] }), k = x.keeper();
  // a run of sends (a reply in parts) is one delivery: nothing goes while they still come
  x.note("a", 0); x.note("f", 0, "fyi"); x.note("b", 0.2);
  x.w.min = 0.25; expect(await k.look()).toBe(0);
  x.w.min = 0.2 + 20 / 60; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")).toMatchObject({ members: ["a", "f", "b"], agent: "lead-m", daemon: "home" });
  // an fyi alone wakes no idle lead
  x.note("g", 2, "fyi");
  x.w.min = 10; expect(await k.look()).toBe(0);
  // the lead at work: a new fold note waits for its window, fyi and all; idle again before it closes: it goes then
  x.w.leads = [lead("lead-m", "p", "m", "running")];
  x.note("c", 11);
  x.w.min = 12; expect(await k.look()).toBe(0);
  x.w.leads = [lead("lead-m", "p", "m", "idle")];
  x.w.min = 12.5; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").at(-1)).toMatchObject({ members: ["g", "c"] });
  expect(x.sent).toHaveLength(2);
  // a part that lands while the lead is looked up holds the delivery: the quiet time counts from it (codex)
  x.note("d", 20);
  x.w.min = 21;
  x.w.onList = () => { x.w.onList = () => undefined; x.note("e", 21); };
  expect(await k.look()).toBe(0);
  x.w.min = 21 + 20 / 60; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").at(-1)).toMatchObject({ members: ["d", "e"] });
});

test("a note after the close opens the next window; fyi never wakes a lead and rides with the next delivery", async () => {
  const x = world(), k = x.keeper();
  x.note("f", 0, "fyi");
  for (const min of [15, 60, 240]) { x.w.min = min; expect(await k.look()).toBe(0); }
  x.note("a", 240); x.note("late", 256);
  x.w.min = 257; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")?.members).toEqual(["f", "a"]);
  x.w.min = 270; expect(await k.look()).toBe(0);
  x.w.min = 271; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => l.members)).toEqual([["f", "a"], ["late"]]);
  expect(x.sent.map((s) => s.how.steer)).toEqual([false, false]);
});

test("a crash between the batch line and Paseo: the next look, and a restart, send the same id and text; no new mix", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect(x.said.join("\n")).toContain("goes again at the next look");
  const b = x.lines().find((l) => l.kind === "batch");
  expect(x.lines().filter((l) => l.kind === "delivered")).toEqual([]);
  // a note that comes meanwhile is not mixed into it
  x.note("b", 16);
  x.w.min = 17; expect(await k.look()).toBe(0);
  // the daemon starts again: it reads the ledgers from the start and finds the batch
  x.w.fail = false;
  const again = x.keeper();
  x.w.min = 18; expect(await again.look()).toBe(1);
  const one = [String(b?.id), String(b?.text)];
  expect(x.sent.map((s) => [s.how.messageId, s.text])).toEqual([one, one, one]);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => [l.id, l.batch])).toEqual([["a", b?.id]]);
  // b goes in its own window
  x.w.min = 31; expect(await again.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => l.members)).toEqual([["a"], ["b"]]);
});

test("the kill switch: going off sends the held fold notes at the next look, one block per receiver; fyi stay", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.note("f", 1, "fyi"); x.note("b", 2);
  x.w.min = 3; expect(await k.look()).toBe(0);
  x.w.mode = "off"; x.w.min = 4; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")?.members).toEqual(["a", "b"]);
  x.w.min = 100; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "msg" && l.id === "f")).toHaveLength(1);
  expect(x.lines().some((l) => l.kind === "delivered" && l.id === "f")).toBe(false);
});

test("no lead: no batch, the notes stay held and the look says so; a shadow or direct note is never sent", async () => {
  const x = world({ leads: [] }), k = x.keeper();
  x.note("a", 0);
  appendFileSync(x.w.file, JSON.stringify({ t: iso(0), kind: "msg", id: "s", from: "q/other", cls: "fold", text: "shadow", shadow: true }) + "\n");
  appendFileSync(x.w.file, JSON.stringify({ t: iso(0), kind: "msg", id: "n", from: "q/other", cls: "now", text: "failed direct" }) + "\n");
  x.w.min = 20; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "batch")).toEqual([]);
  expect(x.said).toEqual(["mail: no lead for p/m: 1 held note waits"]);
  const y = world(), ky = y.keeper();
  appendFileSync(y.w.file, JSON.stringify({ t: iso(0), kind: "msg", id: "s", from: "q/other", cls: "fold", text: "shadow", shadow: true }) + "\n");
  y.w.min = 60; expect(await ky.look()).toBe(0);
  expect(y.sent).toEqual([]);
});

test("a lead is found over all the daemons, as mission send finds it: one on each is more than one, and nothing goes", async () => {
  // the lead of p/m on this machine and another on a host: the port gives both, and neither is taken
  const x = world({ leads: [lead("lead-m", "p", "m"), lead("lead-m-far", "p", "m"), lead("lead-x", "p", "x")] }), k = x.keeper();
  x.note("a", 0);
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect(x.sent).toEqual([]);
  expect(x.lines().filter((l) => l.kind === "batch")).toEqual([]);
  expect(x.said).toEqual(["mail: more than one lead for p/m: 1 held note waits"]);
});

test("a retry goes to the lead and the daemon the batch names, even when another lead holds the mission now", async () => {
  // Paseo took the send but its answer was lost; then another lead holds the mission while the first is still on its
  // daemon (not archived): the new lead must not get the batch again
  const x = world(), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  x.w.leads = [{ ...lead("lead-m", "p", "m"), labels: { role: "retired", project: "p", mission: "m" } }, lead("lead-m2", "p", "m")]; x.w.fail = false;
  x.w.min = 16; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "void")).toEqual([]);
  expect(x.sent.map((s) => [s.to, s.via])).toEqual([["lead-m", "home"], ["lead-m", "home"]]);
  // a new note goes to the lead of now
  x.note("b", 20); x.w.min = 35; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => [l.members, l.agent, l.daemon])).toEqual([[["a"], "lead-m", "home"], [["b"], "lead-m2", "home"]]);
});

test("a lead on a host: the batch names the host and goes there; with the host not reached, its retry waits", async () => {
  const x = world({ leads: [], far: [lead("lead-far", "p", "m")] }), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect(x.lines().find((l) => l.kind === "batch")).toMatchObject({ agent: "lead-far", daemon: "srv-b" });
  x.w.hostUp = false; x.w.fail = false;
  x.w.min = 16; expect(await k.look()).toBe(0);
  expect(x.said.at(-1)).toMatch(/^mail: host srv-b is not reached: delivery [0-9a-f]{8} to p\/m waits$/);
  x.w.hostUp = true;
  x.w.min = 17; expect(await k.look()).toBe(1);
  expect(x.sent.map((s) => [s.to, s.via])).toEqual([["lead-far", "srv-b"], ["lead-far", "srv-b"]]);
});

test("first in, first out: while a delivery does not go, no newer one is made or sent to that lead; then both go in order", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  x.note("b", 16);
  x.w.min = 40; expect(await k.look()).toBe(0);
  // one try a look, of the first delivery only
  expect(x.sent.map((s) => s.how.messageId)).toEqual(Array(2).fill(x.lines().find((l) => l.kind === "batch")?.id));
  expect(x.lines().filter((l) => l.kind === "batch")).toHaveLength(1);
  x.w.fail = false;
  x.w.min = 41; expect(await k.look()).toBe(2);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => l.members)).toEqual([["a"], ["b"]]);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => l.id)).toEqual(["a", "b"]);
});

test("a ledger that cannot be read holds only its own receiver; the others go on", async () => {
  const x = world({ leads: [lead("lead-m", "p", "m"), lead("lead-a", "p", "a")] }), k = x.keeper();
  // p/a.jsonl, read before p/m.jsonl, is a folder: reading it fails
  mkdirSync(join(x.w.dir, "p", "a.jsonl"));
  x.note("a", 0);
  x.w.min = 15; expect(await k.look()).toBe(1);
  expect(x.said).toHaveLength(1);
  expect(x.said[0]).toMatch(/^mail: p\/a: .*EISDIR.*; the other receivers go on$/);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => l.id)).toEqual(["a"]);
  // a port that does not open: said for each receiver with held notes, opened once a look
  const y = world(); let opens = 0;
  appendFileSync(join(y.w.dir, "p", "x.jsonl"), JSON.stringify({ t: iso(0), kind: "msg", id: "x1", from: "q/other", cls: "fold", text: "x" }) + "\n");
  y.note("a", 0);
  const ky = keepMail({ ledgerDir: y.w.dir, cfg: () => ({ mediator: "on" }), now: () => at(15), everyMs: 0, say: (l) => y.said.push(l), port: async () => { opens++; throw new Error("the daemon does not answer"); } });
  expect(await ky.look()).toBe(0);
  expect([opens, y.said]).toEqual([1, ["mail: p/m: the daemon does not answer; the other receivers go on", "mail: p/x: the daemon does not answer; the other receivers go on"]]);
});

test("a receiver's failure is said once until its text changes; once it clears, the same failure is said again", async () => {
  // a busy lead with a fold note waiting: each look (every 10 s) reads its state, so a port that does not open fails each look
  const x = world(), k = x.keeper();
  appendFileSync(join(x.w.dir, "p", "x.jsonl"), JSON.stringify({ t: iso(0), kind: "msg", id: "x1", from: "q/other", cls: "fold", text: "x" }) + "\n");
  x.note("a", 0);
  const fail = (key: string, why: string): string => `mail: ${key}: ${why}; the other receivers go on`;
  x.w.down = "the daemon does not answer";
  for (const min of [1, 2, 3]) { x.w.min = min; expect(await k.look()).toBe(0); }
  expect(x.said).toEqual([fail("p/m", "the daemon does not answer"), fail("p/x", "the daemon does not answer")]);
  // a new text is said, once
  x.w.down = "connection refused";
  for (const min of [4, 5]) { x.w.min = min; expect(await k.look()).toBe(0); }
  expect(x.said.slice(2)).toEqual([fail("p/m", "connection refused"), fail("p/x", "connection refused")]);
  // the port opens again (nothing to say), then fails with the old text: said again
  x.w.down = null; x.w.min = 6; expect(await k.look()).toBe(0);
  expect(x.said).toHaveLength(4);
  x.w.down = "connection refused"; x.w.min = 7; expect(await k.look()).toBe(0);
  expect(x.said.slice(4)).toEqual([fail("p/m", "connection refused"), fail("p/x", "connection refused")]);
});

test("going off: a mixed delivery that did not go goes again as it was, fyi and all; a new flush leaves fyi out", async () => {
  const x = world(), k = x.keeper();
  x.note("f", 0, "fyi"); x.note("a", 1); x.w.fail = true;
  x.w.min = 16; expect(await k.look()).toBe(0);
  const first = x.lines().find((l) => l.kind === "batch");
  expect(first?.members).toEqual(["f", "a"]);
  x.w.mode = "off"; x.note("g", 17, "fyi"); x.note("b", 18); x.w.fail = false;
  x.w.min = 19; expect(await k.look()).toBe(2);
  expect(x.sent.slice(-2).map((s) => s.how.messageId)).toEqual([String(first?.id), String(x.lines().filter((l) => l.kind === "batch")[1]?.id)]);
  expect(x.sent.at(-2)?.text).toBe(String(first?.text));
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => l.members)).toEqual([["f", "a"], ["b"]]);
  expect(x.lines().some((l) => l.kind === "delivered" && l.id === "g")).toBe(false);
});

test("a lead whose daemon is not known: no batch, its notes wait; never a guess", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.w.known = false;
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect([x.sent, x.lines().filter((l) => l.kind === "batch")]).toEqual([[], []]);
  expect(x.said).toEqual(["mail: the daemon of the lead of p/m is not known: 1 held note waits"]);
  x.w.known = true;
  x.w.min = 16; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")).toMatchObject({ agent: "lead-m", daemon: "home" });
});

test("a block Paseo took is never sent again: after a crash between its delivered lines, the rest are written at the next look", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.note("b", 1);
  // the batch went, Paseo took it, and the daemon stopped after the first delivered line
  appendFileSync(x.w.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a", "b"], text: "Mailbox", agent: "lead-m", daemon: "home" }) + "\n"
    + JSON.stringify({ t: iso(15), by: "mission", kind: "delivered", id: "a", batch: "B1" }) + "\n");
  x.w.min = 16; expect(await k.look()).toBe(0);
  expect(x.sent).toEqual([]);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => [l.id, l.batch])).toEqual([["a", "B1"], ["b", "B1"]]);
  x.w.min = 60; expect(await k.look()).toBe(0);
  expect([x.sent, x.lines().filter((l) => l.kind === "void")]).toEqual([[], []]);
});

test("a block Paseo did not take, to a lead its daemon no longer lists (archived): not sent (Paseo would revive it), void; its notes go to the new lead, in order", async () => {
  const x = world({ leads: [], far: [lead("lead-far", "p", "m")] }), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  const old = x.lines().find((l) => l.kind === "batch");
  // the lead on host b is retired (Paseo lists no archived agent), and a new lead is here; the host still answers
  x.w.far = []; x.w.fail = false; x.w.leads = [lead("lead-new", "p", "m")];
  x.note("b", 16);
  x.w.min = 31; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toMatchObject([{ id: old?.id, by: "mission", agent: "lead-far", daemon: "srv-b" }]);
  expect(x.said.at(-1)).toBe(`mail: delivery ${String(old?.id).slice(0, 8)} to p/m: its lead lead-far is no longer on srv-b; its notes go to the next lead`);
  // the archived lead got the first try only (it failed); nothing after its archive
  expect(x.sent.filter((s) => s.to === "lead-far")).toHaveLength(1);
  x.w.min = 32; expect(await k.look()).toBe(1);
  x.w.min = 33; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => [l.members, l.agent, l.daemon])).toEqual([[["a"], "lead-far", "srv-b"], [["a"], "lead-new", "home"], [["b"], "lead-new", "home"]]);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => l.id)).toEqual(["a", "b"]);
});

test("a new block to a lead archived since the listing that found it: its daemon's own read says so, and nothing is sent", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0);
  // the port over all still lists lead-m; the home's own read, just before the send, does not
  x.w.hidden = ["lead-m"];
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect(x.sent).toEqual([]);
  expect(x.lines().filter((l) => l.kind === "void")).toHaveLength(1);
  x.w.hidden = []; x.w.leads = [lead("lead-new", "p", "m")];
  x.w.min = 16; expect(await k.look()).toBe(1);
  expect(x.sent.map((s) => s.to)).toEqual(["lead-new"]);
});

test("a host whose last lead retired: no token, no route; with another lead now, its block is void and the notes go to that lead", async () => {
  const x = world({ leads: [], far: [lead("lead-far", "p", "m")] }), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  // the retire took the token and the route; a new lead is here
  x.w.hostUp = false; x.w.far = []; x.w.fail = false; x.w.leads = [lead("lead-new", "p", "m")];
  // while the token is there, an unreached host is no proof: it waits
  x.w.min = 16; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toEqual([]);
  // the mediator asks for the host its unfinished delivery names, though it may have no token
  expect(x.w.asked.at(-1)).toEqual(["srv-b"]);
  x.w.tokens = [];
  x.w.min = 17; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "void")).toHaveLength(1);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => [l.members, l.agent])).toEqual([[["a"], "lead-far"], [["a"], "lead-new"]]);
});

test("an error that names a duplicate is no proof: the block goes again with the same id, and only a send that returns takes it", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.note("b", 1); x.w.dup = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "delivered")).toEqual([]);
  x.w.dup = false;
  x.w.min = 16; expect(await k.look()).toBe(1);
  const b = x.lines().find((l) => l.kind === "batch");
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => [l.id, l.batch])).toEqual([["a", b?.id], ["b", b?.id]]);
  x.w.min = 60; expect(await k.look()).toBe(0);
  expect(x.sent.map((s) => s.how.messageId)).toEqual([String(b?.id), String(b?.id)]);
});

test("no answer is no proof: a listing that fails, or a daemon not reached, voids nothing", async () => {
  const x = world({ leads: [], far: [lead("lead-far", "p", "m")] }), k = x.keeper();
  x.note("a", 0); x.w.fail = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  x.w.hostFail = true;
  x.w.min = 16; expect(await k.look()).toBe(0);
  x.w.hostFail = false; x.w.hostUp = false;
  x.w.min = 17; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toEqual([]);
  // the host answers again and lists its lead: the same block goes to it
  x.w.hostUp = true; x.w.fail = false;
  x.w.min = 18; expect(await k.look()).toBe(1);
  expect(x.sent.map((s) => s.to)).toEqual(["lead-far", "lead-far"]);
});

test("a ledger read in pieces: a line written in two parts is read once whole", async () => {
  const x = world(), k = x.keeper();
  const line = JSON.stringify({ t: iso(0), by: "paseo-lead-q-", kind: "msg", id: "a", from: "q/other", cls: "fold", text: "split" });
  appendFileSync(x.w.file, line.slice(0, 20));
  x.w.min = 1; expect(await k.look()).toBe(0);
  appendFileSync(x.w.file, line.slice(20) + "\n");
  x.w.min = 15; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")?.members).toEqual(["a"]);
});

test("a start or a migrate of the receiver holds its mission lock: its delivery waits for the next look, said once", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0);
  const holder = spawn("flock", [join(x.dir, "p", ".m.lock"), "sh", "-c", "echo ok; read x"], { stdio: ["pipe", "pipe", "ignore"] });
  try {
    await new Promise((r) => holder.stdout.once("data", r));
    x.w.min = 15; expect(await k.look()).toBe(0);
    x.w.min = 16; expect(await k.look()).toBe(0);
    expect(x.sent).toEqual([]);
    expect(x.lines().filter((l) => l.kind === "batch")).toEqual([]);
    expect(x.said.filter((l) => l === "mail: p/m is being started or moved now: its delivery waits for the next look")).toHaveLength(1);
    holder.stdin.end();
    await new Promise((r) => holder.once("close", r));
    x.w.min = 17; expect(await k.look()).toBe(1);
    expect(x.sent).toHaveLength(1);
  } finally { holder.kill(); }
});
