// The mediator (docs/missions/mission-mediator.md, Design 2-9), beside the rotation keeper in the lead MCP of the home
// daemon. Each look it reads what was added to each ledger since the last look (the whole ledger at its start, so held
// notes and unfinished deliveries come back after a restart) and, per receiver:
//  - sends again each batch Paseo has not taken: the same id (Paseo's messageId, so a retry is answered at once) and the
//    same text, never a new mix;
//  - with mediator on, when the first window closes (mediatorWindow minutes after its first fold note), writes a batch
//    line with its notes, block text and turn, then makes one send with the batch id as its messageId (queued; at a timed
//    close to a lead at work, an interrupt for Claude or a steer for Codex: steer-window), then a delivered line for each
//    note; fyi notes ride along and open no window;
//  - with mediator off or shadow (the kill switch), sends the held fold notes at once, one block per receiver; fyi stay.
// Shadow notes went at once and are never sent. A send that fails says why; its batch goes again at the next look.
import { appendFileSync, closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

import { capsule, createScope, operation } from "@tinkered/core";
import { lsRows } from "mission-core/agents.ts";
import { compactFamily } from "mission-core/compact.ts";
import { type Batch, mailBlock, mailOf, type MailState, type Note, planMail } from "mission-core/mail.ts";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";

const state = operation({ label: "mediator.state", depends: { mailOf }, run: ({ mailOf }, { input }: { input: readonly Line[] }) => mailOf.run({ input }) });
const plan = operation({ label: "mediator.plan", depends: { planMail }, run: ({ planMail }, { input }: { input: { state: MailState; now: number; windowMs: number; mode: string; idle?: boolean } }) => planMail.run({ input }) });
const block = operation({ label: "mediator.block", depends: { mailBlock }, run: ({ mailBlock }, { input }: { input: { members: readonly Note[]; now: number; to: string } }) => mailBlock.run({ input }) });
const leads = operation({ label: "mediator.leads", depends: { lsRows }, run: ({ lsRows }, { input }: { input: { A: readonly PortAgent[]; want: Record<string, string> } }) => lsRows.run({ input }) });
const family = operation({ label: "mediator.family", depends: { compactFamily }, run: ({ compactFamily }, { input }: { input: { provider: string; bases: Record<string, string> } }) => compactFamily.run({ input }) });
const mediator = capsule({ label: "mediator", exports: { state, plan, block, leads, family } });

/** How a delivery meets its lead's turn: queue (after it ends, or at once when idle), steer (inside it: Codex), or
 *  interrupt (it stops, and the delivery starts the next: a Claude turn takes no steer). Paseo's activeTurnBehavior. */
type Turn = "queue" | "steer" | "interrupt";
/** The turn a held batch takes when its window closes (steer-window; the human, 12-22 02:5x: a message held 10 min
 *  "then steers the running turn"): a lead at work joins it, by its harness (claude or codex, a profile that extends one
 *  too); an idle one, or a harness not known, queues. An interrupt also clears a permission prompt the lead had open
 *  (server/daemon-port.ts). */
const turnFor = (running: boolean, harness: string | null): Turn => (!running ? "queue" : harness === "claude" ? "interrupt" : harness === "codex" ? "steer" : "queue");

/** How often the mediator looks: an idle lead's mail goes within MAIL_QUIET_MS + MAIL_MS of its last note (Paseo's
 *  port has no event for an agent's state, so the look reads each receiver's lead state; the human, 12-21). */
export const MAIL_MS = 10_000;
/** How long a send whose outcome Paseo does not know (a pending receipt) is tried again before its batch is void. */
export const OUTCOME_MS = 60_000;
/** The lines the mediator reads; JSON.stringify writes them with no space, so a plain search finds them. */
const MAIL = ['"kind":"msg"', '"kind":"batch"', '"kind":"delivered"', '"kind":"void"'];
/** The sign 127 as jq writes it (src/mission/ledger-cmds.ts append). */
const DEL = "\\" + "u007f";

/** The port mission send finds a lead on (server/mission-port.ts MissionPort): port, all the daemons; local, those of this
 *  machine; hosts, each host in it by its serverId. */
export interface MailPort { port: PaseoPort; owner: (id: string) => string | undefined; at: (daemon: string) => PaseoPort | undefined; tokened: (serverId: string) => boolean; close: () => Promise<void> }
export interface KeepMail {
  ledgerDir: string;
  /** the config words as they are now (read at each look: off is the kill switch) */
  cfg: () => { mediator?: string; mediatorWindow?: number };
  /** the daemons to find a lead on, opened at each look: the home's, the other of this machine and each host with a lead,
   *  as mission send reads them (cmds/mission.ts gives server/mission-port.ts); also: the hosts unfinished deliveries name */
  port: (also: string[]) => Promise<MailPort>;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** Starts the mediator. look: one look now (the tests call it); it gives the number of sends Paseo took. */
export function keepMail(o: KeepMail): { look: () => Promise<number>; close: () => void } {
  const now = o.now ?? Date.now;
  // per ledger: how far it was read, the piece of a line not yet ended, and its mail lines
  const read = new Map<string, { off: number; rest: string; lines: Line[] }>();
  const grow = (f: string): Line[] => {
    const size = statSync(f, { throwIfNoEntry: false })?.size ?? 0;
    let r = read.get(f);
    // a ledger that got shorter was written again: read it from the start
    if (!r || size < r.off) { r = { off: 0, rest: "", lines: [] }; read.set(f, r); }
    if (size > r.off) {
      const fd = openSync(f, "r");
      try {
        const n = Math.max(0, Math.min(size, fstatSync(fd).size) - r.off), buf = Buffer.alloc(n);
        const got = readSync(fd, buf, 0, n, r.off);
        r.off += got;
        const parts = (r.rest + buf.subarray(0, got).toString("utf8")).split("\n");
        r.rest = parts.pop() ?? "";
        for (const l of parts) {
          if (!MAIL.some((k) => l.includes(k))) continue;
          try { const v: unknown = JSON.parse(l); if (v !== null && typeof v === "object" && !Array.isArray(v)) r.lines.push(v as Line); } catch { /* not a line of JSON */ }
        }
      } finally { closeSync(fd); }
    }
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
  const write = (file: string, line: Record<string, unknown>): void => appendFileSync(file, JSON.stringify(line).replace(/\x7f/g, DEL) + "\n");
  const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 19) + "Z";
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  // per receiver: the failure its look last said. A look fails each 10 s while it lasts (a busy lead with a fold note
  // reads its state each look): it is said once, again only when its text changes or after a look that did not fail
  const told = new Map<string, string>();
  // per batch id: when Paseo first said the outcome of its send is not known (agent_request_outcome_unknown)
  const unknownSince = new Map<string, number>();

  const lookOnce = async (): Promise<number> => {
    let words: ReturnType<KeepMail["cfg"]>;
    try { words = o.cfg(); } catch (e) { o.say?.(`mail: the config: ${why(e)}`); return 0; }
    const mode = words.mediator ?? "off", windowMs = (words.mediatorWindow ?? 10) * 60_000;
    const live = await createScope({ capsules: [mediator] }).ready;
    // the port and the list of agents, once a look: a failure of either is said for each receiver it holds, not tried again
    let opening: Promise<MailPort> | null = null, all: Promise<PortAgent[]> | null = null, sent = 0;
    let also: string[] = [];
    const open = (): Promise<MailPort> => (opening ??= o.port(also));
    // each daemon's providers' bases, once a look: a profile's harness (a read that fails: only claude and codex by name)
    const basesOf = new Map<string, Promise<Record<string, string>>>();
    const bases = (P: MailPort, daemon: string): Promise<Record<string, string>> => {
      let b = basesOf.get(daemon);
      if (b === undefined) { b = (P.at(daemon)?.providerBases?.() ?? Promise.resolve({})).catch(() => ({})); basesOf.set(daemon, b); }
      return b;
    };
    // the one lead of a mission over all the daemons, as mission send finds it (src/mission/lead-cmds.ts lead.one): none, or
    // more than one, is no lead; why, when there is none. daemon: where the read of all listed it (its host's serverId, or
    // "local"); not known is no lead either: a guess would send its retries to the wrong daemon
    const leadOf = async (key: string): Promise<{ agent: string; daemon: string; idle: boolean } | string> => {
      const P = await open();
      all ??= P.port.agents("ls");
      const [p = "", s = ""] = key.split("/");
      const l = await live.run(mediator.leads, { input: { A: await all, want: { project: p, mission: s, role: "lead" } } });
      if (l.length > 1) return `more than one lead for ${key}`;
      if (!l[0]) return `no lead for ${key}`;
      const daemon = P.owner(l[0].id);
      return daemon === undefined ? `the daemon of the lead of ${key} is not known` : { agent: l[0].id, daemon, idle: l[0].status === "idle" };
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
    // why a steer or an interrupt (turn) waits; null: it may go. Always: its queue holds nothing (a newer batch never
    // overtakes an older one, nor passes a hold the human set with a stop; not known is not empty: codex round 6), its
    // lead is listed now, and no permission prompt is open (a steer or an interrupt would answer it: Paseo clears it, and
    // a Codex steer denies it; codex round 6). An idle lead then takes it. A running one only when the mediator is on, the
    // harness that runs now takes this turn, and no word of the human came after the batch's first fold note (from; one
    // still on its way too: codex round 5)
    const holdsTurn = async (file: string, lead: { agent: string; daemon: string }, turn: Turn, from: number): Promise<string | null> => {
      const P = await open(), port = P.at(lead.daemon);
      if (port === undefined) return "its daemon is not reached";
      // the slow reads first; the lead's row after them, and the ledger last: a change while they were asked is seen
      // (codex round 7)
      if (await (port.queued?.(lead.agent) ?? Promise.resolve(true)).catch(() => true)) return "its queue holds mail, or is not known";
      const bs = await bases(P, lead.daemon), row = await rowNow(lead);
      if (row === undefined) return "its lead is not listed now";
      if ((row.asks ?? []).length > 0) return "a permission prompt is open";
      if (row.status === "idle") return null;
      if (row.status !== "running") return `its lead is ${row.status}`;
      if (mode !== "on") return "the mediator is not on";
      if (turnFor(true, await live.run(mediator.family, { input: { provider: row.provider ?? "", bases: bs } })) !== turn) return "its harness takes no " + turn;
      return (await live.run(mediator.state, { input: grow(file) })).spoke.some((u) => u.seq > from) ? "the human spoke since" : null;
    };
    // the turn a new batch takes at its window's close (timed: no word of the human since it opened), read from its lead's
    // own daemon just before its line is written: queue unless the lead runs now and holdsTurn lets it break in
    const turnNow = async (file: string, lead: { agent: string; daemon: string }, from: number): Promise<Turn> => {
      const row = await rowNow(lead);
      if (row === undefined || row.status !== "running") return "queue";
      const turn = turnFor(true, await live.run(mediator.family, { input: { provider: row.provider ?? "", bases: await bases(await open(), lead.daemon) } }));
      return turn === "queue" || (await holdsTurn(file, lead, turn, from)) !== null ? "queue" : turn;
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
      const wait = turn !== "queue" ? await holdsTurn(file, { agent: to.id, daemon: b.daemon ?? "" }, turn, b.from ?? -1) : null;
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
    // a receiver whose ledger is gone: its failure is forgotten, so it is said again if the ledger comes back
    for (const k of told.keys()) if (!files.some((f) => f.key === k)) told.delete(k);
    try {
      for (const { key, file } of files) {
        // one ledger that cannot be read or written, or a read of Paseo that fails, holds only its own receiver
        let failed: string | null = null;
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
          // an idle lead takes its held notes without the window: read its state only when a fold note waits and no
          // delivery is open (the list of agents is read once a look)
          const asks = mode === "on" && st.open.length === 0 && st.pending.some((n) => n.cls === "fold");
          const now0 = asks ? await leadOf(key) : "";
          const idle = typeof now0 !== "string" && now0.idle;
          // a note that came while the lead was looked up is in the plan, so the quiet time counts from it (codex)
          if (asks) { lines = grow(file); st = await live.run(mediator.state, { input: lines }); }
          const { resend, members, early } = await live.run(mediator.plan, { input: { state: st, now: now(), windowMs, mode, idle } });
          const done = doneOf(lines);
          // first in, first out: a delivery that did not go holds the ones after it, and no new one is made
          let held = false;
          for (const b of resend) if (!(await deliver(file, key, b, done))) { held = true; break; }
          if (held || members.length === 0) continue;
          // no lead: no batch, the notes stay held (a batch is written only for a send that can go)
          const lead = await leadOf(key);
          if (typeof lead === "string") { o.say?.(`mail: ${lead}: ${members.length} held ${members.length === 1 ? "note waits" : "notes wait"}`); continue; }
          // a lead whose turn still runs at the close takes the batch in it (steer-window); one the human's word closed early
          // waits behind the turn that word started; the kill switch's flush (mode off or shadow) never breaks into a turn
          // the block first: nothing is asked between the turn's last read and the batch line (codex round 5)
          const folds = members.filter((x) => x.cls === "fold"), from = Math.min(...(folds.length > 0 ? folds : members).map((x) => x.seq ?? -1));
          const text = await live.run(mediator.block, { input: { members, now: now(), to: key } });
          // an idle delivery goes before the window's close: a lead that runs now holds it until its window is due (codex
          // round 5: an idle delivery never breaks into a turn)
          // only an idle read of its own daemon lets it go; a failed read is no idle (codex round 6)
          if (mode === "on" && idle && (await rowNow(lead))?.status !== "idle") { o.say?.(`mail: the lead of ${key} is not idle by its own daemon now: ${members.length} held ${members.length === 1 ? "note waits" : "notes wait"} for the window`); continue; }
          const turn = mode === "on" && !early && !idle ? await turnNow(file, lead, from) : "queue", t = iso(now());
          const b: Batch = { id: crypto.randomUUID(), to: key, members: members.map((x) => x.id), text, agent: lead.agent, daemon: lead.daemon, turn, from };
          // the batch before the send, with its turn: a crash after it sends this batch again, to the same lead, the same
          // request, never a new mix
          write(file, { t, by: "mission", kind: "batch", id: b.id, to: key, members: b.members, text: b.text, agent: b.agent, daemon: b.daemon, ...(turn !== "queue" ? { turn } : {}) });
          await deliver(file, key, b, done);
        } catch (e) {
          failed = why(e);
          if (told.get(key) !== failed) { told.set(key, failed); o.say?.(`mail: ${key}: ${failed}; the other receivers go on`); }
        } finally { if (failed === null) told.delete(key); }
      }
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
