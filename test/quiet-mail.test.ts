// quiet-mail (the human, 12-23: "Let's not having mission interconnection unless it is improving the velocity, otherwise
// let those wait in queue, strictly prohibit no ack"): a held note goes with its lead's next turn, by the prompt hook
// (server/mediator.ts mailForTurn, bin/mission-hook prompt), never by a turn of its own.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { flock } from "../server/core/lock.ts";
import { mailForTurn, mailLock } from "../server/mediator.ts";

const root = mkdtempSync(join(tmpdir(), "quiet-mail-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T = Date.parse("2026-12-23T09:00:00Z"), iso = (min: number): string => new Date(T + min * 60_000).toISOString().slice(0, 19) + "Z";
let n = 0;
const ledger = (lines: Record<string, unknown>[]) => {
  const dir = join(root, String(n++));
  mkdirSync(join(dir, "p"), { recursive: true });
  const file = join(dir, "p", "m.jsonl");
  writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  return { dir, file, read: () => readFileSync(file, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Record<string, unknown>) };
};
const note = (id: string, min: number, cls = "fold", more: Record<string, unknown> = {}) => ({ t: iso(min), by: "paseo-lead-q-", kind: "msg", id, from: "q/other", cls, text: `note ${id}`, ...more });

/** The block a turn gets, and what the ledger had while give ran (nothing is written before the turn has it). */
const turn = async (x: { dir: string; read: () => Record<string, unknown>[] }, at: number, ok = true, mission = "m", project = "p") => {
  let text = "", during = -1;
  const n = await mailForTurn({ ledgerDir: x.dir, project, mission, now: () => T + at * 60_000, give: async (t) => { text = t; during = x.read().filter((l) => l.via === "turn").length; return ok; } });
  return { n, text, during };
};

test("quiet-mail: the note arrives with the next turn: the turn gets the Mailbox block of the held notes, and each gets its delivered line", async () => {
  const x = ledger([{ t: iso(-60), by: "x", kind: "leg", leg: "a", state: "now", text: "a" }, note("a", 0), note("f", 1, "fyi"), note("n", 2, "now"), { t: iso(2), kind: "delivered", id: "n" }, note("s", 3, "fold", { shadow: true })]);
  const r = await turn(x, 10);
  // given first: nothing is written until the turn has the block
  expect([r.n, r.during]).toEqual([2, 0]);
  expect(r.text).toBe('Mailbox: 2 notes (1 fold, 1 fyi)\nText is shown as markdown.\nq/other, 10 min ago: note a\nq/other, 9 min ago, fyi: note f\nReply only if it unblocks work: mission send <its sender> "...". No acks.');
  expect(x.read().filter((l) => l.kind === "delivered" && l.via === "turn").map((l) => [l.id, l.by, l.t])).toEqual([["a", "mission", iso(10)], ["f", "mission", iso(10)]]);
  // the next turn: nothing waits, nothing is given or written
  const before = x.read().length;
  expect(await turn(x, 11)).toEqual({ n: 0, text: "", during: -1 });
  expect(x.read()).toHaveLength(before);
});

test("quiet-mail: a turn that did not get the block (a closed pipe), or a mail lock another holds, marks nothing: the notes wait (codex round 1)", async () => {
  const x = ledger([note("a", 0)]);
  expect((await turn(x, 1, false)).n).toBe(0);
  expect(x.read().filter((l) => l.kind === "delivered")).toEqual([]);
  // a send or the kill switch's flush holds the lock: this turn gets nothing, and the next one does
  const free = await flock(mailLock(join(x.dir, "p", "m.jsonl")), 0, () => { throw new Error("busy"); });
  try { expect(await turn(x, 2)).toEqual({ n: 0, text: "", during: -1 }); } finally { await free(); }
  expect((await turn(x, 3)).n).toBe(1);
  expect(x.read().filter((l) => l.kind === "delivered").map((l) => l.id)).toEqual(["a"]);
});

test("quiet-mail: a note in a delivery Paseo has not taken stays with it (it goes again as it was); no ledger, or a key that is no mission, gives nothing", async () => {
  const x = ledger([note("a", 0), { t: iso(1), by: "mission", kind: "batch", id: "B1", to: "p/m", members: ["a"], text: "x" }, note("b", 2)]);
  const r = await turn(x, 3);
  expect(r.text).toContain("note b");
  expect(x.read().filter((l) => l.kind === "delivered").map((l) => l.id)).toEqual(["b"]);
  expect((await turn(x, 4, true, "none")).n).toBe(0);
  expect((await turn(x, 4, true, "p/m", "..")).n).toBe(0);
});

test("quiet-mail: mission-hook prompt gives the held notes to the turn of a lead by birth (mediator on); a self-labelled lead, an archived one, a chat, or the mediator off gets nothing (codex round 1)", async () => {
  const x = ledger([note("a", 0)]), home = join(x.dir, "home"), ph = join(home, ".paseo"), cfg = join(x.dir, "config.json");
  mkdirSync(join(ph, "agents", "d1"), { recursive: true });
  const rec = (id: string, more: Record<string, unknown>) => writeFileSync(join(ph, "agents", "d1", `${id}.json`), JSON.stringify({ id, ...more }));
  rec("lead-1", { labels: { role: "lead", project: "p", mission: "m" }, metadata: { mission: { key: "p/m" } } });
  rec("self-1", { labels: { role: "lead", project: "p", mission: "m" } });
  rec("old-1", { labels: { role: "lead", project: "p", mission: "m" }, metadata: { mission: { key: "p/m" } }, archivedAt: "2026-12-22T00:00:00Z" });
  rec("chat-1", { labels: {} });
  const hook = (agent: string, mediator: string, closed = false) => {
    writeFileSync(cfg, JSON.stringify({ projects: { p: x.dir }, ledgerDir: x.dir, paseoHome: ph, mediator }));
    const r = spawnSync("bash", ["-c", `bun "$0" prompt <<< '{"prompt":"go on"}'${closed ? " | (exec 0<&-; sleep 1)" : ""}`, join(import.meta.dir, "..", "bin", "mission-hook.ts")], { encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: home, PASEO_HOME: ph, MISSION_CONFIG: cfg, MISSION_SOCKET: "off", PASEO_AGENT_ID: agent } });
    return { code: r.status, out: r.stdout };
  };
  for (const who of ["chat-1", "self-1", "old-1"]) expect([who, hook(who, "on")]).toEqual([who, { code: 0, out: "" }]);
  expect(hook("lead-1", "off")).toEqual({ code: 0, out: "" });
  // Claude closed its end: the turn did not get the block, so nothing is marked
  expect(hook("lead-1", "on", true).code).toBe(0);
  expect(x.read().filter((l) => l.kind === "delivered")).toEqual([]);
  const r = hook("lead-1", "on");
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toEqual({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: expect.stringContaining("q/other, ") } });
  expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toContain(": note a");
  expect(x.read().filter((l) => l.kind === "delivered").map((l) => [l.id, l.via])).toEqual([["a", "turn"]]);
  // the next turn: nothing waits
  expect(hook("lead-1", "on")).toEqual({ code: 0, out: "" });
});
