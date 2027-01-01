import { NOTE, reviewWatch, track, type WatchRoad } from "./review-watch.ts";
import { goalLoop, noWork, readWork, type Seen, type Word, type Work } from "./goal-loop.ts";
// The mediator (docs/missions/mission-mediator.md, Design 2-9), beside the rotation keeper in the lead MCP of the home
// daemon. Each look it reads what was added to each ledger since the last look (the whole ledger at its start, so held
// notes and unfinished deliveries come back after a restart) and, per receiver:
//  - sends again each batch Paseo has not taken: the same id (Paseo's messageId, so a retry is answered at once) and the
//    same text, never a new mix;
//  - with mediator on, makes no new mail batch (quiet-mail, the human 12-23): a held note never starts a turn and never
//    breaks into one. It goes with the lead's next turn: mailForTurn below (the prompt hook, bin/mission-hook prompt), or
//    beside a --now note or the human's word (src/mission/lead-cmds.ts cmdSend);
//  - with mediator on, queue a project refresh when lead milestones change (server/manager-updates.ts). The refresh
//    never includes mail content and never targets an ordinary mission.
//  - with mediator on, looks for silence (server/goal-loop.ts): the lead hears it at 15 minutes, the manager at 30.
//  - with mediator off or shadow (the kill switch), writes a batch line with the held notes and its block text, then
//    makes one queued send with the batch id as its messageId, then a delivered line for each note.
// A batch saved with a steer or an interrupt (before quiet-mail) goes again as it was, while nothing holds it.
// Shadow notes went at once and are never sent. A send that fails says why; its batch goes again at the next look.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

import { capsule, createScope, operation } from "@tinkered/core";
import { lsRows } from "mission-core/agents.ts";
import { type Batch, mailBlock, mailOf, type MailState, type Note, planMail } from "mission-core/mail.ts";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";

import { CHANGE, managerUpdates, noChanges, observe, type Changes } from "./manager-updates.ts";
import { appendLines } from "./core/append.ts";
import { flock } from "./core/lock.ts";
import { moveHolds } from "./move-holds.ts";
import type { Known } from "./mission-port.ts";

const state = operation({ label: "mediator.state", depends: { mailOf }, run: ({ mailOf }, { input }: { input: readonly Line[] }) => mailOf.run({ input }) });
const plan = operation({ label: "mediator.plan", depends: { planMail }, run: ({ planMail }, { input }: { input: { state: MailState; mode: string } }) => planMail.run({ input }) });
const block = operation({ label: "mediator.block", depends: { mailBlock }, run: ({ mailBlock }, { input }: { input: { members: readonly Note[]; now: number; to: string } }) => mailBlock.run({ input }) });
const leads = operation({ label: "mediator.leads", depends: { lsRows }, run: ({ lsRows }, { input }: { input: { A: readonly PortAgent[]; want: Record<string, string> } }) => lsRows.run({ input }) });
const mediator = capsule({ label: "mediator", exports: { state, plan, block, leads } });

/** How a delivery meets its lead's turn: queue (after it ends, or at once when idle), steer (inside it: Codex), or
 *  interrupt (it stops, and the delivery starts the next: a Claude turn takes no steer). Paseo's activeTurnBehavior. */
type Turn = "queue" | "steer" | "interrupt";

/** How often the mediator looks: a delivery that did not go is tried again, and the kill switch's flush goes, within it. */
export const MAIL_MS = 10_000;
/** How long a send whose outcome Paseo does not know (a pending receipt) is tried again before its batch is void. */
export const OUTCOME_MS = 60_000;
/** The lines the mediator reads (a line written by hand may have spaces around its colon, or any JSON escape, in a name or a value: such a line is parsed,
 *  and mailOf keeps the mail kinds: codex rounds 2-4). */
const MAIL = /"kind"\s*:\s*"(?:msg|batch|delivered|void)"|\\u/;
/** The sign 127 as jq writes it (src/mission/ledger-cmds.ts append). */
const DEL = "\\" + "u007f";
/** Appends one line (server/core/append.ts: after a newline when the ledger's last line has no end yet). */
const writeLine = (file: string, line: Record<string, unknown>): void => appendLines(file, JSON.stringify(line).replace(/\x7f/g, DEL) + "\n");
const isoOf = (ms: number): string => new Date(ms).toISOString().slice(0, 19) + "Z";
/** A part of a mission key (its project or its slug), as a ledger's folder and file are named. */
const PART = /^[a-z0-9][a-z0-9._-]*$/;

/** The mail lock of a ledger: the prompt hook, the held notes beside a message that goes at once (src/mission/lead-cmds.ts
 *  cmdSend) and the kill switch's flush each take the held notes only while they hold it, so one of them takes a note, once
 *  (codex round 1). The same flock as the other locks of a ledger (road.lock). */
export const mailLock = (ledger: string): string => ledger + ".mail.lock";

/** The mail lines of a ledger's text, as objects. */
const mailLines = (raw: string): Line[] => {
  const lines: Line[] = [];
  for (const l of raw.split("\n")) {
    if (!MAIL.test(l)) continue;
    try { const v: unknown = JSON.parse(l); if (v !== null && typeof v === "object" && !Array.isArray(v)) lines.push(v as Line); } catch { /* not a line of JSON */ }
  }
  return lines;
};

/** Gives a mission's held notes to its lead's turn that starts now (quiet-mail, the human 12-23: a note waits for a turn
 *  that starts for another reason): give gets the Mailbox block and says whether the turn has it; then each note gets
 *  its delivered line (via "turn": no batch, no send). Given first, then written: a hook that dies between gives them
 *  again next turn, never loses them; a give that fails (a closed pipe) writes nothing (codex round 1). All of it under
 *  the mail lock; a lock another holds gives nothing now (they wait). A ledger with no msg line is read no further.
 *  bin/mission-hook prompt asks it with the mediator on; off or shadow, the mediator sends what is held. Gives the
 *  number of notes the turn got. */
export async function mailForTurn(o: { ledgerDir: string; project: string; mission: string; now?: () => number; give: (text: string) => Promise<boolean> }): Promise<number> {
  if (!PART.test(o.project) || !PART.test(o.mission)) return 0;
  const file = join(o.ledgerDir, o.project, o.mission + ".jsonl");
  const read = (): string => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
  const live = await createScope({ capsules: [mediator] }).ready;
  try {
    const held = async (raw: string): Promise<Note[]> => (/"kind"\s*:\s*"msg"|\\u/.test(raw) ? (await live.run(mediator.state, { input: mailLines(raw) })).pending.filter((n) => n.cls === "fold" || n.cls === "fyi") : []);
    // the cheap look first, with no lock: most turns find nothing
    if ((await held(read())).length === 0) return 0;
    let free: () => Promise<void>;
    try { free = await flock(mailLock(file), 2, () => { throw new Error("busy"); }); } catch { return 0; }
    try {
      const members = await held(read()), now = (o.now ?? Date.now)();
      // a person asked to move this lead: its notes wait until that is over, as the mediator's own deliveries do
      if (members.length === 0 || moveHolds(o.ledgerDir, () => now).lead(`${o.project}/${o.mission}`)) return 0;
      const text = await live.run(mediator.block, { input: { members, now, to: `${o.project}/${o.mission}` } });
      if (!(await o.give(text))) return 0;
      // the first line names them all (carried), so a write that fails after it gives none of them again (codex round 2)
      members.forEach((x, i) => writeLine(file, { t: isoOf(now), by: "mission", kind: "delivered", id: x.id, via: "turn", ...(i === 0 && members.length > 1 ? { carried: members.map((y) => y.id) } : {}) }));
      return members.length;
    } finally { await free(); }
  } finally { await live.close(); }
}

/** The port mission send finds a lead on (server/mission-port.ts MissionPort): port, all the daemons; local, those of this
 *  machine; hosts, each host in it by its serverId. */
export interface MailPort { port: PaseoPort; owner: (id: string) => string | undefined; at: (daemon: string) => PaseoPort | undefined; tokened: (serverId: string) => boolean; close: () => Promise<void>; hostOf?: (serverId: string) => string | undefined; isHost?: (name: string) => boolean; leadHosts?: (mission: string) => readonly string[]; linked?: (id: string) => string | undefined; knows?: (serverId: string) => Known }
export interface KeepMail {
  ledgerDir: string;
  /** the config words as they are now (read at each look: off is the kill switch) */
  cfg: () => { mediator?: string };
  /** the daemons to find a lead on, opened at each look: the home's, the other of this machine and each host with a lead,
   *  as mission send reads them (cmds/mission.ts gives server/mission-port.ts); also: the hosts unfinished deliveries name;
   *  remembered: those where the goal loop last saw a builder or a lead, asked when the config still knows them */
  port: (also: string[], remembered: string[]) => Promise<MailPort>;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** Starts the mediator. look: one look now (the tests call it); it gives the number of sends Paseo took. */
export function keepMail(o: KeepMail): { look: () => Promise<number>; close: () => void } {
  const now = o.now ?? Date.now;
  const persons = moveHolds(o.ledgerDir, now);
  // the missions whose lead got words of the review watch, and on which legs: the goal loop counts those as told. The agents, when that watch read them in this look
  const woken = new Map<string, Word[]>();
  let listed: PortAgent[] | undefined;
  const watch = reviewWatch(o.ledgerDir, now, o.say, (key, words) => { woken.set(key, [...(woken.get(key) ?? []), ...words]); }, (rows) => { listed = rows; }, (key, mark) => silences.going(key, mark), (key, worker, rows, port) => silences.hidden(key, worker, rows, port));
  const silences = goalLoop({ dir: o.ledgerDir, now, say: o.say, ends: watch.ends, brought: (key, mark, file) => { watch.brought(key, mark, read.get(file)?.road.get(mark.leg)); }, has: (key, mark, file) => watch.has(key, mark, read.get(file)?.road.get(mark.leg)), moving: (key) => persons.lead(key) });
  const updates = managerUpdates(o.ledgerDir, now, o.say);
  // per ledger: how far it was read, the piece of a line not yet ended, and its mail lines
  const read = new Map<string, { off: number; rest: string; lines: Line[]; changes: Changes; road: WatchRoad; work: Work; ino: number }>();
  const grow = (f: string): Line[] => {
    const stat = statSync(f, { throwIfNoEntry: false }), size = stat?.size ?? 0, ino = stat?.ino ?? 0;
    let r = read.get(f);
    // a ledger that got shorter was written again: read it from the start
    if (!r || size < r.off || r.ino !== ino) { r = { off: 0, rest: "", lines: [], ino, road: new Map(), work: noWork(), changes: noChanges() }; read.set(f, r); }
    if (size > r.off) {
      const fd = openSync(f, "r");
      try {
        const n = Math.max(0, Math.min(size, fstatSync(fd).size) - r.off), buf = Buffer.alloc(n);
        const got = readSync(fd, buf, 0, n, r.off);
        r.off += got;
        const parts = (r.rest + buf.subarray(0, got).toString("utf8")).split("\n");
        r.rest = parts.pop() ?? "";
        for (const l of parts) {
          readWork(r.work, l);
          const mail = MAIL.test(l);
          if (!mail && !CHANGE.test(l) && !NOTE.test(l)) continue;
          try {
            const v: unknown = JSON.parse(l);
            if (!v || typeof v !== "object" || Array.isArray(v)) continue;
            if (mail) r.lines.push(v as Line);
            track(r.road, v as Line);
            observe(r.changes, f.endsWith("/reporter.jsonl"), v as Line);
          } catch { /* not a line of JSON */ }
        }
      } finally { closeSync(fd); }
    }
    // a last line with no end yet that is whole JSON counts for this look, and is kept only once its end comes (it is
    // read again then: codex round 3)
    const tail = r.rest;
    if (tail !== "" && MAIL.test(tail)) try { const v: unknown = JSON.parse(tail); if (v !== null && typeof v === "object" && !Array.isArray(v)) return [...r.lines, v as Line]; } catch { /* a line cut off: it waits */ }
    return r.lines;
  };
  const ledgers = (): { key: string; file: string }[] => {
    const out: { key: string; file: string }[] = [];
    let ps: string[] = [];
    try { ps = readdirSync(o.ledgerDir); } catch { return out; }
    for (const p of ps.filter((x) => !x.startsWith(".") && !x.startsWith("_")).sort()) {
      let fs: string[] = [];
      try { if (!statSync(join(o.ledgerDir, p)).isDirectory()) continue; fs = readdirSync(join(o.ledgerDir, p)); } catch { continue; }
      for (const f of fs.filter((x) => x.endsWith(".jsonl")).sort()) out.push({ key: `${p}/${f.slice(0, -6)}`, file: join(o.ledgerDir, p, f) });
    }
    return out;
  };
  const write = writeLine, iso = isoOf;
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  // per receiver: the failure its look last said. A look fails each 10 s while it lasts (a busy lead with a fold note
  // reads its state each look): it is said once, again only when its text changes or after a look that did not fail
  const told = new Map<string, string>();
  // the same for the goal loop
  let loopSaid = "";
  // per batch id: when Paseo first said the outcome of its send is not known (agent_request_outcome_unknown)
  const unknownSince = new Map<string, number>();

  const lookOnce = async (): Promise<number> => {
    let words: ReturnType<KeepMail["cfg"]>;
    try { words = o.cfg(); } catch (e) { o.say?.(`mail: the config: ${why(e)}`); return 0; }
    const mode = words.mediator ?? "off";
    const live = await createScope({ capsules: [mediator] }).ready;
    // the port and the list of agents, once a look: a failure of either is said for each receiver it holds, not tried again
    let opening: Promise<MailPort> | null = null, all: Promise<PortAgent[]> | null = null, sent = 0;
    let also: string[] = [];
    const remembered = new Set<string>();
    const open = (): Promise<MailPort> => (opening ??= o.port(also, [...remembered]));
    // the one lead of a mission over all the daemons, as mission send finds it (src/mission/lead-cmds.ts lead.one): none, or
    // more than one, is no lead; why, when there is none. daemon: where the read of all listed it (its host's serverId, or
    // "local"); not known is no lead either: a guess would send its retries to the wrong daemon
    const leadOf = async (key: string): Promise<{ agent: string; daemon: string } | string> => {
      const P = await open();
      all ??= P.port.agents("ls");
      const [p = "", s = ""] = key.split("/");
      const l = await live.run(mediator.leads, { input: { A: await all, want: { project: p, mission: s, role: "lead" } } });
      if (l.length > 1) return `more than one lead for ${key}`;
      if (!l[0]) return `no lead for ${key}`;
      const daemon = P.owner(l[0].id);
      return daemon === undefined ? `the daemon of the lead of ${key} is not known` : { agent: l[0].id, daemon };
    };
    // where a batch goes: the agent and the daemon its line names, never another lead (Paseo knows a message id by its
    // agent: a new lead would take it again); a batch with none named goes to the lead of now
    const destOf = async (key: string, b: Batch): Promise<{ port: PaseoPort; id: string } | string> => {
      const P = await open();
      const d = b.agent && b.daemon ? { agent: b.agent, daemon: b.daemon } : await leadOf(key);
      if (typeof d === "string") return d;
      const port = P.at(d.daemon);
      return port ? { port, id: d.agent } : `${d.daemon === "home" || d.daemon === "beside" ? `the daemon ${d.daemon}` : `host ${d.daemon}`} is not reached`;
    };
    // Delivery is exactly once per lead while Paseo answers: a retry goes to the same agent with the same id and request,
    // and Paseo answers a duplicate as taken. It is at least once otherwise: a void gives its notes to a new delivery, so
    // the new lead (a change of lead), or the same one (a receipt Paseo keeps pending past OUTCOME_MS), may get a note it
    // got before (a crash after Paseo took it, before the first delivered line).
    const voidIt = (file: string, key: string, b: Batch, why: string, then = "its notes go to the next lead"): void => {
      write(file, { t: iso(now()), by: "mission", kind: "void", id: b.id, agent: b.agent, daemon: b.daemon });
      // the timer goes only once the void is written: a write that fails keeps it, for the next look (codex round 8)
      unknownSince.delete(b.id);
      o.say?.(`mail: delivery ${b.id.slice(0, 8)} to ${key}: ${why}; ${then}`);
    };
    // a host with no lead's token (its last lead retired, so no route to it opens) while the mission's lead is another
    // agent, or none: a fact, not a failure. The lead's own daemon, when it answers, says it in deliver
    const gone = async (key: string, b: Batch): Promise<boolean> => {
      if (!b.agent || !b.daemon || b.daemon === "home" || b.daemon === "beside") return false;
      const P = await open();
      if (P.at(b.daemon) || P.tokened(b.daemon)) return false;
      const l = await leadOf(key);
      return l === `no lead for ${key}` || (typeof l !== "string" && l.agent !== b.agent);
    };
    // the lead's row on its own daemon now (the list of all is read once a look, so it may be old: codex round 4)
    const rowNow = async (lead: { agent: string; daemon: string }): Promise<PortAgent | undefined> => {
      const port = (await open()).at(lead.daemon);
      return port ? (await port.agents("all").catch(() => [])).find((a) => a.id === lead.agent) : undefined;
    };
    // why a saved steer or interrupt (turn) waits; null: it may go. Its queue holds nothing (a newer batch never overtakes
    // an older one, nor passes a hold the human set with a stop; not known is not empty: codex round 6), its lead is
    // listed now, no permission prompt is open (a steer or an interrupt would answer it: codex round 6), and the lead is
    // idle: it breaks into no turn (quiet-mail, the human 12-23)
    const holdsTurn = async (lead: { agent: string; daemon: string }, turn: Turn): Promise<string | null> => {
      const port = (await open()).at(lead.daemon);
      if (port === undefined) return "its daemon is not reached";
      // the slow read first; the lead's row after it: a change while it was asked is seen (codex round 7)
      if (await (port.queued?.(lead.agent) ?? Promise.resolve(true)).catch(() => true)) return "its queue holds mail, or is not known";
      const row = await rowNow(lead);
      if (row === undefined) return "its lead is not listed now";
      if ((row.asks ?? []).length > 0) return "a permission prompt is open";
      return row.status === "idle" ? null : `its lead is ${row.status}: a saved ${turn} breaks into no turn`;
    };
    // one send of a batch; the delivered lines of its notes when Paseo took it; false when it did not go
    const deliver = async (file: string, key: string, b: Batch, done: Set<string>): Promise<boolean> => {
      const to = await destOf(key, b);
      if (typeof to === "string") { o.say?.(`mail: ${to}: delivery ${b.id.slice(0, 8)} to ${key} waits`); return false; }
      // Paseo 0.21 revives an archived agent that a queued message reaches (its send request carries no unarchive: false),
      // so a block goes only to an agent its own daemon lists now (Paseo lists no archived agent). Not listed: void. A
      // read that fails is no answer: it waits
      let row: PortAgent | undefined;
      try { row = (await to.port.agents("all")).find((a) => a.id === to.id); }
      catch (e) { o.say?.(`mail: delivery ${b.id.slice(0, 8)} to ${key} waits: its daemon does not answer (${why(e)})`); return false; }
      if (row === undefined) { voidIt(file, key, b, `its lead ${to.id.slice(0, 8)} is no longer on ${b.daemon ?? "its daemon"}`); return false; }
      // the turn its line says, every time: Paseo knows a message id with its request, and refuses a changed one (codex
      // round 4). A steer or an interrupt to a running lead waits while holdsTurn finds a reason (a crash between the
      // line and the send, a retry, or a change since the choice: codex round 5); to an idle lead it goes as it is
      const turn: Turn = b.turn === "steer" || b.turn === "interrupt" ? b.turn : "queue";
      const wait = turn !== "queue" ? await holdsTurn({ agent: to.id, daemon: b.daemon ?? "" }, turn) : null;
      if (wait !== null) { o.say?.(`mail: delivery ${b.id.slice(0, 8)} to ${key} waits: ${wait}; it goes as it was later`); return false; }
      const took = (paseo?: string): true => {
        for (const x of b.members) if (!done.has(x)) write(file, { t: iso(now()), by: "mission", kind: "delivered", id: x, batch: b.id, ...(paseo ? { paseo } : {}) });
        unknownSince.delete(b.id);
        sent++;
        return true;
      };
      try { return took((await to.port.send(to.id, b.text, { steer: turn === "steer", from: "", messageId: b.id, ...(turn === "interrupt" ? { interrupt: true } : {}) })).messageId); }
      catch (e) {
        // Paseo keeps a receipt pending while it starts a direct prompt: one still pending a minute later was cut off (its
        // daemon stopped), and each retry of the id is refused with it. Void: its notes go again in a new delivery, so the
        // lead may get them twice (at least once, as across a change of lead); never a mailbox held for good (codex round 6)
        if (why(e).includes("agent_request_outcome_unknown")) {
          const first = unknownSince.get(b.id) ?? now();
          unknownSince.set(b.id, first);
          if (now() - first >= OUTCOME_MS) { voidIt(file, key, b, "Paseo does not know whether it took it (its receipt stays pending)", "its notes go again in a new delivery; the lead may get them twice"); return false; }
        }
        // only a send that returns takes a block: Paseo 0.21 answers a retry of an id it took with success, so an error
        // is never taken as proof (astra's review); it goes again, same id, at the next look
        o.say?.(`mail: delivery ${b.id.slice(0, 8)} to ${key} did not go: ${why(e)}; it goes again at the next look`); return false;
      }
    };
    const files = ledgers();
    // the hosts unfinished deliveries name are read too, though no lead there has a token now
    for (const { file } of files) {
      try { for (const b of (await live.run(mediator.state, { input: grow(file) })).open) if (b.daemon && b.daemon !== "home" && b.daemon !== "beside" && !also.includes(b.daemon)) also = [...also, b.daemon]; }
      catch { /* the look of that receiver says it */ }
    }
    if (mode === "on") for (const { key, file } of files) {
      try { grow(file); for (const h of silences.hosts(key, read.get(file)!.work)) remembered.add(h); } catch { /* the goal loop says it */ }
    }
    // a receiver whose ledger is gone: its failure is forgotten, so it is said again if the ledger comes back
    for (const k of told.keys()) if (!files.some((f) => f.key === k)) told.delete(k);
    try {
      for (const { key, file } of files) {
        // one ledger that cannot be read or written, or a read of Paseo that fails, holds only its own receiver
        let failed: string | null = null, unlock: (() => Promise<void>) | null = null;
        try {
          let lines = grow(file);
          if (lines.length === 0) continue;
          let st = await live.run(mediator.state, { input: lines }), changed = false;
          const doneOf = (ls: readonly Line[]) => new Set(ls.filter((l) => l.kind === "delivered").map((l) => String(l.id)));
          // Paseo took a block once one of its notes has a delivered line with its id (a crash while they were written):
          // the rest get theirs now, and it is never sent again
          for (const b of st.finish) { const done = doneOf(lines); for (const x of b.members) if (!done.has(x)) write(file, { t: iso(now()), by: "mission", kind: "delivered", id: x, batch: b.id }); changed = true; }
          // a block Paseo did not take whose lead is gone: void; its notes go into the next block, for the next lead
          // a send whose outcome Paseo did not know: once OUTCOME_MS has passed, void, from the ledger alone (no port is
          // opened: its daemon may be gone since) and though a guard holds it now; the notes go at the next look (codex
          // rounds 7-9)
          const overdue = st.open.filter((b) => { const f = unknownSince.get(b.id); return f !== undefined && now() - f >= OUTCOME_MS; });
          for (const b of overdue) voidIt(file, key, b, "Paseo does not know whether it took it (its receipt stays pending)", "its notes go again in a new delivery; the lead may get them twice");
          if (overdue.length > 0) continue;
          for (const b of st.open) if (await gone(key, b)) { voidIt(file, key, b, `its lead ${String(b.agent).slice(0, 8)} on host ${b.daemon} is gone: no token there, and ${key} has another lead or none`); changed = true; }
          if (changed) { lines = grow(file); st = await live.run(mediator.state, { input: lines }); }
          const { resend, members } = await live.run(mediator.plan, { input: { state: st, mode } });
          const done = doneOf(lines);
          if (resend.length === 0 && members.length === 0) continue;
          // a start or a migrate of this receiver holds its mission lock: a delivery then could start a turn of a lead
          // that is moving. It waits for the next look (src/mission/lead-cmds.ts cmdSend waits the same way)
          const [lp = "", ls = ""] = key.split("/");
          try { unlock = await flock(join(o.ledgerDir, lp, `.${ls}.lock`), 0, () => { throw new Error("busy"); }, true); }
          catch { failed = `${key} is being started or moved now: its delivery waits for the next look`; if (told.get(key) !== failed) { told.set(key, failed); o.say?.(`mail: ${failed}`); } continue; }
          // after a person's move of this lead (docs/research/move-account.md), not before or within it; under the lock that its request is saved under
          if (persons.lead(key)) { failed = `a person asked to move the lead of ${key} to another account: its delivery waits until that is over`; if (told.get(key) !== failed) { told.set(key, failed); o.say?.(`mail: ${failed}`); } continue; }
          // first in, first out: a delivery that did not go holds the ones after it, and no new one is made
          let held = false;
          for (const b of resend) if (!(await deliver(file, key, b, done))) { held = true; break; }
          if (held || members.length === 0) continue;
          // no lead: no batch, the notes stay held (a batch is written only for a send that can go)
          const lead = await leadOf(key);
          if (typeof lead === "string") { o.say?.(`mail: ${lead}: ${members.length} held ${members.length === 1 ? "note waits" : "notes wait"}`); continue; }
          // the kill switch's flush (mode off or shadow) never breaks into a turn: it queues. It takes the notes under the
          // mail lock, read again there: a prompt hook or a send that took them as the switch went off keeps them (codex
          // round 1); its batch line is their claim, so the lock ends with it
          const free = await flock(mailLock(file), 2, () => { throw new Error("its held notes are being taken by a turn now; what is still held goes at the next look"); });
          let b: Batch;
          try {
            // the switch as it is now: one that went on since the look began sends nothing new (codex round 2)
            let nowMode = "on";
            try { nowMode = o.cfg().mediator ?? "off"; } catch { /* not read: as on, nothing goes */ }
            if (nowMode === "on") continue;
            lines = grow(file);
            const again = (await live.run(mediator.plan, { input: { state: await live.run(mediator.state, { input: lines }), mode: nowMode } })).members;
            if (again.length === 0) continue;
            const text = await live.run(mediator.block, { input: { members: again, now: now(), to: key } }), t = iso(now());
            b = { id: crypto.randomUUID(), to: key, members: again.map((x) => x.id), text, agent: lead.agent, daemon: lead.daemon, turn: "queue" };
            // the batch before the send, with its turn: a crash after it sends this batch again, to the same lead, the same
            // request, never a new mix
            write(file, { t, by: "mission", kind: "batch", id: b.id, to: key, members: b.members, text: b.text, agent: b.agent, daemon: b.daemon });
          } finally { await free(); }
          await deliver(file, key, b, doneOf(lines));
        } catch (e) {
          failed = why(e);
          if (told.get(key) !== failed) { told.set(key, failed); o.say?.(`mail: ${key}: ${failed}; the other receivers go on`); }
        } finally { if (failed === null) told.delete(key); if (unlock) await unlock(); }
      }
      const changes = new Map<string, Changes>();
      listed = undefined;
      for (const {key, file} of files) {
        const r = read.get(file);
        if (r) changes.set(key, r.changes);
        // one mission's fault is not the next one's
        if (mode === "on" && r && !r.rest) try { sent += await watch.look(key, file, r.off, r.ino, r.road, open); } catch (e) { o.say?.(`review watch: ${key}: ${why(e)}; the other missions go on`); }
      }
      let stood: ReadonlySet<string> = new Set();
      if (mode === "on") try {
        const seen = new Map<string, Seen>();
        for (const { key, file } of files) { const r = read.get(file); if (r && !r.rest) seen.set(key, { file, off: r.off, ino: r.ino, work: r.work }); }
        const got = await silences(seen, woken, open, listed);
        sent += got.sent; stood = got.stood; loopSaid = "";
      } catch (e) { if (loopSaid !== why(e)) o.say?.(`goal loop: ${why(e)}`); loopSaid = why(e); }
      sent += await updates(mode === "on", changes, open, stood);
    } finally {
      await live.close();
      if (opening) await (opening as Promise<MailPort>).then((P) => P.close()).catch(() => {});
    }
    return sent;
  };
  let busy: Promise<number> | null = null, timer: ReturnType<typeof setInterval> | undefined;
  // one look at a time; a failed look says why and the next goes on
  const look = (): Promise<number> => (busy ??= lookOnce()
    .catch((e) => { o.say?.(`mail: ${why(e)}`); return 0; })
    .finally(() => { busy = null; }));
  if ((o.everyMs ?? MAIL_MS) > 0) {
    const t: any = setInterval(() => { void look(); }, o.everyMs ?? MAIL_MS);
    t.unref?.();
    timer = t;
  }
  return { look, close: () => clearInterval(timer) };
}
