// mission-mediator, leg inbox (docs/missions/mission-mediator.md): the sender mark on a same-host lead's send, --fyi and
// --now, the shadow lines (msg before the send, delivered after it) and mission inbox. Delivery stays as it was.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";

import { disk } from "../server/disk.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { mcpTool, type Run } from "../cmds/mcp.ts";
import { portOn } from "../server/daemon-port.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { runOnApp } from "../server/send-app.ts";
import { requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Config, Host, PaseoPort, PortAgent } from "../src/mission/types.ts";

type Sent = { id: string; text: string; opts: Record<string, unknown> };
const NOW = Date.parse("2026-12-17T09:00:00Z");
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const target: PortAgent = { id: "tttttttt-1", title: "m: p/m", status: "running", metadata: {}, workspaceId: "w", cwd: "/w", createdAt: "2026-12-16T00:00:00Z", background: false,
  labels: { role: "lead", project: "p", mission: "m" } };
/** the agent records of this machine: a lead of q/other, a worker (no mission), the reporter of p */
const RECORDS: Record<string, Record<string, string>> = {
  "lead-q-1": { role: "lead", project: "q", mission: "other" },
  "worker-1": { "paseo.parent-agent-id": "lead-q-1" },
  "reporter-p": { role: "lead", project: "p", mission: "reporter" },
  // a lead that retire set aside, and a worker with its parent's labels: no lead
  "retired-q": { role: "retired", project: "q", mission: "other" },
  "retired-rep": { role: "retired", project: "p", mission: "reporter" },
  "worker-labelled": { project: "q", mission: "other", "paseo.parent-agent-id": "lead-q-1" },
};

const reporter = { id: "reporter-p", labels: RECORDS["reporter-p"], metadata: { mission: { key: "p/reporter" } } };
const root = mkdtempSync(join(tmpdir(), "send-mediator-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

type Call = { argv: string[]; agentId?: string; remote?: { mission: string; host: string; name: string }; sender?: string; tty?: boolean };
/** each call through the real app scope, in a world of its own: the one lead of p/m, over portOn and a fake client.
 *  fail: the client throws on this text. */
async function run(calls: Call[], o: { mediator?: "off" | "shadow" | "on"; mediatorWindow?: number; fail?: string; now?: number; noWrite?: (text: string) => boolean; seed?: Record<string, unknown>[]; raw?: string; lead?: string; bases?: () => Promise<Record<string, string>>; far?: boolean; /** files beside the ledgers */ beside?: Record<string, string> } = {}) {
  const d = join(root, String(n++)), proj = join(d, "proj"), ledgers = join(d, "ledgers"), ph = join(d, "ph");
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true }); mkdirSync(join(ledgers, "p"), { recursive: true }); mkdirSync(join(ph, "agents", "d1"), { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "m.md"), "# m\n");
  writeFileSync(join(ledgers, "p", "m.jsonl"), (o.seed ?? []).map((l) => JSON.stringify(l) + "\n").join("") + (o.raw ?? ""));
  for (const [id, labels] of Object.entries(RECORDS)) writeFileSync(join(ph, "agents", "d1", `${id}.json`), JSON.stringify(id === reporter.id ? reporter : { id, labels }));
  if (o.lead) writeFileSync(join(ph, "agents", "d1", target.id + ".json"), JSON.stringify({ id: target.id, labels: target.labels, provider: o.lead, metadata: { mission: { key: "p/m" } } }));
  for (const [name, text] of Object.entries(o.beside ?? {})) writeFileSync(join(ledgers, name), text);
  const sent: Sent[] = [];
  const client = { sendAgentMessage: async (id: string, text: string, opts: Record<string, unknown> = {}) => {
    if (o.fail !== undefined && text.includes(o.fail)) throw new Error("the daemon went away");
    sent.push({ id, text, opts });
    return { deliveryStatus: "queued", guidance: "Queued, not delivered yet.", messageId: `pm-${sent.length}` };
  } };
  const port = { ...portOn(client), agents: async () => [{ ...target, cwd: proj }, reporter], workspaces: async () => [], ...(o.bases ? { providerBases: o.bases } : {}) } as unknown as PaseoPort;
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, ...(o.far ? { farLeadOf: (k: string) => (k === "p/m" ? { agentId: target.id, serverId: "srv_b" } as never : null) } : {}), out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; },
    // a disk that refuses a write to the receiver's ledger (full, read-only)
    append: (p, text) => { if (o.noWrite && p.endsWith("/p/m.jsonl") && o.noWrite(text)) throw new Error("no space left on device"); disk.append(p, text); } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const app = mission({ cfg: { ...base, projects: { p: proj, q: proj }, ledgerDir: ledgers, paseoHome: ph, home: d, cacheDir: join(d, "cache"), ...(o.mediator ? { mediator: o.mediator } : {}), ...(o.mediatorWindow ? { mediatorWindow: o.mediatorWindow } : {}) },
    host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: o.now ?? NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  const codes: number[] = [];
  try {
    for (const c of calls) codes.push(await live.run(app.main, { input: { argv: c.argv, agentId: c.agentId ?? "", taskActor: "", cwd: proj,
      ...(c.remote ? { remote: c.remote } : {}), ...(c.sender ? { sender: c.sender } : {}), ...(c.tty !== undefined ? { tty: c.tty } : {}) } }));
  } finally { await live.close(); }
  const ledger = readFileSync(join(ledgers, "p", "m.jsonl"), "utf8");
  return { sent, said, codes, ledger, lines: ledger.split("\n").filter((l) => l !== "" && l !== "{not json").map((l) => JSON.parse(l) as Record<string, unknown>), d, ledgers, proj };
}
const send = (text: string, more: Partial<Call> = {}, flags: string[] = []): Call => ({ argv: ["send", "p/m", text, ...flags], ...more });

test("a lead of this machine says whose message it is, as a far lead does; the human, a sender, a worker and the reporter's forms stay", async () => {
  const r = await run([
    send("from a lead here", { agentId: "lead-q-1" }),
    send("from far", { agentId: "far-1", remote: { mission: "q/far", host: "srv_b", name: "b" } }),
    send("from the human"),
    send("From tick on host b: build done", { sender: "tick" }),
    send("from a worker", { agentId: "worker-1" }),
    send("go on", { agentId: "reporter-p" }),
    send("which one?", { agentId: "reporter-p" }, ["--ask"]),
  ]);
  expect(r.codes).toEqual([0, 0, 0, 0, 0, 0, 0]);
  expect(r.said.err).toBe("");
  expect(r.sent.map((s) => s.text)).toEqual([
    "(from the lead of q/other) from a lead here",
    "(from the lead of q/far, on another host) from far",
    "from the human",
    "From tick on host b: build done",
    "from a worker",
    "From the reporter of p (the human's word): go on",
    'Question from the reporter of p (its own question, not the human\'s word; answer with: mission send p/reporter "..."): which one?',
  ]);
  // delivery as before: only the human at a shell steers
  expect(r.sent.map((s) => s.opts.activeTurnBehavior)).toEqual(["queue", "queue", "steer", "queue", "queue", "queue", "queue"]);
});

test("only role lead makes a lead: a retired lead, a retired reporter and a worker with mission labels send as they are", async () => {
  const r = await run([send("old lead", { agentId: "retired-q" }), send("old reporter", { agentId: "retired-rep" }), send("labelled worker", { agentId: "worker-labelled" })], { mediator: "shadow" });
  expect(r.codes).toEqual([0, 0, 0]);
  expect(r.sent.map((s) => s.text)).toEqual(["old lead", "old reporter", "labelled worker"]);
  // no reporter's sent line, and no lead's name as the sender
  expect(r.lines.filter((l) => l.kind === "msg").map((l) => [l.from, l.cls])).toEqual([["paseo-retired", "fold"], ["paseo-retired", "fold"], ["paseo-worker-", "fold"]]);
  expect(existsSync(join(r.ledgers, "p", "reporter.jsonl"))).toBe(false);
});

test("--fyi and --now go as any send today; both at once is an error that sends nothing", async () => {
  const r = await run([send("a note", { agentId: "lead-q-1" }, ["--fyi"]), send("stop", { agentId: "lead-q-1" }, ["--now"]), send("both", { agentId: "lead-q-1" }, ["--fyi", "--now"])]);
  expect(r.codes).toEqual([0, 0, 1]);
  expect(r.said.err).toBe("mission: give --fyi or --now, not both\n");
  expect(r.sent.map((s) => [s.text, s.opts.activeTurnBehavior])).toEqual([["(from the lead of q/other) a note", "queue"], ["(from the lead of q/other) stop", "queue"]]);
});

test("mediator off (the default): the receiver's ledger gets no line", async () => {
  for (const mediator of [undefined, "off" as const]) {
    const r = await run([send("hi", { agentId: "lead-q-1" }, ["--fyi"]), send("from the human")], mediator ? { mediator } : {});
    expect(r.codes).toEqual([0, 0]);
    expect(r.ledger).toBe("");
  }
});

test("shadow: a msg line before each send and a delivered line after it, with Paseo's message id; the class says what the mediator would do (a reporter's own question is never held: now)", async () => {
  const r = await run([
    send("from the human"),
    send("go on", { agentId: "reporter-p" }),
    send("which one?", { agentId: "reporter-p" }, ["--ask"]),
    send("a note", { agentId: "lead-q-1" }, ["--fyi"]),
    send("stop", { agentId: "lead-q-1" }, ["--now"]),
    send("plain", { agentId: "lead-q-1" }),
    send("from far", { agentId: "far-1", remote: { mission: "q/far", host: "srv_b", name: "b" } }),
    send("build done", { sender: "tick" }),
    send("from a worker", { agentId: "worker-1" }),
  ], { mediator: "shadow" });
  expect(r.codes).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const msgs = r.lines.filter((l) => l.kind === "msg"), dels = r.lines.filter((l) => l.kind === "delivered");
  expect(msgs.map((l) => [l.from, l.cls, l.text, l.shadow])).toEqual([
    ["human", "human", "from the human", true], ["p/reporter", "human", "go on", true], ["p/reporter", "now", "which one?", true],
    ["q/other", "fyi", "a note", true], ["q/other", "now", "stop", true], ["q/other", "fold", "plain", true],
    ["q/far", "fold", "from far", true], ["tick", "fold", "build done", true], ["paseo-worker-", "fold", "from a worker", true],
  ]);
  // each msg, then its delivered line, in the order of the sends; the ids pair them, and differ
  expect(r.lines.filter((l) => l.kind === "msg" || l.kind === "delivered").map((l) => l.kind)).toEqual(Array(9).fill(["msg", "delivered"]).flat());
  expect(dels.map((l) => l.id)).toEqual(msgs.map((l) => l.id));
  expect(new Set(msgs.map((l) => l.id)).size).toBe(9);
  expect(dels.map((l) => l.paseo)).toEqual(r.sent.map((_, i) => `pm-${i + 1}`));
  expect(msgs[0]).toMatchObject({ t: "2026-12-17T09:00:00Z", by: "human" });
  expect(msgs[3]).toMatchObject({ by: "paseo-lead-q-" });
  // the reporter's sent line in its own ledger is as before
  expect(readFileSync(join(r.ledgers, "p", "reporter.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l).kind)).toEqual(["sent", "sent"]);
  // the text Paseo gets is as with mediator off
  expect(r.sent[3]?.text).toBe("(from the lead of q/other) a note");
});

test("shadow: a failed send writes no delivered line and fails as before; mission inbox lists what waits, the oldest first", async () => {
  const r = await run([
    send("first, lost", { agentId: "lead-q-1" }),
    send("went through", { agentId: "lead-q-1" }, ["--now"]),
    send("second, lost\nwith a second line", {}),
    { argv: ["inbox", "p/m"] },
  ], { mediator: "shadow", fail: "lost" });
  expect(r.codes).toEqual([1, 0, 1, 0]);
  expect(r.said.err).toContain("the daemon went away");
  expect(r.lines.map((l) => l.kind)).toEqual(["msg", "msg", "delivered", "msg"]);
  expect(r.said.out.split("\n").filter((l) => l.startsWith("inbox") || l.startsWith("  "))).toEqual([
    "inbox p/m: 2 messages wait, the oldest first",
    "  0 min ago · from q/other · fold: first, lost",
    "  0 min ago · from human · human: second, lost / with a second line",
  ]);
});

test("shadow: a line that cannot be written warns on stderr and the send goes on, with Paseo's own answer", async () => {
  const all = await run([send("hi", { agentId: "lead-q-1" })], { mediator: "shadow", noWrite: () => true });
  expect(all.codes).toEqual([0]);
  expect(all.sent.map((s) => s.text)).toEqual(["(from the lead of q/other) hi"]);
  expect(all.said.out).toContain("queued");
  expect(all.said.err).toBe("mission: shadow: the msg line of p/m is not written (no space left on device); the message goes on\n"
    + "mission: shadow: the delivered line of p/m is not written (no space left on device); the message went\n");
  expect(all.ledger).toBe("");
  const late = await run([send("hi", { agentId: "lead-q-1" })], { mediator: "shadow", noWrite: (x) => x.includes('"delivered"') });
  expect([late.codes, late.sent.length, late.lines.map((l) => l.kind)]).toEqual([[0], 1, ["msg"]]);
  expect(late.said.err).toBe("mission: shadow: the delivered line of p/m is not written (no space left on device); the message went\n");
  // a failed send still fails as before, whatever shadow could write
  const failed = await run([send("lost", { agentId: "lead-q-1" })], { mediator: "shadow", fail: "lost", noWrite: () => true });
  expect(failed.codes).toEqual([1]);
  expect(failed.said.err).toContain("the daemon went away");
});

test("shadow: after a send Paseo took, nothing waits in mission inbox", async () => {
  const r = await run([send("delivered", { agentId: "lead-q-1" }), { argv: ["inbox", "p/m"] }], { mediator: "shadow" });
  expect(r.codes).toEqual([0, 0]);
  expect(r.said.out.split("\n")).toContain("inbox p/m: nothing waits");
});

test("on: a plain or fyi note is held: a msg line, no call to Paseo, the SEND table says it waits for the lead's next turn", async () => {
  const r = await run([
    send("plain", { agentId: "lead-q-1" }),
    send("a note", { agentId: "lead-q-1" }, ["--fyi"]),
    send("from far", { agentId: "far-1", remote: { mission: "q/far", host: "srv_b", name: "b" } }),
    { argv: ["inbox", "p/m"] },
  ], { mediator: "on" });
  expect(r.codes).toEqual([0, 0, 0, 0]);
  expect(r.said.err).toBe("");
  expect(r.sent).toEqual([]);
  expect(r.lines.map((l) => [l.kind, l.from, l.cls, l.text, l.shadow])).toEqual([
    ["msg", "q/other", "fold", "plain", undefined], ["msg", "q/other", "fyi", "a note", undefined], ["msg", "q/far", "fold", "from far", undefined],
  ]);
  const out = r.said.out.split("\n");
  expect(out.filter((l) => l.includes(" held ") && l.includes("waits for the lead's next turn: mission inbox p/m"))).toHaveLength(3);
  expect(out.filter((l) => l.startsWith("inbox") || l.startsWith("  ") || l.startsWith("held notes"))).toEqual([
    "inbox p/m: 3 messages wait, the oldest first",
    "  0 min ago · from q/other · fold: plain",
    "  0 min ago · from q/other · fyi: a note",
    "  0 min ago · from q/far · fold: from far",
    "held notes go with the next turn of the lead of p/m (a Claude lead: its prompt hook), or with a --now note or the reporter's word to it; none of them starts one",
  ]);
});

test("on: a held note of a lead with no prompt hook (on a linked host, or no Claude) says what brings it there; of a Claude lead the words stay", async () => {
  const calls = [send("plain", { agentId: "lead-q-1" }), { argv: ["inbox", "p/m"] }];
  const TURN = ["waits for the lead's next turn: mission inbox p/m", "held notes go with the next turn of the lead of p/m (a Claude lead: its prompt hook), or with a --now note or the reporter's word to it; none of them starts one"];
  const NONE = ["waits until a --now message takes it along or the lead runs mission inbox p/m", "held notes wait: the lead of p/m has no prompt hook, so its next turn does not take them. A --now note or the reporter's word to it takes them along, or the lead reads them with mission inbox p/m; a held note starts no turn"];
  // the command on a linked host has no inbox (server/lead-shim.ts), and its tools neither
  const FAR = ["waits until a --now message or the reporter's word takes it along", "held notes wait: the lead of p/m is on a linked host, where its next turn does not take them. A --now note or the reporter's word to it takes them along; a held note starts no turn"];
  let asked = 0;
  const bases = async () => { asked++; return { "codex-b": "codex", "claude-b": "claude" }; };
  for (const [name, o, want] of [["claude", { lead: "claude", bases }, TURN], ["no record", { bases }, TURN], ["codex", { lead: "codex", bases }, NONE], ["pi", { lead: "pi", bases }, NONE], ["far", { lead: "claude", far: true, bases }, FAR]] as const) {
    const r = await run(calls, { mediator: "on", ...o }), out = r.said.out.split("\n");
    expect([name, r.codes, r.sent, out.find((l) => l.includes(" held "))?.split(" held ")[1]?.trim(), out.find((l) => l.startsWith("held notes"))]).toEqual([name, [0, 0], [], ...want]);
  }
  // a profile: what it is built on is asked in a send; inbox asks no daemon, and does not know it
  expect(asked).toBe(0);
  const own = await run(calls, { mediator: "on", lead: "codex-b", bases }), built = await run(calls, { mediator: "on", lead: "claude-b", bases });
  expect([own.said.out.includes(NONE[0] ?? "x"), own.said.out.includes(TURN[1] ?? "x"), built.said.out.includes(TURN[0] ?? "x"), asked]).toEqual([true, true, true, 2]);
  // a daemon that fails or stands: the note is held all the same, in the words of before
  for (const bad of [async () => { throw new Error("no"); }, () => new Promise<never>(() => {})]) {
    const r = await run(calls.slice(0, 1), { mediator: "on", lead: "codex-b", bases: bad });
    expect([r.codes, r.lines.map((l) => l.kind), r.said.out.includes(TURN[0] ?? "x")]).toEqual([[0], ["msg"], true]);
  }
});

test("on: the plugin's send and inbox know a lead on a linked host by its token", async () => {
  const d = join(root, String(n++)), ledgers = join(d, "ledgers"), cfg = { ...base, projects: { p: d }, ledgerDir: ledgers, paseoHome: join(d, "ph"), home: d, cacheDir: join(d, "cache"), mediator: "on" as const };
  mkdirSync(join(ledgers, "p"), { recursive: true }); mkdirSync(join(d, "ph", "agents"), { recursive: true });
  tokenStore(leadTokensFile(ledgers)).mint({ mission: "p/m", agentId: target.id, serverId: "srv_b" });
  const port = { agents: async () => [target, reporter], workspaces: async () => [] } as unknown as PaseoPort;
  const go = async (...argv: string[]): Promise<string> => { const r = await runOnApp(argv, { cfg, cwd: d, now: () => NOW, paseo: async () => port, check: async () => { throw new Error("no checks"); } } as unknown as Parameters<typeof runOnApp>[1], { tool: true, sender: "tick" }); expect([r.code, r.stderr]).toEqual([0, ""]); return r.stdout; };
  expect(await go("send", "p/m", "build done")).toContain("waits until a --now message or the reporter's word takes it along");
  expect(await go("inbox", "p/m")).toContain("the lead of p/m is on a linked host");
});

test("quiet-mail: an ack is refused with one line, nothing written or sent, in any mode; a short text with a sha, a path or a question goes; the human's word and the reporter's notes always go", async () => {
  const ACK = "mission: that text is only an ack, and missions send no acks: send a fact, a sha, a path or a question, or nothing\n";
  for (const mediator of ["on", "off"] as const) {
    for (const c of [send("thanks!", { agentId: "lead-q-1" }), send("Got it, thanks", { agentId: "lead-q-1" }, ["--now"]), send("noted", { agentId: "far-1", remote: { mission: "q/far", host: "srv_b", name: "b" } }), send("ok", { sender: "tick" })]) {
      const r = await run([c], { mediator });
      expect([mediator, c.argv[2], r.codes, r.said.err, r.sent, r.lines]).toEqual([mediator, c.argv[2], [1], ACK, [], []]);
    }
  }
  const r = await run([
    send("ok, 1f71269d is on main", { agentId: "lead-q-1" }),
    send("thanks: src/a.ts is yours", { agentId: "lead-q-1" }),
    send("ok?", { agentId: "lead-q-1" }),
    send("thanks"),
    send("thanks", { agentId: "reporter-p" }),
    send("ok", { agentId: "reporter-p" }, ["--ask"]),
  ], { mediator: "on" });
  expect(r.codes).toEqual([0, 0, 0, 0, 0, 0]);
  // the three notes wait; the human's word and the reporter's two notes go at once (the first carries the held notes)
  expect(r.lines.filter((l) => l.kind === "msg").map((l) => [l.text, l.cls])).toEqual([["ok, 1f71269d is on main", "fold"], ["thanks: src/a.ts is yours", "fold"], ["ok?", "fold"], ["thanks", "human"], ["thanks", "human"], ["ok", "now"]]);
  expect(r.sent).toHaveLength(3);
});

test("on: the human's word and --now go direct, as today, with a msg and a delivered line; no shadow flag", async () => {
  const r = await run([
    send("from the human"),
    send("go on", { agentId: "reporter-p" }),
    send("stop", { agentId: "lead-q-1" }, ["--now"]),
    send("x", { agentId: "lead-q-1" }, ["--fyi", "--now"]),
  ], { mediator: "on" });
  expect(r.codes).toEqual([0, 0, 0, 1]);
  expect(r.sent.map((s) => [s.text, s.opts.activeTurnBehavior])).toEqual([
    ["from the human", "steer"], ["From the reporter of p (the human's word): go on", "queue"], ["(from the lead of q/other) stop", "queue"],
  ]);
  expect(r.lines.map((l) => [l.kind, l.cls ?? l.paseo, l.shadow])).toEqual([
    ["msg", "human", undefined], ["delivered", "pm-1", undefined], ["msg", "human", undefined], ["delivered", "pm-2", undefined],
    ["msg", "now", undefined], ["delivered", "pm-3", undefined],
  ]);
});

test("on: a note whose msg line cannot be written is not held and not sent: it fails, and says how to send it", async () => {
  const r = await run([send("lost", { agentId: "lead-q-1" })], { mediator: "on", noWrite: () => true });
  expect([r.codes, r.sent, r.ledger]).toEqual([[1], [], ""]);
  expect(r.said.err).toBe("mission: the note to p/m is not held (no space left on device): nothing was sent. Send it again, or with --now\n");
});

test("the MCP send tool: fyi and now are the flags; both, or a flag as the text, runs nothing", async () => {
  const calls: string[][] = [];
  const runner: Run = async (argv) => { calls.push(argv); return { code: 0, out: "ok", err: "" }; };
  const s = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), mcpTool], presets: [preset(mcpTool.runner, () => runner)] }).ready;
  try {
    const argv = (a: Record<string, unknown>) => s.run(mcpTool.argv, { input: { name: "send", a } });
    expect(await argv({ mission: "p/m", text: "hi", fyi: true })).toEqual(["send", "p/m", "hi", "--fyi"]);
    expect(await argv({ mission: "p/m", text: "hi", now: true, ask: true })).toEqual(["send", "p/m", "hi", "--ask", "--now"]);
    expect(await argv({ mission: "p/m", text: "hi", fyi: false, now: false })).toEqual(["send", "p/m", "hi"]);
    const say = async (a: Record<string, unknown>) => ((await s.run(mcpTool.handle, { input: { m: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send", arguments: a } }, env: { PASEO_AGENT_ID: "a1" } } })) as { result: { content: { text: string }[]; isError: boolean } }).result;
    expect((await say({ mission: "p/m", text: "hi", fyi: true, now: true })).content[0]?.text).toBe("give fyi or now, not both");
    expect((await say({ mission: "p/m", text: "--now" })).content[0]?.text).toBe("the text cannot be --now");
    expect((await say({ mission: "p/m", text: "hi", fyi: "yes" })).content[0]?.text).toBe("fyi must be a boolean");
    expect(calls).toEqual([]);
    expect((await say({ mission: "p/m", text: "hi", now: true })).isError).toBe(false);
    expect(calls).toEqual([["send", "p/m", "hi", "--now"]]);
  } finally { await s.close(); }
});

test("the config word mediator: off, shadow, on or left out; mediatorWindow minutes above 0; any other is a config error", () => {
  const d = join(root, "cfg"); mkdirSync(d, { recursive: true });
  const at = (mediator: unknown, more: Record<string, unknown> = {}) => {
    writeFileSync(join(d, "config.json"), JSON.stringify({ ledgerDir: join(d, "l"), projects: {}, ...(mediator === undefined ? {} : { mediator }), ...more }));
    return spawnSync(process.execPath, [join(import.meta.dir, "..", "cmds", "mission.ts"), "inbox", "p/m"], { encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CONFIG: join(d, "config.json"), MISSION_TELEMETRY: "off", MISSION_SOCKET: "off" } });
  };
  for (const bad of ["yes", 1, true]) {
    const r = at(bad);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`mission: config file ${join(d, "config.json")}: "mediator" is "off", "shadow", "on" or left out, not ${JSON.stringify(bad)}\n`);
  }
  for (const bad of [0, -5, "15"]) expect(at("on", { mediatorWindow: bad }).stderr).toBe(`mission: config file ${join(d, "config.json")}: "mediatorWindow" is minutes, more than 0, not ${JSON.stringify(bad)}\n`);
  // a good word: the command runs (p is no project of this config)
  for (const good of [undefined, "off", "shadow", "on"]) expect(at(good).stderr).toBe("mission: unknown project: p\n");
});

test("quiet-mail: --now wakes the lead, and the held notes go with it in the same message, the note first; the reporter's word carries them too; the human's steer does not (it joins a running turn: codex round 1)", async () => {
  const r = await run([send("a note", { agentId: "lead-q-1" }), send("b note", { agentId: "lead-q-1" }, ["--fyi"]), send("your leg a waits on my sha 1f71269d", { agentId: "lead-q-1" }, ["--now"]), { argv: ["inbox", "p/m"] }], { mediator: "on" });
  expect(r.codes).toEqual([0, 0, 0, 0]);
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]?.text).toBe('(from the lead of q/other) your leg a waits on my sha 1f71269d\n\nMailbox: 2 notes (1 fold, 1 fyi)\nText is shown as markdown.\nq/other, 0 min ago: a note\nq/other, 0 min ago, fyi: b note\nReply only if it unblocks work: mission send <its sender> "...". No acks.');
  expect(r.sent[0]?.opts.activeTurnBehavior).toBe("queue");
  const ids = Object.fromEntries(r.lines.filter((l) => l.kind === "msg").map((l) => [String(l.text), l.id]));
  expect(r.lines.filter((l) => l.kind === "delivered").map((l) => [l.id, l.with, l.paseo])).toEqual([
    [ids["your leg a waits on my sha 1f71269d"], undefined, "pm-1"], [ids["a note"], ids["your leg a waits on my sha 1f71269d"], "pm-1"], [ids["b note"], ids["your leg a waits on my sha 1f71269d"], "pm-1"],
  ]);
  expect(r.said.out.split("\n")).toContain("inbox p/m: nothing waits");
  const rep = await run([send("a note", { agentId: "lead-q-1" }), send("go on", { agentId: "reporter-p" })], { mediator: "on" });
  expect([rep.codes, rep.sent.length, rep.sent[0]?.text.split("\n").slice(-2)]).toEqual([[0, 0], 1, ["q/other, 0 min ago: a note", 'Reply only if it unblocks work: mission send <its sender> "...". No acks.']]);
  for (const [who, more] of [["terminal", { tty: true }], ["script", { tty: false }]] as const) {
    const h = await run([send("a note", { agentId: "lead-q-1" }), send("go on", more), { argv: ["inbox", "p/m"] }], { mediator: "on" });
    expect([who, h.codes, h.sent.map((s) => [s.text, s.opts.activeTurnBehavior])]).toEqual([who, [0, 0, 0], [["go on", "steer"]]]);
    expect([who, h.said.out]).toEqual([who, expect.stringContaining("inbox p/m: 1 message waits")]);
  }
  // mediator off: nothing is held, so nothing goes along
  const off = await run([send("a note", { agentId: "lead-q-1" }), send("stop", { agentId: "lead-q-1" }, ["--now"])], {});
  expect(off.sent.map((s) => s.text)).toEqual(["(from the lead of q/other) a note", "(from the lead of q/other) stop"]);
});

test("quiet-mail: the --now note's delivered line names what it carried, so a carried note whose own line failed is not sent again (codex round 2)", async () => {
  const r = await run([send("a note", { agentId: "lead-q-1" }), send("stop the deploy", { agentId: "lead-q-1" }, ["--now"]), send("and the next one", { agentId: "lead-q-1" }, ["--now"]), { argv: ["inbox", "p/m"] }],
    { mediator: "on", noWrite: (text) => text.includes('"with"') });
  expect(r.sent.map((s) => s.text.includes("Mailbox"))).toEqual([true, false]);
  const ids = Object.fromEntries(r.lines.filter((l) => l.kind === "msg").map((l) => [String(l.text), l.id]));
  expect(r.lines.find((l) => l.kind === "delivered" && l.id === ids["stop the deploy"])).toMatchObject({ carried: [ids["a note"]] });
  expect(r.said.out).toContain("inbox p/m: nothing waits");
});

test("quiet-mail: a message that goes at once takes no held notes along while a person moves the lead", async () => {
  const requestId = requestIdOf("a".repeat(64)), time = new Date(NOW).toISOString();
  const file = (more: Partial<Saved>) => ({ [requestFile(requestId)]: requestText({ version: 1, sequence: 1, requestId, checkId: "a".repeat(64), mission: "p/m", part: "lead", from: "ink", to: "sky", place: "home", server: "s", agentId: "tttttttt-1", born: time, gen: "1", workspace: "w",
    logins: ["1", "2"], model: null, mode: null, thinking: null, last: "", state: "pending", code: "turn", revision: 1, at: time, since: time, looked: time, asked: "account-" + requestId, ...more }) });
  for (const [more, along] of [[{}, false], [{ mission: "p/x" }, true], [{ state: "moved", code: "done", sent: time, there: true }, true]] as const) {
    const r = await run([send("a note", { agentId: "lead-q-1" }), send("stop the deploy", { agentId: "lead-q-1" }, ["--now"])], { mediator: "on", beside: file(more) });
    expect(r.sent.map((s) => s.text.includes("Mailbox"))).toEqual([along]); expect(r.said.err).toBe("");
  }
});

test("quiet-mail: a held note after a ledger line with no end gets a line of its own (codex round 3)", async () => {
  const r = await run([send("a note", { agentId: "lead-q-1" }), { argv: ["inbox", "p/m"] }], { mediator: "on", raw: JSON.stringify({ t: "2026-12-23T00:00:00Z", by: "x", kind: "step", text: "no end" }) });
  expect(r.lines.map((l) => [l.kind, l.text])).toEqual([["step", "no end"], ["msg", "a note"]]);
  expect(r.said.out).toContain("inbox p/m: 1 message waits");
});

test("quiet-mail: a ledger that does not read holds back only the held notes: a --now note and the reporter's word still go, alone (codex round 1)", async () => {
  for (const more of [{ agentId: "lead-q-1", flags: ["--now"] }, { agentId: "reporter-p", flags: [] }]) {
    const r = await run([send("stop the deploy", { agentId: more.agentId }, more.flags)], { mediator: "on", seed: [{ t: "2026-12-23T00:00:00Z", by: "x", kind: "msg", id: "a", from: "q/other", cls: "fold", text: "a note" }], raw: "{not json\n" });
    expect([r.codes, r.sent.length, r.sent[0]?.text.includes("Mailbox"), r.said.err]).toEqual([[0], 1, false, expect.stringContaining("mission: on: the held notes of p/m do not go with it (")]);
  }
});

test("on queues Project chat questions and prompts a direct queued reply", async () => {
  const r = await run([send("which one?", { agentId: "reporter-p" }, ["--ask"])], { mediator: "on" });
  expect(r.codes).toEqual([0]);
  expect(r.sent[0]!.opts.activeTurnBehavior).toBe("queue");
  expect(r.sent[0]!.text).toContain('mission send p/reporter "..." --now');
  expect(r.lines.map(l => l.cls ?? l.kind)).toEqual(["now", "delivered"]);
});

test("a remote lead queues peer coordination and manager replies without steering or peer mail", async () => {
  const remote = { mission: "p/far", host: "srv_b", name: "b" };
  const r = await run([
    send("need the build", { agentId: "far-1", remote }),
    send("blocked on build", { agentId: "far-1", remote }, ["--now"]),
    { argv: ["send","p/reporter","build ready"], remote },
  ], { mediator: "on" });
  expect(r.codes).toEqual([0,0,0]);
  expect(r.lines).toEqual([]);
  expect(r.sent.map(x => [x.id,x.opts.activeTurnBehavior])).toEqual(Array(3).fill([reporter.id,"queue"]));
  expect(r.sent[0]!.text).toContain("Coordination from the lead of p/far on another host for p/m");
  expect(r.sent[1]!.text).toContain("--now");
  const lines = readFileSync(join(r.ledgers,"p/reporter.jsonl"),"utf8").trim().split("\n").map(l=>JSON.parse(l));
  expect(lines.map(l=>l.cls ?? l.kind)).toEqual(["now","delivered","now","delivered","now","delivered"]);
});
