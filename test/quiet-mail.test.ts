// quiet-mail (the human, 12-23: "Let's not having mission interconnection unless it is improving the velocity, otherwise
// let those wait in queue, strictly prohibit no ack"): a held note goes with its lead's next turn, by the prompt hook
// (server/mediator.ts mailForTurn, bin/mission-hook prompt), never by a turn of its own.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { flock } from "../server/core/lock.ts";
import { loadConfig } from "../server/core/config.ts";
import { mailLeadIn } from "../server/core/hooks.ts";
import { append as coreAppend } from "../server/core/ledger-cmds.ts";
import { mailForTurn, mailLock } from "../server/mediator.ts";
import { requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";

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

test("quiet-mail: a turn of a lead that a person is moving gets none of its held notes; they come after the move", async () => {
  const x = ledger([note("a", 0)]), requestId = requestIdOf("a".repeat(64)), time = new Date(T).toISOString();
  const save = (more: Partial<Saved>) => writeFileSync(join(x.dir, requestFile(requestId)), requestText({ version: 1, sequence: 1, requestId, checkId: "a".repeat(64), mission: "p/m", part: "lead", from: "ink", to: "sky", place: "home", server: "s", agentId: "one", born: time, gen: "1", workspace: "w",
    logins: ["1", "2"], model: null, mode: null, thinking: null, last: "", state: "pending", code: "turn", revision: 1, at: time, since: time, looked: time, asked: "account-" + requestId, ...more }));
  save({}); expect(await turn(x, 1)).toEqual({ n: 0, text: "", during: -1 }); expect(x.read()).toHaveLength(1);
  save({ state: "moved", code: "done", sent: time, there: true }); expect((await turn(x, 2)).n).toBe(1);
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

test("quiet-mail: a ledger whose last line has no end, and a delivered line written with spaces, are read right (codex round 2)", async () => {
  const x = ledger([note("a", 0), note("b", 1)]);
  appendFileSync(x.file, JSON.stringify({ t: iso(1), kind: "delivered", id: "b" }).replace('"kind":"delivered"', '"kind": "delivered"') + "\n" + JSON.stringify({ t: iso(2), by: "x", kind: "step", text: "no end" }));
  const r = await turn(x, 3);
  expect([r.n, r.text.includes("note b")]).toEqual([1, false]);
  // every line reads, the step line whole and the delivered line after it
  expect(x.read().map((l) => [l.kind, l.id ?? l.text])).toEqual([["msg", "a"], ["msg", "b"], ["delivered", "b"], ["step", "no end"], ["delivered", "a"]]);
});

test("quiet-mail: an untagged lead takes no mail while the other daemon has the mission's lead, though it once steered a leg (codex round 2)", () => {
  const d = join(root, String(n++)), A = join(d, "a"), B = join(d, "b"), cfgFile = join(d, "config.json");
  mkdirSync(join(A, "agents", "d1"), { recursive: true }); mkdirSync(join(B, "agents", "d1"), { recursive: true }); mkdirSync(join(d, "p"), { recursive: true });
  writeFileSync(join(A, "agents", "d1", "olda111.json"), JSON.stringify({ id: "olda111", labels: { role: "lead", project: "p", mission: "m" } }));
  writeFileSync(join(B, "agents", "d1", "newb222.json"), JSON.stringify({ id: "newb222", labels: { role: "lead", project: "p", mission: "m" }, metadata: { mission: { key: "p/m" } } }));
  writeFileSync(join(d, "p", "m.jsonl"), JSON.stringify({ t: iso(0), by: "paseo-olda111", kind: "leg", leg: "a", state: "next", text: "a" }) + "\n");
  writeFileSync(cfgFile, JSON.stringify({ projects: { p: d }, ledgerDir: d, paseoHome: A }));
  const cfg = loadConfig({ MISSION_CONFIG: cfgFile, HOME: d, PASEO_HOME: A });
  expect(mailLeadIn(cfg, "olda111", [A, B])).toBeNull();
  expect(mailLeadIn(cfg, "newb222", [A, B])).toEqual({ project: "p", mission: "m" });
  // alone, the old lead that steered a leg is the sole lead (a lead from before the tag)
  expect(mailLeadIn(cfg, "olda111", [A])).toEqual({ project: "p", mission: "m" });
});

test("quiet-mail: the plugin core's ledger append gives a line with no end its end first (codex round 4)", () => {
  const x = ledger([note("a", 0)]);
  appendFileSync(x.file, JSON.stringify({ t: iso(1), kind: "delivered", id: "a", via: "turn" }));
  coreAppend(x.file, { t: iso(2), by: "x", kind: "step", text: "after" });
  expect(x.read().map((l) => l.kind)).toEqual(["msg", "delivered", "step"]);
});

test("quiet-mail: the plugin's command line (bin/run.ts) runs send and inbox on the app, as the bin and the mission tool do (codex round 5)", async () => {
  const { runCommand } = await import("../bin/run.ts");
  const x = ledger([note("a", 0)]), cfg = join(x.dir, "config.json");
  writeFileSync(cfg, JSON.stringify({ projects: { p: x.dir }, ledgerDir: x.dir, paseoHome: join(x.dir, "ph"), mediator: "on" }));
  let out = "";
  const code = await runCommand(["inbox", "p/m"], { HOME: x.dir, MISSION_CONFIG: cfg, MISSION_SOCKET: "off", PASEO_HOME: join(x.dir, "ph"), MISSION_HUMAN: "1" }, (t) => { out += t; }, (t) => { out += t; });
  expect([code, out.split("\n").at(-2)]).toEqual([0, "held notes go with the next turn of the lead of p/m (a Claude lead: its prompt hook), or with a --now note or the reporter's word to it; none of them starts one"]);
});

test("quiet-mail: the plugin's command line gives the app a named sender (MISSION_FAR_SENDER), as the bin does (codex round 6)", async () => {
  const { runCommand } = await import("../bin/run.ts");
  const x = ledger([]), cfg = join(x.dir, "config.json");
  writeFileSync(cfg, JSON.stringify({ projects: { p: x.dir }, ledgerDir: x.dir, paseoHome: join(x.dir, "ph"), mediator: "on" }));
  let out = "";
  // no daemon here: the send fails before Paseo, but not as the human's word: a sender's ack is refused first
  const code = await runCommand(["send", "p/m", "thanks"], { HOME: x.dir, MISSION_CONFIG: cfg, MISSION_SOCKET: "off", PASEO_HOME: join(x.dir, "ph"), MISSION_FAR_SENDER: "tick" }, (t) => { out += t; }, (t) => { out += t; });
  expect([code, out]).toEqual([1, expect.stringContaining("only an ack")]);
});
