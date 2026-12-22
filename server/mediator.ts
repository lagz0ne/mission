// The mediator (docs/missions/mission-mediator.md, Design 2-9), beside the rotation keeper in the lead MCP of the home
// daemon. Each look it reads what was added to each ledger since the last look (the whole ledger at its start, so held
// notes and unfinished deliveries come back after a restart) and, per receiver:
//  - sends again each batch Paseo has not taken: the same id (Paseo's messageId, so a retry is answered at once) and the
//    same text, never a new mix;
//  - with mediator on, when the first window closes (mediatorWindow minutes after its first fold note), writes a batch
//    line with its notes and block text, then makes one queued send (steer false) with the batch id as its messageId,
//    then a delivered line for each note; fyi notes ride along and open no window;
//  - with mediator off or shadow (the kill switch), sends the held fold notes at once, one block per receiver; fyi stay.
// Shadow notes went at once and are never sent. A send that fails says why; its batch goes again at the next look.
import { appendFileSync, closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

import { capsule, createScope, operation } from "@tinkered/core";
import { flock } from "./core/lock.ts";
import { lsRows } from "mission-core/agents.ts";
import { type Batch, mailBlock, mailOf, type MailState, type Note, planMail } from "mission-core/mail.ts";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";

const state = operation({ label: "mediator.state", depends: { mailOf }, run: ({ mailOf }, { input }: { input: readonly Line[] }) => mailOf.run({ input }) });
const plan = operation({ label: "mediator.plan", depends: { planMail }, run: ({ planMail }, { input }: { input: { state: MailState; now: number; windowMs: number; mode: string; idle?: boolean } }) => planMail.run({ input }) });
const block = operation({ label: "mediator.block", depends: { mailBlock }, run: ({ mailBlock }, { input }: { input: { members: readonly Note[]; now: number; to: string } }) => mailBlock.run({ input }) });
const leads = operation({ label: "mediator.leads", depends: { lsRows }, run: ({ lsRows }, { input }: { input: { A: readonly PortAgent[]; want: Record<string, string> } }) => lsRows.run({ input }) });
const mediator = capsule({ label: "mediator", exports: { state, plan, block, leads } });

/** How often the mediator looks: an idle lead's mail goes within MAIL_QUIET_MS + MAIL_MS of its last note (Paseo's
 *  port has no event for an agent's state, so the look reads each receiver's lead state; the human, 12-21). */
export const MAIL_MS = 10_000;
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

  const lookOnce = async (): Promise<number> => {
    let words: ReturnType<KeepMail["cfg"]>;
    try { words = o.cfg(); } catch (e) { o.say?.(`mail: the config: ${why(e)}`); return 0; }
    const mode = words.mediator ?? "off", windowMs = (words.mediatorWindow ?? 15) * 60_000;
    const live = await createScope({ capsules: [mediator] }).ready;
    // the port and the list of agents, once a look: a failure of either is said for each receiver it holds, not tried again
    let opening: Promise<MailPort> | null = null, all: Promise<PortAgent[]> | null = null, sent = 0;
    let also: string[] = [];
    const open = (): Promise<MailPort> => (opening ??= o.port(also));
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
    // Delivery is exactly once per lead: a retry goes to the same agent with the same id, and Paseo answers a duplicate as
    // taken. It is at least once per mission across a change of lead: a void gives its notes to the new lead, which may
    // get a note the retired one also got (a crash after Paseo took it, before the first delivered line); the new one never
    // saw it.
    const voidIt = (file: string, key: string, b: Batch, why: string): void => {
      write(file, { t: iso(now()), by: "mission", kind: "void", id: b.id, agent: b.agent, daemon: b.daemon });
      o.say?.(`mail: delivery ${b.id.slice(0, 8)} to ${key}: ${why}; its notes go to the next lead`);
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
    // one send of a batch; the delivered lines of its notes when Paseo took it; false when it did not go
    const deliver = async (file: string, key: string, b: Batch, done: Set<string>): Promise<boolean> => {
      const to = await destOf(key, b);
      if (typeof to === "string") { o.say?.(`mail: ${to}: delivery ${b.id.slice(0, 8)} to ${key} waits`); return false; }
      // Paseo 0.21 revives an archived agent that a queued message reaches (its send request carries no unarchive: false),
      // so a block goes only to an agent its own daemon lists now (Paseo lists no archived agent). Not listed: void. A
      // read that fails is no answer: it waits
      let listed: boolean;
      try { listed = (await to.port.agents("all")).some((a) => a.id === to.id); }
      catch (e) { o.say?.(`mail: delivery ${b.id.slice(0, 8)} to ${key} waits: its daemon does not answer (${why(e)})`); return false; }
      if (!listed) { voidIt(file, key, b, `its lead ${to.id.slice(0, 8)} is no longer on ${b.daemon ?? "its daemon"}`); return false; }
      const took = (paseo?: string): true => {
        for (const x of b.members) if (!done.has(x)) write(file, { t: iso(now()), by: "mission", kind: "delivered", id: x, batch: b.id, ...(paseo ? { paseo } : {}) });
        sent++;
        return true;
      };
      try { return took((await to.port.send(to.id, b.text, { steer: false, from: "", messageId: b.id })).messageId); }
      catch (e) {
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
          for (const b of st.open) if (await gone(key, b)) { voidIt(file, key, b, `its lead ${String(b.agent).slice(0, 8)} on host ${b.daemon} is gone: no token there, and ${key} has another lead or none`); changed = true; }
          if (changed) { lines = grow(file); st = await live.run(mediator.state, { input: lines }); }
          // an idle lead takes its held notes without the window: read its state only when a fold note waits and no
          // delivery is open (the list of agents is read once a look)
          const asks = mode === "on" && st.open.length === 0 && st.pending.some((n) => n.cls === "fold");
          const now0 = asks ? await leadOf(key) : "";
          const idle = typeof now0 !== "string" && now0.idle;
          // a note that came while the lead was looked up is in the plan, so the quiet time counts from it (codex)
          if (asks) { lines = grow(file); st = await live.run(mediator.state, { input: lines }); }
          const { resend, members } = await live.run(mediator.plan, { input: { state: st, now: now(), windowMs, mode, idle } });
          const done = doneOf(lines);
          if (resend.length === 0 && members.length === 0) continue;
          // a start or a migrate of this receiver holds its mission lock: a delivery then could start a turn of a lead
          // that is moving. It waits for the next look (src/mission/lead-cmds.ts cmdSend waits the same way)
          const [lp = "", ls = ""] = key.split("/");
          try { unlock = await flock(join(o.ledgerDir, lp, `.${ls}.lock`), 0, () => { throw new Error("busy"); }, true); }
          catch { failed = `${key} is being started or moved now: its delivery waits for the next look`; if (told.get(key) !== failed) { told.set(key, failed); o.say?.(`mail: ${failed}`); } continue; }
          // first in, first out: a delivery that did not go holds the ones after it, and no new one is made
          let held = false;
          for (const b of resend) if (!(await deliver(file, key, b, done))) { held = true; break; }
          if (held || members.length === 0) continue;
          // no lead: no batch, the notes stay held (a batch is written only for a send that can go)
          const lead = await leadOf(key);
          if (typeof lead === "string") { o.say?.(`mail: ${lead}: ${members.length} held ${members.length === 1 ? "note waits" : "notes wait"}`); continue; }
          const b: Batch = { id: crypto.randomUUID(), to: key, members: members.map((x) => x.id), text: await live.run(mediator.block, { input: { members, now: now(), to: key } }), agent: lead.agent, daemon: lead.daemon };
          // the batch before the send: a crash after it sends this batch again, to the same lead, never a new mix
          write(file, { t: iso(now()), by: "mission", kind: "batch", id: b.id, to: key, members: b.members, text: b.text, agent: b.agent, daemon: b.daemon });
          await deliver(file, key, b, done);
        } catch (e) {
          failed = why(e);
          if (told.get(key) !== failed) { told.set(key, failed); o.say?.(`mail: ${key}: ${failed}; the other receivers go on`); }
        } finally { if (failed === null) told.delete(key); if (unlock) await unlock(); }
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
