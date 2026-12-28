// A move that stops the running turn (rotationStrategy.running "interrupt"; server/interrupt.ts): the stop, what Git says
// before and after it, one move and one message, also when the controller dies or an answer is lost at any call.
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { accountMemory, memoryFile, PERSONS } from "../server/account-memory.ts";
import { portOn } from "../server/daemon-port.ts";
import { interrupter, LOOKS, moveFiles, type MoveStore } from "../server/interrupt.ts";
import { RecoveryRefused } from "../server/recovery-receipt.ts";
import { keepKnown as keepAccounts } from "./known-kinds.ts";
import type { RotationStrategy } from "../shared/rotation-strategy.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const NOW = Date.parse("2026-12-24T09:00:00Z");

/** One daemon with one lead in a turn on claude, whose account is at 97 %; work has room. The lead's folder is a real checkout. */
function world(strategy: RotationStrategy | undefined = { running: "interrupt" }) {
  const root = mkdtempSync(join(tmpdir(), "interrupt-")), dir = join(root, "led"), cwd = join(root, "tree");
  roots.push(root);
  mkdirSync(dir); mkdirSync(cwd);
  const git = (...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: root } }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "a.txt"), "1\n"); git("add", "-A"); git("commit", "-qm", "one");
  writeFileSync(join(cwd, "a.txt"), "2\n"); writeFileSync(join(cwd, "new file.txt"), "x\n");
  const a = { id: "lead", title: null, createdAt: "", updatedAt: "", status: "running", busy: true, activeTurnId: "t1", workspaceId: "w", cwd, background: false, labels: { role: "lead", project: "p", mission: "m" }, metadata: {}, provider: "claude", model: "opus", mode: "auto", thinking: "high" } as unknown as PortAgent;
  const clock = { now: NOW }, said: string[] = [], calls: string[] = [], seen = new Set<string>();
  /** what each account was told, in order; queue: messages and switches that wait */
  const told: string[] = [], queue: { id: string; text: string; to?: string }[] = [];
  const on = { stop: () => {}, refuse: false };
  let turn = 1;
  const start = (text: string) => { a.status = "running"; a.busy = true; a.activeTurnId = "t" + ++turn; told.push(a.provider + ": " + text); };
  const drain = () => { while (a.status !== "running" && queue.length > 0) { const m = queue.shift()!; if (m.to) a.provider = m.to; start(m.text); } };
  const end = () => { a.status = "idle"; a.busy = false; delete a.activeTurnId; };
  const daemon = {
    agents: async () => [structuredClone(a)],
    usage: async () => ["claude", "work"].map((id, i) => ({ id, status: "available", error: "", windows: [{ id: "5h", usedPct: i ? 10 : 97, resetsAt: "" }] })),
    providers: async () => ["claude", "work"], providerBases: async () => ({ work: "claude" }), providerModes: async () => ({}),
    movesOnce: async () => true, queued: async () => queue.length > 0, switching: async () => queue.some((m) => m.to),
    cancelAgent: async () => { calls.push("stop " + a.activeTurnId); on.stop(); end(); },
    switchProvider: async (_id: string, to: { provider: string }, text: string, id = "none") => {
      if (on.refuse) throw new RecoveryRefused("no");
      if (id !== "none" && seen.has(id)) return;
      seen.add(id); calls.push("switch"); queue.push({ id, text, to: to.provider }); drain();
    },
    send: async (_id: string, text: string, how: { messageId?: string }) => { if (how.messageId && seen.has(how.messageId)) return {}; if (how.messageId) seen.add(how.messageId); calls.push("send"); queue.push({ id: how.messageId ?? "", text }); drain(); return {}; },
  };
  const cfg: Config = { projects: {}, ledgerDir: dir, lead: "claude/opus", mode: "", thinking: "", reporterThinking: "", ctxMax: 1, checkTimeout: "1", checkTimeoutRun: "1", home: root, paseoHome: root, claudeHome: root, cacheDir: root, worktrees: {},
    rotation: { accounts: ["claude", "work"], switchAt: 95 }, ...(strategy ? { rotationStrategy: strategy } : {}) };
  const controller = (port: object = daemon, moves: MoveStore = moveFiles(dir), host = "home") => keepAccounts({ cfg, moves, memory: accountMemory(() => clock.now, memoryFile(join(dir, ".account-memory.json"))), now: () => clock.now, everyMs: 0,
    say: (l) => { said.push(l); }, ports: async () => ({ ports: [{ name: host, id: host, port: port as PaseoPort }], close: async () => {} }) });
  const files = () => readdirSync(dir).filter((f) => f.startsWith(".move-"));
  return { a, dir, cwd, git, clock, said, calls, told, queue, on, daemon, cfg, controller, files, end, drain, start };
}

test("a lead in the middle of a command is stopped once, moved once, and told what Git says; the move is on disk until it is seen", async () => {
  const w = world(), k = w.controller(), head = w.git("rev-parse", "HEAD").slice(0, 12);
  await k.look();
  expect(w.calls).toEqual(["stop t1", "switch"]);
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toStartWith("work: Mission stopped your turn and moved you from account claude (out) to work.");
  expect(w.told[0]).toContain(`just before the stop: ${head} on main, 2 changed files ("a.txt", "new file.txt")`);
  expect(w.told[0]).toContain("a commit that ran then was not made");
  expect(w.told[0]).toContain("never repeat one that changes something on a guess");
  expect(w.said.some((l) => /lead lead \(p\/m\) on home moves from claude to work, its running turn stopped/.test(l))).toBe(true);
  expect(w.files()).toHaveLength(1);
  expect(statSync(join(w.dir, w.files()[0]!)).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(w.dir, w.files()[0]!), "utf8")).not.toContain("Mission stopped");
  for (let i = 0; i < 3; i++) { w.clock.now += 60_000; await k.look(); }
  expect(w.files()).toEqual([]);
  expect(w.calls).toEqual(["stop t1", "switch"]);
  expect(w.said.filter((l) => l.includes("its move is done"))).toHaveLength(1);
});

test("a commit that finishes at the stop is told; one that still runs is not cut: the move waits for the turn", async () => {
  const w = world();
  w.on.stop = () => { w.git("add", "-A"); w.git("commit", "-qm", "two"); };
  await w.controller().look();
  expect(w.told[0]).toContain(`After it: ${w.git("rev-parse", "HEAD").slice(0, 12)} on main, no changed files. HEAD moved at the stop`);

  const u = world(), lock = join(u.cwd, ".git/index.lock");
  writeFileSync(lock, "");
  await u.controller().look();
  expect(u.calls).toEqual(["switch"]);
  expect(u.told).toEqual([]);
  expect(u.said.some((l) => l.includes("moves from claude to work, after its turn (a Git command runs in its checkout)"))).toBe(true);
  u.end(); u.drain();
  expect(u.told[0]).toStartWith("work: Mission moved you from account claude");

  // it ends within the wait: stopped after it
  const v = world(), held = join(v.cwd, ".git/index.lock");
  writeFileSync(held, "");
  setTimeout(() => rmSync(held), 300);
  await v.controller().look();
  expect(v.calls).toEqual(["stop t1", "switch"]);

  // a lock the stop itself left behind is named
  const x = world();
  x.on.stop = () => writeFileSync(join(x.cwd, ".git/index.lock"), "");
  await x.controller().look();
  expect(x.told[0]).toContain("A Git lock (index.lock) is still there");
}, 30_000);

test("what cannot be stopped safely moves after its turn, as with no strategy: mail in its queue, an open question, another machine, a folder that does not read, no turn named", async () => {
  const cases: [why: string, (w: ReturnType<typeof world>) => string | void][] = [
    ["a message waits in its queue", (w) => { w.queue.push({ id: "m1", text: "MAIL" }); }],
    ["a question of it is open", (w) => { w.a.asks = [{ id: "1", name: "Bash", kind: "tool" }]; }],
    ["its checkout is on another machine", () => "srv"],
    ["its Git state does not read", (w) => { w.a.cwd = w.cwd + "/gone"; }],
    ["no turn of it is named", (w) => { delete w.a.activeTurnId; }],
  ];
  for (const [why, change] of cases) {
    const w = world(), host = change(w) ?? "home";
    await w.controller(w.daemon, moveFiles(w.dir), host).look();
    expect([why, w.calls, w.files()]).toEqual([why, ["switch"], []]);
    expect([why, w.said.some((l) => l.includes(", after its turn (" + why))]).toEqual([why, true]);
  }
  for (const strategy of [undefined, { running: "after-turn" as const }]) {
    const w = world(strategy === undefined ? {} : strategy);
    if (!strategy) delete w.cfg.rotationStrategy;
    await w.controller().look();
    expect(w.calls).toEqual(["switch"]);
    expect(w.said.at(-1)).toBe("accounts: lead lead (p/m) on home moves from claude to work");
  }
});

test("a turn that ends by itself right before the stop is not started again", async () => {
  const w = world();
  let reads = 0;
  // the look and the memory read it in its turn; the read before the stop finds it done
  await w.controller({ ...w.daemon, agents: async () => { if (++reads === 3) w.end(); return w.daemon.agents(); } }).look();
  expect(w.calls).toEqual([]);
  expect(w.files()).toEqual([]);
  expect(w.said.some((l) => l.includes("did not move to work: its turn ended"))).toBe(true);
});

test("mail that comes between the stop and the move is kept, once, in its order", async () => {
  const w = world();
  w.on.stop = () => { setTimeout(() => { void w.daemon.send("lead", "MAIL", { messageId: "mail" }); }, 0); };
  const daemon = { ...w.daemon, cancelAgent: async () => { await w.daemon.cancelAgent(); await Bun.sleep(5); } };
  const k = w.controller(daemon);
  await k.look();
  expect(w.told).toEqual(["claude: MAIL"]);
  w.end(); w.drain();
  for (let i = 0; i < 3; i++) { w.clock.now += 60_000; await k.look(); }
  expect(w.told.map((t) => t.slice(0, 28))).toEqual(["claude: MAIL", "work: Mission stopped your t"]);
  expect(w.calls).toEqual(["stop t1", "send", "switch"]);
});

test("the controller dies, or loses an answer, at any one call: one stop of the turn, one move, one message", async () => {
  const names = ["agents", "queued", "switching", "cancelAgent", "switchProvider", "send"] as const;
  let runs = 0;
  for (const when of ["before", "after"] as const) for (const dies of [true, false]) for (let at = 1; at < 40; at++) {
    const w = world();
    let n = 0, dead = false, hit = false;
    // the at-th call to the daemon or the move's file fails, before or after it took effect; dies: and all after it
    const over = <A extends unknown[], R>(f: (...x: A) => R) => async (...x: A): Promise<Awaited<R>> => {
      if (dead) throw new Error("dead");
      const mine = ++n === at;
      if (mine) { hit = true; dead = dies; }
      if (mine && when === "before") throw new Error("no answer");
      const out = await f(...x);
      if (mine) throw new Error("no answer");
      return out;
    };
    const port = { ...w.daemon, ...Object.fromEntries(names.map((k) => [k, over(w.daemon[k] as (...x: unknown[]) => unknown)])) };
    const real = moveFiles(w.dir), step = (f: () => void) => { if (dead) throw new Error("dead"); const mine = ++n === at; if (mine) { hit = true; dead = dies; if (when === "before") throw new Error("disk"); } f(); if (mine) throw new Error("disk"); };
    const store: MoveStore = { list: () => { if (dead) throw new Error("dead"); return real.list(); }, put: (x) => step(() => real.put(x)), drop: (x) => step(() => real.drop(x)) };
    const first = w.controller(port, store);
    for (let i = 0; i < 2; i++) { await first.look(); w.clock.now += 60_000; }
    if (!hit) break;
    runs++;
    // the controller starts again, with its files only
    const next = dies ? w.controller() : first;
    for (let i = 0; i < 4; i++) { await next.look(); w.clock.now += 60_000; }
    const all = { when, dies, at, provider: w.a.provider, stops: w.calls.filter((c) => c.startsWith("stop")).length, told: w.told.length, files: w.files() };
    expect(all).toEqual({ when, dies, at, provider: "work", stops: 1, told: 1, files: [] });
  }
  expect(runs).toBeGreaterThan(30);
}, 120_000);

test("a daemon that does not take the move: the agent this program stopped is told to go on where it is, once, and is not stopped again", async () => {
  const w = world();
  w.on.refuse = true;
  const k = w.controller();
  for (let i = 0; i < 4; i++) { await k.look(); w.clock.now += 60_000; }
  expect(w.calls).toEqual(["stop t1", "send"]);
  expect(w.told[0]).toStartWith("claude: Mission stopped your turn to move you from account claude to work, and the move did not go");
  expect(w.files()).toEqual([]);
  w.on.refuse = false;
  await k.look();
  expect(w.calls).toEqual(["stop t1", "send", "switch"]);
  expect(w.said.at(-1)).toContain("after its turn (its daemon did not take the last move at once)");
});

test("a move under way is finished also when the rotation is taken out of the config; an agent that somebody moved since is left", async () => {
  for (const moved of [false, true]) {
    const w = world();
    await w.controller({ ...w.daemon, switchProvider: async () => { throw new Error("no answer"); } }).look();
    expect(w.calls).toEqual(["stop t1"]);
    delete w.cfg.rotation; delete w.cfg.rotationStrategy;
    if (moved) w.a.provider = "third";
    const k = w.controller();
    await k.look(); await k.look();
    expect([moved, w.a.provider, w.told.length, w.files()]).toEqual([moved, moved ? "third" : "work", moved ? 0 : 1, []]);
    if (moved) expect(w.said.some((l) => l.includes("is left: it is on third now"))).toBe(true);
  }
});

test("an agent archived or closed in the middle of its move is left", async () => {
  for (const status of ["archived", "closed"]) {
    const w = world();
    await w.controller({ ...w.daemon, switchProvider: async () => { throw new Error("no answer"); } }).look();
    w.a.status = status;
    await w.controller().look();
    expect([status, w.calls, w.files()]).toEqual([status, ["stop t1"], []]);
  }
});

test("a move's file that does not read is said once, stays where it is, and stops nothing", async () => {
  const w = world(), bad: string[] = [], file = join(w.dir, ".move-" + "0".repeat(32) + ".json");
  writeFileSync(file, "{");
  const store = moveFiles(w.dir, (f) => bad.push(f)), k = w.controller(w.daemon, store);
  for (let i = 0; i < 3; i++) { await k.look(); w.clock.now += 60_000; }
  expect(bad).toEqual([file]);
  expect(readFileSync(file, "utf8")).toBe("{");
  expect(w.calls).toEqual(["stop t1", "switch"]);
  // gone and broken again: a new word
  rmSync(file); store.list(); writeFileSync(file, "["); store.list(); store.list();
  expect(bad).toEqual([file, file]);
});

test("a stop that fails before anything was sent leaves no move under way, and the next look plans the agent again", async () => {
  for (const what of ["queue", "file"]) {
    const w = world(), real = moveFiles(w.dir);
    let fails = true;
    const once = (): void => { if (fails) { fails = false; throw new Error("no answer"); } };
    const k = w.controller({ ...w.daemon, queued: async () => { if (what === "queue") once(); return w.daemon.queued(); } },
      { ...real, put: (x) => { real.put(x); if (what === "file") once(); } });
    await k.look();
    expect([what, w.calls, w.files()]).toEqual([what, [], []]);
    expect([what, w.said.at(-1)]).toEqual([what, expect.stringContaining("did not move to work: nothing was sent: no answer")]);
    await k.look();
    expect([what, w.calls, w.told.length]).toEqual([what, ["stop t1", "switch"], 1]);
  }
});

test("a stop that fails at every look for the same reason is said once, and after LOOKS looks the move goes after the turn, as with no strategy", async () => {
  for (const what of ["queue", "file"]) {
    const w = world(), real = moveFiles(w.dir), no = (): never => { throw new Error("no answer"); };
    const k = w.controller({ ...w.daemon, queued: async () => (what === "queue" ? no() : w.daemon.queued()) }, { ...real, put: (x) => (what === "file" ? no() : real.put(x)) });
    for (let i = 1; i < LOOKS; i++) { await k.look(); w.clock.now += 60_000; }
    expect([what, w.calls, w.files()]).toEqual([what, [], []]);
    expect([what, w.said.filter((l) => l.includes("did not move to work: nothing was sent: no answer")).length]).toEqual([what, 1]);
    for (let i = 0; i < 4; i++) { await k.look(); w.clock.now += 60_000; }
    // one switch, that waits behind its turn; nothing was stopped, and nothing more is said
    expect([what, w.calls, w.told, w.queue.length]).toEqual([what, ["switch"], [], 1]);
    expect([what, w.said.length, w.said.at(-1)]).toEqual([what, 2, `accounts: lead lead (p/m) on home moves from claude to work, after its turn (its stop failed at ${LOOKS} looks: no answer)`]);
    w.end(); w.drain();
    expect(w.told[0]).toStartWith("work: Mission moved you from account claude (out: ");
  }
});

test("a stop that the daemon refuses at every look is said when it is given up, and the move then waits for the turn's end", async () => {
  const w = world(), k = w.controller({ ...w.daemon, cancelAgent: async () => { throw new Error("no answer"); } });
  for (let i = 0; i < 2 * LOOKS; i++) { await k.look(); w.clock.now += 60_000; }
  expect(w.said.filter((l) => l.includes("moves to work after its turn"))).toEqual([`accounts: lead lead (p/m) on home moves to work after its turn: its stop came to nothing at ${LOOKS} looks`]);
  expect([w.calls, w.told]).toEqual([["switch"], []]);
});

test("the count of failed stops is of looks in a row in one turn: a look that did not fail, and another turn, start it again", async () => {
  const w = world(), move = { from: "claude", to: "work", model: null, mode: null, thinking: null };
  let bad = true;
  const port = { ...w.daemon, queued: async () => { if (bad) throw new Error("no answer"); return true; } } as unknown as PaseoPort;
  const k = interrupter(moveFiles(w.dir), () => w.clock.now, async () => {});
  const stop = async (n: number) => { const got: string[] = []; for (let i = 0; i < n; i++) got.push(await k.stop(port, "home", structuredClone(w.a), move).catch(() => "again")); return got; };
  const row = Array<string>(LOOKS - 1).fill("again");
  expect(await stop(LOOKS - 1)).toEqual(row);
  bad = false;
  expect(await stop(1)).toEqual(["a message waits in its queue"]);
  bad = true;
  expect(await stop(LOOKS)).toEqual([...row, `its stop failed at ${LOOKS} looks: no answer`]);
  w.a.activeTurnId = "t9";
  expect(await stop(LOOKS - 1)).toEqual(row);
});

test("a person's move of this agent that began while the agent was read goes first: no turn is stopped, and no move is noted", async () => {
  const w = world(), store = moveFiles(w.dir); let person = false;
  const port = { ...w.daemon, queued: async () => { person = true; return false; } } as unknown as PaseoPort, k = interrupter(store, () => w.clock.now, async () => {}, (host, id) => person && host === "home" && id === w.a.id);
  await expect(k.stop(port, "home", structuredClone(w.a), { from: "claude", to: "work", model: null, mode: null, thinking: null })).rejects.toThrow(PERSONS);
  expect([w.calls, w.told, store.list()]).toEqual([[], [], []]);
});

test("a turn that goes on after it was asked to stop is asked at LOOKS looks at most; the move then waits for its end, is said, and the agent hears that", async () => {
  for (const again of [false, true]) {
    const w = world();
    let asked = 0;
    // the daemon takes the cancel, and the turn runs on: the wait for it is cut short by the test's clock
    const port = { ...w.daemon, cancelAgent: async () => { asked++; } };
    let k = interrupter(moveFiles(w.dir), () => w.clock.now, async () => {});
    const move = { from: "claude", to: "work", model: null, mode: null, thinking: null }, stands: string[] = [];
    const look = async () => { await k.settle(port as unknown as PaseoPort, "home", (_x, s) => stands.push(s.kind + " " + s.why)); w.clock.now += 60_000; };
    await expect(k.stop(port as unknown as PaseoPort, "home", structuredClone(w.a), move)).rejects.toThrow("was asked to stop and still runs");
    for (let i = 0; i < 4 * LOOKS; i++) {
      // a new controller counts from the start: bounded for each
      if (again && i === 2) k = interrupter(moveFiles(w.dir), () => w.clock.now, async () => {});
      await look();
    }
    expect([again, asked]).toEqual([again, 1 + LOOKS + (again ? 2 : 0)]);
    expect([again, w.calls, w.told]).toEqual([again, ["switch"], []]);
    expect(stands.filter((s) => s.startsWith("sent"))).toEqual([`sent its stop came to nothing at ${LOOKS} looks`]);
    expect(stands.at(-1)).toBe("wait ");
    w.end(); w.drain();
    expect(w.told[0]).toStartWith("work: Mission moved you from account claude (out) to work after your turn, which it had asked to stop before.");
    await look();
    expect([stands.at(-1), w.files()]).toEqual(["moved ", []]);
  }
});

test("a daemon without the switch features is never asked to stop a turn: the move waits for its end", async () => {
  for (const movesOnce of [undefined, async () => false]) {
    const w = world();
    await w.controller({ ...w.daemon, movesOnce }).look();
    expect(w.calls).toEqual(["switch"]);
    expect(w.told).toEqual([]);
    expect(w.said.at(-1)).toContain("after its turn (its daemon cannot move an agent at once)");
  }
  const features = async (f: object | undefined) => portOn({ getLastServerInfoMessage: () => (f ? { features: f } : undefined) } as never).movesOnce?.();
  expect(await features({ providerSwitching: true, agentMessageQueue: true })).toBe(true);
  for (const f of [undefined, {}, { providerSwitching: true }, { agentMessageQueue: true }]) expect(await features(f)).toBe(false);
});
