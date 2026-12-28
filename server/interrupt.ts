// A move that does not wait for the running turn (rotationStrategy.running "interrupt", shared/rotation-strategy.ts): the turn
// is stopped, what it left is read, and the agent goes on on the other account with one message that says so. Each step is
// on disk before it is done, so a controller that restarts, or a call whose answer was lost, goes on from there: one stop,
// one move, one message (the daemon takes a message id once). Nothing the agent did is done again by this program: it
// reads Git and tells the agent what it found. An agent whose state cannot be read is not stopped: it moves after its turn.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Move } from "mission-core/accounts.ts";
import type { PaseoPort, PortAgent } from "mission-core/types.ts";
import { ASKED_MS, PERSON_MOVES, START_MS } from "./account-memory.ts";
import { YOURS } from "./doer-heal.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";

/** What Git says of an agent's checkout. changed: its changed paths, the first ones; count: how many. locked: a Git
 *  command holds the index. */
export interface GitState { head: string; branch: string; changed: string[]; count: number; locked: boolean }
/** One move under way: facts only, no text that an agent is told and no secret. git null: the folder is no Git checkout. */
export interface MoveIntent {
  version: 1; host: string; id: string; role: "lead" | "doer"; key: string; cwd: string; at: string; event: string; turn: string;
  from: string; to: string; model: string | null; mode: string | null; thinking: string | null;
  step: "stop" | "switch" | "stay"; tries: number; before: GitState | null; after: GitState | null;
  /** its turn was asked to stop and went on: the move waits for its end */
  late?: true;
  /** its switch failed inside the daemon: it is taken out of the queue, if it still stands there, and not asked again */
  broke?: true;
}
/** How a move under way stands. wait: at a later look; left: it is over with no move (the agent went, or moved otherwise);
 *  stayed: the daemon did not take the move, and the agent was told to go on where it is. */
export interface Stand { kind: "moved" | "sent" | "wait" | "left" | "stayed"; why: string; /** the switch failed inside the daemon */ failed?: true }

const STOP_MS = 10_000, LOCK_MS = 3000, TRIES = 5, SHOWN = 12;
/** How many looks a stop may fail at before the move goes after the turn, as with no strategy. */
export const LOOKS = 5;
const running = (a: Pick<PortAgent, "status">): boolean => a.status === "running" || a.status === "initializing";
const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const account = (provider: string | undefined): string => (provider ?? "").split("/")[0] ?? "";

const git = (cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> => new Promise((done) => {
  // a hook's GIT_DIR would win over -C; no optional locks: a read never stands in the agent's way
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" };
  execFile("git", ["-C", cwd, ...args], { env, timeout: 10_000, maxBuffer: 32 << 20, encoding: "utf8" }, (e, out, err) => { done({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, out, err }); });
});
/** The Git state of a folder; null: it is no checkout. A state that does not read fails. */
export async function gitState(cwd: string): Promise<GitState | null> {
  const top = await git(cwd, ["rev-parse", "--git-path", "index.lock"]);
  if (top.code !== 0) { if (existsSync(cwd) && /not a git repository/.test(top.err)) return null; throw new Error("its Git state does not read"); }
  const [head, branch, status] = await Promise.all([git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]), git(cwd, ["symbolic-ref", "-q", "--short", "HEAD"]), git(cwd, ["status", "--porcelain=v1", "-z", "--no-renames"])]);
  if (status.code !== 0) throw new Error("its Git state does not read");
  const changed = status.out.split("\0").filter((l) => l !== "").map((l) => l.slice(3)), lock = top.out.trim();
  return { head: head.out.trim(), branch: branch.out.trim(), changed: changed.slice(0, SHOWN), count: changed.length, locked: existsSync(isAbsolute(lock) ? lock : join(cwd, lock)) };
}
/** The state once no Git command holds the index, or as it is after LOCK_MS. */
async function settledGit(cwd: string, wait: (ms: number) => Promise<void>): Promise<GitState | null> {
  let s = await gitState(cwd);
  for (let i = 0; s?.locked && i < LOCK_MS / 500; i++) { await wait(500); s = await gitState(cwd); }
  return s;
}

export interface MoveStore { list(): MoveIntent[]; put(x: MoveIntent): void; drop(x: MoveIntent): void }
const shape = (v: unknown): v is MoveIntent => v !== null && typeof v === "object" && Reflect.get(v, "version") === 1
  && ["host", "id", "key", "cwd", "at", "event", "turn", "from", "to"].every((k) => typeof Reflect.get(v, k) === "string") && ["stop", "switch", "stay"].includes(String(Reflect.get(v, "step")));
/** The moves under way, a file each in the ledger folder. bad: hears a file that does not read, once; it stays there. */
export function moveFiles(dir: string, bad?: (file: string) => void): MoveStore {
  const at = (x: MoveIntent): string => join(dir, ".move-" + createHash("sha256").update(x.host + "\n" + x.id).digest("hex").slice(0, 32) + ".json");
  // the files that do not read, said once each while they are so
  const odd = new Set<string>();
  const flush = (): void => { const d = openSync(dir, "r"); try { fsyncSync(d); } finally { closeSync(d); } };
  return {
    list: () => {
      const files = (existsSync(dir) ? readdirSync(dir) : []).filter((f) => /^\.move-[0-9a-f]{32}\.json$/.test(f));
      for (const f of odd) if (!files.includes(f)) odd.delete(f);
      return files.flatMap((f) => {
        try { const v: unknown = JSON.parse(readFileSync(join(dir, f), "utf8")); if (shape(v)) { odd.delete(f); return [v]; } } catch { /* said below */ }
        if (!odd.has(f)) { odd.add(f); bad?.(join(dir, f)); }
        return [];
      });
    },
    put: (x) => {
      const file = at(x), fd = openSync(file + ".tmp", "w", 0o600);
      try { writeFileSync(fd, JSON.stringify(x)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(file + ".tmp", file);
      flush();
    },
    drop: (x) => { rmSync(at(x), { force: true }); flush(); },
  };
}

const list = (s: GitState): string => (s.count === 0 ? "no changed files" : `${s.count} changed file${s.count === 1 ? "" : "s"} (${s.changed.map((p) => JSON.stringify(p)).join(", ")}${s.count > s.changed.length ? ", ..." : ""})`);
const where = (s: GitState): string => `${s.head.slice(0, 12) || "no commit"} on ${s.branch || "no branch"}, ${list(s)}`;
/** What the agent is told: made from the facts, the same at each try. */
export function moveText(x: MoveIntent): string {
  const said: string[] = [x.step === "stay"
    ? `Mission stopped your turn to move you from account ${x.from} to ${x.to}, and the move did not go: you are still on ${x.from}.`
    : x.late ? `Mission moved you from account ${x.from} (out) to ${x.to} after your turn, which it had asked to stop before. Your context is a handoff of your last turns.`
    : `Mission stopped your turn and moved you from account ${x.from} (out) to ${x.to}. Your context is a handoff of your last turns.`];
  if (x.before && x.late) said.push(`Your checkout when it asked: ${where(x.before)}. Read its state now.`);
  else if (x.before) {
    said.push(`Your checkout just before the stop: ${where(x.before)}.`);
    if (!x.after) said.push("Its state after the stop could not be read: read it first.");
    else if (x.after.head !== x.before.head) said.push(`After it: ${where(x.after)}. HEAD moved at the stop: a commit or a checkout may have finished, so look at git log before you commit again.`);
    else said.push(`After it: ${where(x.after)}. HEAD did not move: a commit that ran then was not made.`);
    if (x.after?.locked) said.push("A Git lock (index.lock) is still there: find out whether a Git command runs before you remove it.");
  }
  said.push("The command that ran at the stop may have finished, in part or whole. Check what it did (files, commits, pushes, messages, services) before you run it again, and never repeat one that changes something on a guess: if you cannot tell, say so and leave it.");
  said.push(x.role === "doer"
    ? `Then recheck your road, ledger, current instructions and worktree for ${x.key}. ${YOURS}`
    : "Then read your road and the ledger, and go on with your work.");
  return said.join(" ");
}

const notSent = (e: unknown): RecoveryRefused => new RecoveryRefused(`nothing was sent: ${e instanceof Error ? e.message : String(e)}`);

export interface Interrupter {
  /** Stops the agent's turn and moves it. Gives why it was not stopped (it then moves after its turn, as before), or "". An
   *  error: how far it came is on disk, and settle goes on from there. */
  stop(port: PaseoPort, host: string, a: PortAgent, move: Pick<Move, "from" | "to" | "model" | "mode" | "thinking">, event?: string): Promise<string>;
  /** Takes each move of a host that is under way one step on; every look, before the agents are planned. */
  /** may: why a doer may not go on now, "" when it may: its place may have been taken from it since its turn was stopped. */
  settle(port: PaseoPort, host: string, hear: (x: MoveIntent, s: Stand) => void, may?: (x: MoveIntent) => Promise<string>): Promise<void>;
  /** The agents of a host whose move is under way. */
  under(host: string): string[];
  any(): boolean;
}

/** persons: whether a switch that a person asked for is under way on a Paseo (server/move-holds.ts). */
export function interrupter(store: MoveStore, now: () => number = Date.now, wait: (ms: number) => Promise<void> = pause, persons?: (host: string) => boolean): Interrupter {
  // the agents whose stop came to nothing, and when: their next move waits for the turn's end, or each look would stop them
  const stayed = new Map<string, number>();
  // at how many looks in a row a stop, or a step of a move under way, came to nothing: by agent, or by the move's event
  const fails = new Map<string, number>();
  // the turn each agent's count is of: another turn starts at none
  const ofTurn = new Map<string, string>();
  const tired = (k: string): boolean => (fails.get(k) ?? 0) >= LOOKS;
  const again = (k: string): number => { const n = (fails.get(k) ?? 0) + 1; fails.set(k, n); return n; };
  // a disk that takes no write at LOOKS looks does not hold the move: the daemon takes its message id once
  const put = (x: MoveIntent): void => { try { store.put(x); } catch (e) { if (!tired(x.event)) throw e; } };
  const find = async (port: PaseoPort, id: string): Promise<PortAgent | undefined> => (await port.agents("all")).find((a) => a.id === id);
  // sending: hears that a call that changes the agent is about to go; until then nothing has reached the daemon
  const advance = async (port: PaseoPort, x: MoveIntent, first: boolean, sending?: () => void, may?: (x: MoveIntent) => Promise<string>): Promise<Stand> => {
    let a = await find(port, x.id);
    const over = (kind: Stand["kind"], why: string): Stand => { store.drop(x); fails.delete(x.event); return { kind, why }; };
    if (!a || a.status === "closed" || a.status === "archived") return over("left", "it is gone");
    if (account(a.provider) === x.to) return over("moved", "");
    if (account(a.provider) !== x.from) return over("left", `it is on ${account(a.provider) || "no provider"} now`);
    if (x.step === "stop") {
      // before the first stop: a turn that just ended by itself is not started again for a move
      if (first && a.activeTurnId !== x.turn) return over("left", "its turn ended");
      if (running(a) && a.activeTurnId === x.turn && tired(x.event)) x.late = true;
      else if (running(a) && a.activeTurnId === x.turn) {
        sending?.();
        await port.cancelAgent?.(x.id);
        for (let i = 0; i <= STOP_MS / 250; i++) {
          a = await find(port, x.id);
          if (!a || !running(a) || a.activeTurnId !== x.turn) break;
          await wait(250);
        }
        if (!a) return over("left", "it is gone");
        if (running(a) && a.activeTurnId === x.turn) return { kind: "wait", why: "its turn was asked to stop and still runs" };
      }
      // stopped. Another turn may run (a message came): the switch waits behind it then
      x.after = x.before && !x.late ? await settledGit(x.cwd, wait).catch(() => null) : null;
      x.step = "switch";
      put(x);
    }
    // It failed inside the daemon and stands first in the queue: out with it, or the word to go on would set it off again
    if (!running(a) && x.tries > 0 && port.withdrawQueued && (await port.failedSwitch?.(x.id))?.id === x.event) {
      // on disk first: a controller that stops after it is out would ask the same move again at once
      if (!x.broke) { x.broke = true; x.step = "stay"; put(x); }
      if (!await port.withdrawQueued(x.id, x.event)) return { kind: "wait", why: "its switch failed, and Paseo says that it is not there when it is taken out: nothing is sent to it in this look" };
    }
    if (await port.switching?.(x.id)) return { kind: "wait", why: running(a) || now() - Date.parse(x.at) < START_MS ? "" : "a switch waits in its queue and no turn runs" };
    const no = x.role === "doer" ? await may?.(x) ?? "" : "";
    if (no) return { kind: "wait", why: "nothing is sent to it: " + no };
    if (x.step === "switch" && x.tries < TRIES) {
      x.tries++;
      put(x);
      sending?.();
      try {
        await port.switchProvider?.(x.id, { provider: x.to, model: x.model, mode: x.mode, thinking: x.thinking }, moveText(x), x.event);
        return { kind: "sent", why: x.late ? `its stop came to nothing at ${LOOKS} looks` : "" };
      } catch (e) { if (!(e instanceof RecoveryRefused)) throw e; }
    }
    // the daemon does not take it: an agent this program stopped is never left stopped
    x.step = "stay";
    put(x);
    if (!running(a)) await port.send(x.id, moveText(x), { steer: false, from: "", messageId: x.event + "-stay" });
    stayed.set(x.host + "\n" + x.id, now());
    return x.broke ? { ...over("stayed", `Paseo could not open it on ${x.to}`), failed: true } : over("stayed", `the daemon did not take the move to ${x.to}`);
  };
  return {
    stop: async (port, host, a, move, event) => {
      if (host !== "home") return "its checkout is on another machine and does not read from here";
      if (!port.cancelAgent || !port.queued || !port.switchProvider || await port.movesOnce?.() !== true) return "its daemon cannot move an agent at once";
      if (now() - (stayed.get(host + "\n" + a.id) ?? -Infinity) < ASKED_MS) return "its daemon did not take the last move at once";
      if (a.status !== "running" || !a.activeTurnId) return "no turn of it is named";
      if (a.asks?.length) return "a question of it is open";
      const mark = host + "\n" + a.id;
      if (ofTurn.get(mark) !== a.activeTurnId) { ofTurn.set(mark, a.activeTurnId); fails.delete(mark); }
      // a look at which nothing failed ends the row too
      const no = (why: string): string => { fails.delete(mark); return why; };
      // nothing was sent. The same at LOOKS looks: the move goes after the turn, as with no strategy
      const failed = (e: unknown): string => {
        if (again(mark) < LOOKS || store.list().some((i) => i.host === host && i.id === a.id)) throw notSent(e);
        return `its stop failed at ${LOOKS} looks: ${e instanceof Error ? e.message : String(e)}`;
      };
      try { if (await port.queued(a.id)) return no("a message waits in its queue"); } catch (e) { return failed(e); }
      let before: GitState | null;
      try { before = await settledGit(a.cwd, wait); } catch (e) { return no(e instanceof Error ? e.message : String(e)); }
      if (before?.locked) return no("a Git command runs in its checkout");
      const at = new Date(now()).toISOString(), key = `${a.labels.project ?? ""}/${a.labels.mission ?? ""}`;
      const x: MoveIntent = { version: 1, host, id: a.id, role: a.labels.role === "doer" ? "doer" : "lead", key, cwd: a.cwd, at,
        event: event ?? createHash("sha256").update(JSON.stringify([host, a.id, a.activeTurnId, move.from, move.to, at])).digest("hex"),
        turn: a.activeTurnId, from: account(move.from), to: account(move.to), model: move.model, mode: move.mode, thinking: move.thinking, step: "stop", tries: 0, before, after: null };
      let asked = false, s: Stand;
      // directly before the note that a person's move looks for: from here on that one waits
      if (persons?.(host)) throw new RecoveryRefused(PERSON_MOVES);
      try {
        store.put(x);
        s = await advance(port, x, true, () => { asked = true; fails.delete(mark); });
      } catch (e) {
        if (asked) throw e;
        // nothing was sent: no move is under way, and the agent is planned again
        try { store.drop(x); } catch { /* still on disk: settle takes it on from there, once */ }
        return failed(e);
      }
      if (s.kind === "sent" || s.kind === "moved") return "";
      throw s.kind === "stayed" || s.kind === "left" ? new RecoveryRefused(s.why) : new Error(s.why || "its move is under way");
    },
    settle: async (port, host, hear, may) => {
      for (const x of store.list().filter((i) => i.host === host)) {
        let s: Stand;
        try { s = await advance(port, x, false, undefined, may); } catch (e) { s = { kind: "wait", why: e instanceof Error ? e.message : String(e) }; }
        if (s.kind === "wait" && s.why) again(x.event);
        hear(x, s);
      }
    },
    under: (host) => store.list().filter((x) => x.host === host).map((x) => x.id),
    any: () => store.list().length > 0,
  };
}
