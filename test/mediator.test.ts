// The mediator in the home daemon (server/mediator.ts) on a made-up clock, over ledgers on disk and a made-up Paseo:
// quiet-mail (on: no new delivery), the kill switch's flush, the batch line before the send, a crash between them and the
// retry, a restart, a saved steer or interrupt, no lead.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../server/core/config.ts";
import { flock } from "../server/core/lock.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { missionPort } from "../server/mission-port.ts";
import { keepMail, mailLock } from "../server/mediator.ts";
import type { PaseoPort, PortAgent } from "../src/mission/types.ts";
import { requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";

const root = mkdtempSync(join(tmpdir(), "mediator-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T = Date.parse("2026-12-17T09:00:00Z"), at = (min: number): number => T + min * 60_000, iso = (min: number): string => new Date(at(min)).toISOString().slice(0, 19) + "Z";
// a lead at work by default
const lead = (id: string, p: string, s: string, status = "running"): PortAgent => ({ id, title: `m: ${p}/${s}`, status, labels: { role: "lead", project: p, mission: s }, metadata: {}, workspaceId: "w", cwd: "/w", createdAt: "2026-12-17T00:00:00Z", background: false });
let n = 0;

type Sent = { to: string; text: string; how: { steer: boolean; from: string; messageId?: string; interrupt?: boolean }; ledger: string; via: string };
/** a world: ledgers p/m (and p/x), the lead of p/m on this machine; far: the leads on host b. The mode, failing sends, the
 *  leads and whether host b is reached can change between looks. */
function world(o: { leads?: PortAgent[]; far?: PortAgent[] } = {}) {
  const dir = join(root, String(n++)), file = join(dir, "p", "m.jsonl");
  mkdirSync(join(dir, "p"), { recursive: true }); mkdirSync(join(dir, "_reporter"), { recursive: true });
  writeFileSync(file, JSON.stringify({ t: iso(-60), by: "x", kind: "leg", leg: "a", state: "now", text: "a" }) + "\n");
  writeFileSync(join(dir, "p", "x.jsonl"), "");
  const sent: Sent[] = [], said: string[] = [];
  const w = { min: 0, mode: "off", modes: [] as string[], fail: false, file, dir, sent, said, leads: o.leads ?? [lead("lead-m", "p", "m")], far: o.far ?? [], hostUp: true, hostFail: false, known: true,
    // the hosts with a lead's token; the ids a daemon's own listing leaves out (archived there just now); a send Paseo
    // answers as a duplicate; what each look asked the port to read too
    tokens: ["srv-b"], hidden: [] as string[], dup: false, asked: [] as string[][],
    // the providers' bases in each daemon's config (a profile "extends" a harness); what happens while a daemon lists its own agents
    bases: {} as Record<string, string>, onOwnList: (): void => undefined,
    // whether messages wait in the lead's Paseo queue; the requests Paseo took, by message id (it refuses a changed one)
    waiting: false, took: new Map<string, string>(), lost: false, onQueued: (): void => undefined, unknown: false,
    // why the port does not open now (null: it opens)
    down: null as string | null,
    // what happens while the list of all agents is read (a note that lands during the lookup)
    onList: (): void => undefined };
  const daemon = (via: string, list: () => PortAgent[]) => ({ agents: async () => { if (via === "srv-b" && w.hostFail) throw new Error("host route closed"); w.onOwnList(); return list().filter((a) => !w.hidden.includes(a.id)); },
    providerBases: async () => w.bases, queued: async () => { w.onQueued(); return w.waiting; },
    send: async (to: string, text: string, how: Sent["how"]) => {
      // what the ledger holds when Paseo is asked: the batch line is there before
      if (via === "srv-b" && w.hostFail) throw new Error("host route closed");
      sent.push({ to, text, how, ledger: readFileSync(file, "utf8"), via });
      // Paseo 0.22.3 keeps a request by its message id: the same id with another request is refused (agent_request_key_conflict)
      const req = JSON.stringify({ to, text, how }), had = how.messageId ? w.took.get(how.messageId) : undefined;
      if (had !== undefined && had !== req) throw new Error("agent_request_key_conflict");
      if (how.messageId && !w.lost) w.took.set(how.messageId, req);
      if (w.lost) { if (how.messageId) w.took.set(how.messageId, req); throw new Error("the answer was lost"); }
      if (w.fail) throw new Error("the daemon went away");
      if (w.unknown) throw new Error("agent_request_outcome_unknown: the outcome of this request is not known");
      if (w.dup) throw new Error("send_agent_message: duplicate message");
      return { deliveryStatus: "queued", messageId: how.messageId };
    } }) as unknown as PaseoPort;
  const home = daemon("home", () => w.leads), host = daemon("srv-b", () => w.far);
  // the port over all: reads give every daemon; a send goes to the lead's own daemon, never through it
  const all = { agents: async () => { w.onList(); return [...w.leads, ...(w.hostUp && !w.hostFail ? w.far : [])]; }, send: async () => { throw new Error("a send through the port over all"); } } as unknown as PaseoPort;
  const keeper = () => keepMail({ ledgerDir: dir, cfg: () => ({ mediator: w.modes.shift() ?? w.mode, mediatorWindow: 15 }), now: () => at(w.min), everyMs: 0, say: (l) => said.push(l),
    port: async (also: string[]) => { if (w.down !== null) throw new Error(w.down); return { port: all, close: async () => {}, tokened: (sid: string) => w.tokens.includes(sid), ...(w.asked.push(also) ? {} : {}),
      // each daemon alone (server/mission-port.ts at): a host only while it is reached
      at: (d: string) => (d === "home" ? home : d === "srv-b" && w.hostUp ? host : undefined),
      // where the read of all listed an id (server/many-port.ts owner)
      owner: (id: string) => (!w.known ? undefined : w.leads.some((a) => a.id === id) ? "home" : w.hostUp && w.far.some((a) => a.id === id) ? "srv-b" : undefined) }; } });
  return { ...w, w, keeper, daemon, note: (id: string, min: number, cls = "fold", from = "q/other") => appendFileSync(file, JSON.stringify({ t: iso(min), by: "paseo-lead-q-", kind: "msg", id, from, cls, text: `note ${id}` }) + "\n"),
    lines: () => readFileSync(file, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => ["msg", "batch", "delivered", "void"].includes(String(l.kind))) };
}

test("quiet-mail: on, a plain or fyi note never wakes an idle lead and never breaks into a running one, at any age", async () => {
  for (const status of ["idle", "running"]) {
    const x = world({ leads: [{ ...lead("lead-m", "p", "m", status), provider: "claude" }] }), k = x.keeper();
    x.w.mode = "on";
    x.note("a", 0); x.note("f", 1, "fyi");
    for (const min of [1, 15, 600]) { x.w.min = min; expect([status, min, await k.look()]).toEqual([status, min, 0]); }
    expect([status, x.sent, x.lines().filter((l) => l.kind !== "msg")]).toEqual([status, [], []]);
  }
});

test("off (the kill switch): the next look sends every held note in one queued send with the batch id, the batch line before it, a delivered line per note", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.note("b", 5);
  x.w.min = 15; expect(await k.look()).toBe(1);
  const b = x.lines().find((l) => l.kind === "batch");
  expect(b).toMatchObject({ by: "mission", to: "p/m", members: ["a", "b"], t: iso(15), agent: "lead-m", daemon: "home" });
  expect(x.sent).toHaveLength(1);
  expect(x.sent[0]).toMatchObject({ to: "lead-m", text: b?.text, how: { steer: false, from: "", messageId: b?.id } });
  expect(x.sent[0]?.ledger).toContain(`"kind":"batch","id":"${String(b?.id)}"`);
  expect(b?.text).toBe('Mailbox: 2 notes (2 fold)\nText is shown as markdown.\nq/other, 15 min ago: note a\nq/other, 10 min ago: note b\nReply only if it unblocks work: mission send <its sender> "...". No acks.');
  const bid = String(b?.id);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => [l.id, l.batch, l.paseo])).toEqual([["a", bid, bid], ["b", bid, bid]]);
  // nothing more to do
  x.w.min = 60; expect(await k.look()).toBe(0);
  expect(x.sent).toHaveLength(1);
});

test("off: the flush takes the held notes only under the mail lock; a turn that holds it keeps them, and the next look sends what is still held (codex round 1)", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0); x.note("b", 1);
  // a prompt hook (or a --now send) took a as the switch went off, and holds the lock while it writes
  const free = await flock(mailLock(x.w.file), 0, () => { throw new Error("busy"); });
  try {
    x.w.min = 15; expect(await k.look()).toBe(0);
    expect(x.said.join("\n")).toContain("its held notes are being taken by a turn now; what is still held goes at the next look");
    expect(x.lines().filter((l) => l.kind === "batch")).toEqual([]);
    appendFileSync(x.w.file, JSON.stringify({ t: iso(15), by: "mission", kind: "delivered", id: "a", via: "turn" }) + "\n");
  } finally { await free(); }
  x.w.min = 16; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")).toMatchObject({ members: ["b"] });
});

test("off: a switch that went on while the look ran sends nothing new: the flush reads it again under the lock (codex round 2)", async () => {
  const x = world(), k = x.keeper();
  x.note("a", 0);
  // the look starts off; by the time it holds the lock, the switch is on
  x.w.modes = ["off"]; x.w.mode = "on";
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect([x.sent, x.lines().filter((l) => l.kind === "batch")]).toEqual([[], []]);
});

test("off: a delivered line with no end yet, or with its kind or its name spelled with an escape, still counts: the note is not sent again (codex round 3)", async () => {
  for (const line of [JSON.stringify({ t: iso(1), kind: "delivered", id: "a", via: "turn" }), JSON.stringify({ t: iso(1), kind: "delivered", id: "a" }).replace('"delivered"', '"de\\u006civered"') + "\n", JSON.stringify({ t: iso(1), kind: "delivered", id: "a" }).replace('"kind"', '"k\\u0069nd"') + "\n"]) {
    const x = world(), k = x.keeper();
    x.note("a", 0);
    appendFileSync(x.w.file, line);
    x.w.min = 15; expect(await k.look()).toBe(0);
    expect(x.sent).toEqual([]);
  }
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
  // the daemon starts again: it reads the ledgers from the start and finds the batch; b goes after it, in its own
  x.w.fail = false;
  const again = x.keeper();
  x.w.min = 18; expect(await again.look()).toBe(2);
  const one = [String(b?.id), String(b?.text)];
  expect(x.sent.slice(0, 3).map((s) => [s.how.messageId, s.text])).toEqual([one, one, one]);
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => l.members)).toEqual([["a"], ["b"]]);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => [l.id, l.batch])).toEqual([["a", b?.id], ["b", x.lines().filter((l) => l.kind === "batch")[1]?.id]]);
});

test("the kill switch: on holds; going off sends every held note at the next look, fyi as a plain one, one block per receiver", async () => {
  const x = world(), k = x.keeper();
  x.w.mode = "on";
  x.note("a", 0); x.note("f", 1, "fyi"); x.note("b", 2);
  x.w.min = 3; expect(await k.look()).toBe(0);
  x.w.mode = "off"; x.w.min = 4; expect(await k.look()).toBe(1);
  expect(x.lines().find((l) => l.kind === "batch")?.members).toEqual(["a", "f", "b"]);
  x.w.min = 100; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "delivered").map((l) => l.id)).toEqual(["a", "f", "b"]);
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

for (const via of ["home", "beside"]) test(`a saved retry on ${via} skips a lead left behind even if still listed`, async () => {
  const x = world(), other = join(x.dir, "other"), configFile = join(x.dir, "config.json");
  mkdirSync(other);
  writeFileSync(join(other, "paseo.pid"), "1");
  const cfg = { ...loadConfig({ HOME: x.dir, MISSION_CONFIG: configFile }), cacheDir: x.dir };
  const k = keepMail({ ledgerDir: x.dir, cfg: () => ({ mediator: "off" }), now: () => at(x.w.min), everyMs: 0,
    port: async () => {
      const p = await missionPort(cfg, other, {}, { ledgerDir: x.dir, configFile, argv: [], open: { one: async (c) => {
        const name = c.paseoHome === other ? "beside" : "home";
        return { port: x.daemon(name, () => name === via ? x.w.leads : []), close: async () => {}, alive: () => true };
      } } });
      if ("refused" in p) throw new Error(p.refused);
      return p;
    } });
  x.note("a", 0); x.w.fail = true; x.w.min = 15;
  expect(await k.look()).toBe(0);
  expect(x.sent.map((s) => [s.to, s.via])).toEqual([["lead-m", via]]);
  const store = tokenStore(leadTokensFile(x.dir));
  store.park({ mission: "p/m", agentId: "lead-m", serverId: "srv-b" });
  store.leaveBehind("p/m", "lead-m", "srv-b");
  x.w.leads.push(lead("replacement", "p", "m"));
  x.w.fail = false; x.w.min++;
  expect(await k.look()).toBe(0);
  expect(x.lines().at(-1)?.kind).toBe("void");
  x.w.min++;
  expect(await k.look()).toBe(1);
  expect(x.sent.map((s) => s.to)).toEqual(["lead-m", "replacement"]);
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
  const ky = keepMail({ ledgerDir: y.w.dir, cfg: () => ({ mediator: "off" }), now: () => at(15), everyMs: 0, say: (l) => y.said.push(l), port: async () => { opens++; throw new Error("the daemon does not answer"); } });
  expect(await ky.look()).toBe(0);
  expect([opens, y.said]).toEqual([1, ["mail: p/m: the daemon does not answer; the other receivers go on", "mail: p/x: the daemon does not answer; the other receivers go on"]]);
});

test("a receiver's failure is said once until its text changes; once it clears, the same failure is said again", async () => {
  // the kill switch with a held note: each look (every 10 s) asks for its lead, so a port that does not open fails each look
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
  // a look that does not fail (on: it opens no port), then the old text again: said again
  x.w.mode = "on"; x.w.min = 6; expect(await k.look()).toBe(0);
  x.w.mode = "off";
  // the goal loop says it too: its first look of all reads the agents once
  expect(x.said.splice(4)).toEqual(["goal loop: connection refused"]);
  x.w.down = "connection refused"; x.w.min = 7; expect(await k.look()).toBe(0);
  expect(x.said.slice(4)).toEqual([fail("p/m", "connection refused"), fail("p/x", "connection refused")]);
});

test("off: a delivery that did not go goes again as it was; the notes after it go in a new one, fyi too", async () => {
  const x = world(), k = x.keeper();
  x.note("f", 0, "fyi"); x.note("a", 1); x.w.fail = true;
  x.w.min = 16; expect(await k.look()).toBe(0);
  const first = x.lines().find((l) => l.kind === "batch");
  expect(first?.members).toEqual(["f", "a"]);
  x.note("g", 17, "fyi"); x.note("b", 18); x.w.fail = false;
  x.w.min = 19; expect(await k.look()).toBe(2);
  expect(x.sent.slice(-2).map((s) => s.how.messageId)).toEqual([String(first?.id), String(x.lines().filter((l) => l.kind === "batch")[1]?.id)]);
  expect(x.sent.at(-2)?.text).toBe(String(first?.text));
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => l.members)).toEqual([["f", "a"], ["g", "b"]]);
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
  expect(x.lines().filter((l) => l.kind === "batch").map((l) => [l.members, l.agent, l.daemon])).toEqual([[["a"], "lead-far", "srv-b"], [["a", "b"], "lead-new", "home"]]);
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

// steer-window (mission/mediator-2; the human, 12-22 02:5x): a held batch whose window closed while its lead's turn still
// runs joins that turn: a Codex lead takes a steer; a Claude turn takes none, so Paseo interrupts it and the batch starts
// the next turn. An idle lead, and a harness not known, get the queued send as before.
const turnOf = (s: Sent | undefined): string => (s?.how.interrupt ? "interrupt" : s?.how.steer ? "steer" : "queue");
test("the config word mediatorWindow still reads (an old config stays valid): 10 unless it says another", () => {
  writeFileSync(join(root, "cfg-none.json"), JSON.stringify({ projects: {}, mediator: "on" }));
  writeFileSync(join(root, "cfg-null.json"), JSON.stringify({ projects: {}, mediator: "on", mediatorWindow: null }));
  writeFileSync(join(root, "cfg-20.json"), JSON.stringify({ projects: {}, mediator: "on", mediatorWindow: 20 }));
  expect(["none", "null", "20"].map((k) => loadConfig({ HOME: root, MISSION_CONFIG: join(root, `cfg-${k}.json`) }).mediatorWindow)).toEqual([10, 10, 20]);
});

test("the kill switch: a flush to a Claude lead at work is queued, never an interrupt (codex)", async () => {
  const x = world({ leads: [{ ...lead("lead-m", "p", "m"), provider: "claude" }] }), k = x.keeper();
  x.note("a", 0);
  x.w.mode = "off";
  x.w.min = 1; expect(await k.look()).toBe(1);
  expect(turnOf(x.sent[0])).toBe("queue");
});

// codex round 4 (steer-window)
const human = (x: { file: string }, id: string, min: number, delivered = true, more: Record<string, unknown> = {}): void => appendFileSync(x.file, JSON.stringify({ t: iso(min), by: "human", kind: "msg", id, from: "human", cls: "human", text: "go on", ...more }) + "\n" + (delivered ? JSON.stringify({ t: iso(min), by: "human", kind: "delivered", id }) + "\n" : ""));

test("a retry sends the request its batch line says: a saved interrupt whose answer was lost goes again as an interrupt, not refused as a changed request", async () => {
  const x = world({ leads: [{ ...lead("lead-m", "p", "m", "idle"), provider: "claude" }] }), k = x.keeper();
  x.note("a", 0);
  appendFileSync(x.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn: "interrupt" }) + "\n");
  x.w.lost = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  x.w.lost = false;
  x.w.min = 16; expect(await k.look()).toBe(1);
  expect(x.sent.map(turnOf)).toEqual(["interrupt", "interrupt"]);
  expect(x.said.filter((l) => l.includes("conflict"))).toEqual([]);
});

test("quiet-mail: a saved steer or interrupt (a batch line from before) breaks into no turn: it waits while its lead is at work, then goes as it was", async () => {
  for (const turn of ["interrupt", "steer"]) {
    const x = world({ leads: [{ ...lead("lead-m", "p", "m"), provider: turn === "steer" ? "codex" : "claude" }] }), k = x.keeper();
    x.w.mode = "on";
    x.note("a", 0);
    appendFileSync(x.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn }) + "\n");
    x.w.min = 16; expect(await k.look()).toBe(0);
    expect([turn, x.sent, x.said.at(-1)]).toEqual([turn, [], `mail: delivery B1 to p/m waits: its lead is running: a saved ${turn} breaks into no turn; it goes as it was later`]);
    const l = x.w.leads[0];
    if (l) l.status = "idle";
    x.w.min = 17; expect(await k.look()).toBe(1);
    expect([turn, x.sent.map(turnOf), x.sent[0]?.how.messageId]).toEqual([turn, [turn], "B1"]);
  }
});

test("off: mail waiting in the lead's queue: a new batch queues behind it", async () => {
  const x = world({ leads: [{ ...lead("lead-m", "p", "m"), provider: "codex" }] }), k = x.keeper();
  x.note("a", 0);
  x.w.waiting = true;
  x.w.min = 15; expect(await k.look()).toBe(1);
  expect(turnOf(x.sent[0])).toBe("queue");
});

// codex round 5 (steer-window)
test("a saved interrupt, after a restart, waits while its lead runs, its queue holds mail, or it is not listed; idle and clear, it goes as it was", async () => {
  const changes: [string, (x: ReturnType<typeof world>) => void][] = [
    ["running", () => undefined],
    ["queue", (x) => { x.w.waiting = true; }],
  ];
  for (const [why, change] of changes) {
    const x = world({ leads: [{ ...lead("lead-m", "p", "m"), provider: "claude" }] });
    x.note("a", 0);
    // the batch line of an earlier mediator that stopped before its send
    appendFileSync(x.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn: "interrupt" }) + "\n");
    change(x);
    const k = x.keeper();
    x.w.min = 16; expect([why, await k.look()]).toEqual([why, 0]);
    expect([why, x.sent.length]).toEqual([why, 0]);
    const l = x.w.leads[0];
    if (l) l.status = "idle";
    // idle: a held queue still holds it (a direct prompt would go first); empty, it goes as it was
    x.w.min = 17; expect([why, await k.look()]).toEqual([why, why === "queue" ? 0 : 1]);
    x.w.waiting = false;
    x.w.min = 18; expect([why, await k.look()]).toEqual([why, why === "queue" ? 1 : 0]);
    expect([why, x.sent.map(turnOf), x.sent[0]?.how.messageId]).toEqual([why, ["interrupt"], "B1"]);
  }
});

// codex round 6 (steer-window)
test("an open permission prompt: a flush still queues; a saved interrupt waits for the answer", async () => {
  const ask = [{ id: "p1", name: "Bash", kind: "tool" }];
  const x = world({ leads: [{ ...lead("lead-m", "p", "m"), provider: "claude", asks: ask }] }), k = x.keeper();
  x.note("a", 0);
  x.w.min = 15; expect(await k.look()).toBe(1);
  expect(turnOf(x.sent[0])).toBe("queue");
  const y = world({ leads: [{ ...lead("lead-m", "p", "m", "idle"), provider: "claude", asks: ask }] });
  y.note("a", 0);
  appendFileSync(y.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn: "interrupt" }) + "\n");
  const ky = y.keeper();
  y.w.min = 16; expect(await ky.look()).toBe(0);
  expect(y.said.at(-1)).toBe("mail: delivery B1 to p/m waits: a permission prompt is open; it goes as it was later");
  const l = y.w.leads[0];
  if (l) delete l.asks;
  y.w.min = 17; expect(await ky.look()).toBe(1);
  expect(turnOf(y.sent[0])).toBe("interrupt");
});

test("a receipt Paseo keeps pending (agent_request_outcome_unknown): tried for a minute, then void; its notes and the later ones go in a new delivery", async () => {
  const x = world({ leads: [{ ...lead("lead-m", "p", "m"), provider: "claude" }] }), k = x.keeper();
  x.note("a", 0);
  x.w.unknown = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  x.note("b", 15.2);
  x.w.min = 15.5; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toEqual([]);
  x.w.min = 16; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toHaveLength(1);
  expect(x.said.at(-1)).toContain("Paseo does not know whether it took it (its receipt stays pending); its notes go again in a new delivery; the lead may get them twice");
  x.w.unknown = false;
  x.w.min = 16.2; expect(await k.look()).toBe(1);
  expect(x.lines().filter((l) => l.kind === "batch").at(-1)).toMatchObject({ members: ["a", "b"] });
});

// codex round 7 (steer-window)
test("a saved interrupt: a lead that starts a turn, or opens a permission prompt, while its queue is read is not broken into", async () => {
  for (const what of ["turn", "ask"]) {
    const x = world({ leads: [{ ...lead("lead-m", "p", "m", "idle"), provider: "claude" }] });
    x.note("a", 0);
    appendFileSync(x.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn: "interrupt" }) + "\n");
    x.w.onQueued = () => {
      x.w.onQueued = () => undefined;
      const l = x.w.leads[0];
      if (!l) return;
      x.w.leads = [what === "turn" ? { ...l, status: "running" } : { ...l, asks: [{ id: "p1", name: "Bash", kind: "tool" }] }];
    };
    const k = x.keeper();
    x.w.min = 16; expect([what, await k.look()]).toEqual([what, 0]);
    expect([what, x.sent.length]).toEqual([what, 0]);
  }
});

test("a saved interrupt whose receipt stays pending, then held by its lead's turn, is still void after the minute: no second interrupt; on, its note waits for the next turn", async () => {
  const x = world({ leads: [{ ...lead("lead-m", "p", "m", "idle"), provider: "claude" }] }), k = x.keeper();
  x.w.mode = "on";
  x.note("a", 0);
  appendFileSync(x.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn: "interrupt" }) + "\n");
  x.w.unknown = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  expect(x.sent.map(turnOf)).toEqual(["interrupt"]);
  const l = x.w.leads[0];
  if (l) l.status = "running";
  x.w.unknown = false;
  x.w.min = 15.8; expect(await k.look()).toBe(0);
  x.w.min = 16.1; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toHaveLength(1);
  x.w.min = 16.3; expect(await k.look()).toBe(0);
  // the old id was never sent again, and no new delivery wakes the lead: the note waits for its next turn
  expect(x.sent.map(turnOf)).toEqual(["interrupt"]);
  expect(x.lines().filter((l) => l.kind === "batch")).toHaveLength(1);
});

// codex round 8 (steer-window)
test("a pending receipt on a host that goes away (its token kept): void after the minute all the same; a new lead here takes the notes", async () => {
  const x = world({ leads: [], far: [{ ...lead("lead-far", "p", "m"), provider: "claude" }] }), k = x.keeper();
  x.note("a", 0);
  x.w.unknown = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  x.w.hostUp = false; x.w.unknown = false;
  x.w.min = 15.5; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toEqual([]);
  // the port over all does not open now either: the void needs none
  x.w.down = "the second daemon does not answer";
  x.w.min = 16.1; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toHaveLength(1);
  x.w.down = null;
  x.w.leads = [lead("lead-m", "p", "m", "idle")];
  x.w.min = 16.3; expect(await k.look()).toBe(1);
  expect(x.sent.map((s) => [s.to, s.via])).toEqual([["lead-far", "srv-b"], ["lead-m", "home"]]);
});

test("a void line that cannot be written keeps the minute's end: once the disk takes it, the old id is void, not sent again", async () => {
  const x = world({ leads: [{ ...lead("lead-m", "p", "m", "idle"), provider: "claude" }] }), k = x.keeper();
  x.w.mode = "on";
  x.note("a", 0);
  appendFileSync(x.file, JSON.stringify({ t: iso(15), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "the block", agent: "lead-m", daemon: "home", turn: "interrupt" }) + "\n");
  x.w.unknown = true;
  x.w.min = 15; expect(await k.look()).toBe(0);
  const l = x.w.leads[0];
  if (l) l.status = "running";
  x.w.unknown = false;
  chmodSync(x.file, 0o444);
  // a user who may write any file (root) cannot test this: the void would be written
  let denied = false;
  try { appendFileSync(x.file, ""); } catch { denied = true; }
  if (!denied) { chmodSync(x.file, 0o644); return; }
  try { x.w.min = 16.1; expect(await k.look()).toBe(0); } finally { chmodSync(x.file, 0o644); }
  expect(x.lines().filter((l) => l.kind === "void")).toEqual([]);
  x.w.min = 16.3; expect(await k.look()).toBe(0);
  expect(x.lines().filter((l) => l.kind === "void")).toHaveLength(1);
  expect(x.sent.map(turnOf)).toEqual(["interrupt"]);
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

test("held notes stay held while a person moves the lead to another account, and go after it; another lead's go on", async () => {
  const x = world({ leads: [lead("lead-m", "p", "m"), lead("lead-x", "p", "x")] }), k = x.keeper(), requestId = requestIdOf("a".repeat(64)), time = new Date(at(0)).toISOString();
  const save = (more: Partial<Saved>) => writeFileSync(join(x.dir, requestFile(requestId)), requestText({ version: 1, requestId, checkId: "a".repeat(64), mission: "p/m", part: "lead", from: "ink", to: "sky", place: "home", server: "s", agentId: "lead-m", born: time, gen: "1", workspace: "w",
    logins: ["1", "2"], model: null, mode: null, thinking: null, last: "", state: "pending", code: "turn", revision: 1, at: time, since: time, looked: time, asked: "account-" + requestId, ...more }));
  save({}); x.note("n1", 0); appendFileSync(join(x.dir, "p", "x.jsonl"), JSON.stringify({ t: iso(0), by: "paseo-lead-q-", kind: "msg", id: "n2", from: "q/other", cls: "fold", text: "note n2" }) + "\n");
  x.w.min = 1; await k.look(); x.w.min = 2; await k.look();
  expect(x.sent.map((s) => s.to)).toEqual(["lead-x"]); expect(x.said.filter((l) => l.includes("a person asked to move the lead of p/m"))).toHaveLength(1);
  save({ state: "moved", code: "done", sent: time, there: true }); x.w.min = 3; await k.look(); expect(x.sent.map((s) => s.to)).toEqual(["lead-x", "lead-m"]);
});
