// The heartbeat (mission/app eng-probe P2; the human 12-20: "with long term token, use a heartbeat check session, use the
// cheapest model at lowest effort and retain cache, keep heartbeat at low frequency but no longer than 5 mins"). An
// account whose daemon reads no usage of it (a sign-in by long-term token) gets one background chat on its harness's
// cheapest model at the lowest thinking. Each beat (240 s: the prompt cache lives 5 min, so the chat's cache stays warm,
// with room for a slow route and slow reads)
// reads how the chat's last turn ended, then sends one short prompt into the same chat. A turn that ended in an error:
// the account is not ok, with that error. A turn that ran: ok. A turn still running: no news yet. A chat that is gone:
// a new one. A chat a day old is archived and a new one starts, so its history stays short.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import { LIMIT, MODEL_LIMIT, REFUSED } from "mission-core/accounts.ts";
import type { Config, PaseoPort, PortAgent } from "mission-core/types.ts";

import { beatEvery } from "../shared/beat-pace.ts";
import { tells } from "../shared/model-window.ts";
import type { KeepAccounts } from "./rotation.ts";
import type { Probe } from "./probe.ts";

export const BEAT_PROMPT = "Mission heartbeat: reply with the one word ok.";
/** how long one host's beat may take before the beat goes on without it */
export const HOST_MS = 20_000;
/** how long one chat beats before a new one takes over */
export const CHAT_MS = 24 * 3600_000;
/** each harness's cheapest model and lowest thinking, when the config's "probe" names none */
export const CHEAP: Record<string, { model: string; thinking: string }> = { claude: { model: "claude-haiku-5-5", thinking: "" } };

/** The probe word of a config, with the defaults filled in. */
export const probeWord = (c: Config): { beatMs: number; dir: string; cheap: Record<string, { model: string; thinking: string }> } =>
  ({ beatMs: c.probe?.beatMs ?? 240_000, dir: c.probe?.dir ?? "/tmp", cheap: { ...CHEAP, ...c.probe?.cheap } });

/** Whether a chat has work in hand: a turn runs, waits in its queue or on a permission, or it starts. */
export const pending = (chat: PortAgent): boolean => chat.busy === true || chat.status === "running" || chat.status === "initializing";

/** What a chat's last turn says of its account: null while it has work in hand. A turn that failed, or that stopped on
 *  the usage limit (Paseo can put such a chat back to idle with the limit in its last error), is not ok. */
export function beatOf(chat: PortAgent, host: string, at: number): Probe | null {
  if (pending(chat)) return null;

  const id = chat.labels.account ?? "";
  if (chat.status === "error" || LIMIT.test(chat.lastError ?? "") || REFUSED.test(chat.lastError ?? "")) return { id, host, by: "heartbeat", ok: false, why: chat.lastError || "its turn failed", at };
  return { id, host, by: "heartbeat", ok: true, why: "", at };
}

export interface KeepBeats {
  cfg: Config | (() => Config);
  ports: KeepAccounts["ports"];
  /** each beat at a host that had a word: its accounts' probes, by the host's id */
  probes?: (host: string, list: Probe[]) => void;
  /** more accounts to beat, by the host's name, beside the rotation's (the Codex watch's "to"); none: only the rotation's */
  also?: () => Record<string, string[]>;
  /** the accounts of a host whose login was refused: they beat too when their usage reads, as only a turn shows that the
   *  login works again; and at: when. The longer it is refused the fewer beats (shared/beat-pace.ts beatEvery): a person
   *  has to sign in, which no beat brings */
  refused?: (host: string) => { id: string; at: number }[];
  say?: (line: string) => void;
  now?: () => number;
  /** what this controller is, on the chats it keeps: another controller's chats on the same daemon are not touched */
  owner: string;
  /** 0: no timer (the tests beat by hand); none: the config's beatMs */
  everyMs?: number;
}

/** Starts the heartbeat; no rotation in the config: it does nothing. beat: one beat now. */
export function keepHeartbeats(o: KeepBeats): { beat: () => Promise<void>; close: () => void } {
  const now = o.now ?? Date.now;
  const said = new Set<string>();
  // each chat's last prompt that a probe told: a new turn needs a new prompt (a title or label edit is none)
  const told = new Map<string, string>();
  const sayOnce = (line: string): void => { if (!said.has(line)) { said.add(line); o.say?.(line); } };
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  const start = async (port: PaseoPort, name: string, account: string, w: ReturnType<typeof probeWord>, cheap: { model: string; thinking: string }): Promise<void> => {
    try { await port.heartbeat?.({ account, model: cheap.model, thinking: cheap.thinking, dir: w.dir, prompt: BEAT_PROMPT, owner: o.owner }); }
    catch (e) { o.say?.(`accounts: ${account} on ${name}: its heartbeat did not start: ${why(e)}`); }
  };

  // a chat's last turn, once for each change of the chat (a beat whose prompt did not go tells nothing new)
  const fresh = async (port: PaseoPort, chat: PortAgent, name: string): Promise<Probe | null> => {
    // no prompt on record: no turn to judge yet (an agent's update is no turn)
    const mark = chat.lastUserMessageAt;
    if (!mark || told.get(chat.id) === mark) return null;
    // the limit of its own model says nothing of the account
    if (!pending(chat) && MODEL_LIMIT.test(chat.lastError ?? "")) {
      told.set(chat.id, mark);
      sayOnce(`accounts: ${chat.labels.account ?? "?"} on ${name}: its heartbeat's model is at its own limit, which says nothing of the account: name another one in "probe"`);
      return null;
    }

    // the probe's time is its turn's (when its prompt went), so a restart that reads an old turn, or an edit of the
    // chat, does not make it look new
    const at = Date.parse(mark);
    const probe = beatOf(chat, name, Number.isFinite(at) ? at : now());
    if (probe?.ok && !(await answered(port, chat.id, at))) return null;

    if (probe) told.set(chat.id, mark);
    return probe;
  };

  // ok needs the model's answer after the prompt (a turn cancelled, or a runtime closed before it answered, is no
  // proof); a timeline that does not read proves nothing either
  const answered = async (port: PaseoPort, chat: string, at: number): Promise<boolean> => {
    const items = (await port.timeline?.(chat, 8).catch(() => null))?.entries;
    return (items ?? []).some((i) => i.type === "assistant_message" && !i.error && Date.parse(i.at) >= at);
  };

  // one account on one host: start its chat, or read its last turn and beat again; a chat with work in hand waits; a
  // closed one (Paseo closes an idle runtime) wakes on the prompt, so it stays the account's chat
  const one = async (port: PaseoPort, name: string, account: string, chats: PortAgent[], w: ReturnType<typeof probeWord>, cheap: { model: string; thinking: string }, tell: (p: Probe) => void, live: () => boolean, refused?: number): Promise<void> => {
    const chat = chats.find((a) => a.labels.role === "heartbeat" && a.labels.account === account && a.labels.owner === o.owner);
    if (!chat) { await start(port, name, account, w, cheap); return; }

    // work in hand, or messages that wait in its queue (or a queue held): no news, and no second prompt
    // a queue that does not read (a host with no queue), or a port with no reader, is taken as held: no prompt into it
    const held = !port.queued || await port.queued(chat.id).catch((e: unknown) => { sayOnce(`accounts: ${account} on ${name}: the heartbeat's queue does not read: ${why(e)}`); return true; });
    if (pending(chat) || held || !live()) return;

    // a chat moved to another account tells nothing of this one
    const moved = chat.provider ? chat.provider !== account : false;
    // a word is told at once: a next prompt that stalls does not hold it back
    const probe = moved ? null : await fresh(port, chat, name);
    if (probe) tell(probe);
    // a beat past its host's bound acts on nothing more (a later beat may have read newer)
    if (!live()) return;
    // by the chat's own last prompt, so a restart keeps the pace
    if (refused !== undefined && Math.abs(now() - Date.parse(chat.lastUserMessageAt ?? "")) < beatEvery(now() - refused)) return;
    // a day-old chat makes way, and so does one on another model, thinking or folder than "probe" says now; once it is
    // archived. A day-old one that is not archived stays the account's chat; one that no longer matches gets no prompt
    // (it would beat on the wrong account or model)
    // a thinking the config names must match (none named: the harness's default, whatever the daemon reports for it)
    const other = moved || (chat.model ? chat.model !== cheap.model : false) || (cheap.thinking ? (chat.thinking ?? "") !== cheap.thinking : false) || chat.cwd !== w.dir;
    if (other || now() - Date.parse(chat.createdAt) >= CHAT_MS) {
      const gone = await port.archiveAgent(chat.id).then(() => true, (e: unknown) => { o.say?.(`accounts: ${account} on ${name}: its old heartbeat was not archived: ${why(e)}`); return false; });
      // past the bound: the next beat sets it right
      if (!live()) return;
      if (gone) { told.delete(chat.id); await start(port, name, account, w, cheap); return; }
      if (other) return;
    }

    await port.send(chat.id, BEAT_PROMPT, { steer: false, from: "" }).catch((e: unknown) => o.say?.(`accounts: ${account} on ${name}: no heartbeat sent: ${why(e)}`));
  };

  // the accounts of one host that need a beat: the rotation's and its fallback's that it has and reads no usage of
  const beatAt = async (c: Config, name: string, key: string, port: PaseoPort, live: () => boolean): Promise<void> => {
    if (!port.heartbeat || !port.usage) return;

    const [usage, have, bases, chats] = await Promise.all([port.usage(), port.providers?.() ?? null, port.providerBases?.() ?? Promise.resolve<Record<string, string>>({}), port.agents("all")]);
    const w = probeWord(c);
    const ids = [...new Set([...(c.rotation?.accounts ?? []), ...(c.rotation?.fallback ?? []), ...(o.also?.()[name] ?? [])])]
      .filter((id) => (!usage.some((u) => u.id === id && tells(u, now())) || o.refused?.(key).some((r) => r.id === id)) && (!have || have.includes(id)));
    // reads that came after the beat's bound are old: a later beat may have acted on newer ones
    if (!live()) return;

    // each account on its own, its word told as soon as it has one: a stalled one holds no other
    await Promise.all(ids.map(async (id) => {
      const base = bases[id] ?? id;
      const cheap = w.cheap[base];
      if (!cheap) { sayOnce(`accounts: ${id} on ${name}: no cheap model for ${base} in "probe": no heartbeat`); return; }
      // an account whose last beat still runs is passed over until it settles: no two beats on one account, and the
      // others go on
      const at = key + " " + id;
      if (inFlight.has(at)) { o.say?.(`accounts: ${id} on ${name}: its last heartbeat still runs; this one passes`); return; }
      inFlight.add(at);
      try { await one(port, name, id, chats, w, cheap, (p) => o.probes?.(key, [p]), live, o.refused?.(key).find((r) => r.id === id)?.at); } finally { inFlight.delete(at); }
    }));
  };

  const read = (): Config | null => {
    try { return typeof o.cfg === "function" ? o.cfg() : o.cfg; } catch (e) { o.say?.(`accounts: heartbeat: ${why(e)}`); return null; }
  };
  let busy: Promise<void> | null = null;
  const inFlight = new Set<string>();
  const beatOnce = async (): Promise<void> => {
    const c = read();
    if (!c || (!c.rotation && Object.keys(o.also?.() ?? {}).length === 0)) return;
    const { ports, close } = await o.ports();
    try {
      // each host on its own, with a bound: a slow one does not hold the others' beats past the cache
      await Promise.all(ports.map(async (p) => {
        if ("error" in p) return;
        // no two beats on one account (beatAt holds that); a host's reads that stall are bounded here
        let past = false;
        const work = beatAt(c, p.name, p.id ?? p.name, p.port, () => !past);
        let late: ReturnType<typeof setTimeout> | undefined;
        const bound = new Promise<"slow">((done) => { late = setTimeout(() => done("slow"), HOST_MS); });
        try {
          const r = await Promise.race([work, bound]);
          if (r === "slow") past = true;
          if (r === "slow") o.say?.(`accounts: heartbeat on ${p.name}: no answer in ${HOST_MS / 1000} s; the others go on`);
        } catch (e) { o.say?.(`accounts: heartbeat on ${p.name}: ${why(e)}`); }
        finally { clearTimeout(late); }
      }));
    } finally { await close().catch(() => {}); }
  };
  const beat = (): Promise<void> => (busy ??= beatOnce().catch((e: unknown) => { o.say?.(`accounts: heartbeat: ${why(e)}`); }).finally(() => { busy = null; }));

  // the beat's pace is read once at the start: a new pace waits for a restart
  const first = read();
  const every = o.everyMs ?? (first ? probeWord(first).beatMs : 240_000);
  let timer: ReturnType<typeof setInterval> | undefined;
  if (every > 0) {
    const t: any = setInterval(() => { void beat(); }, every);
    t.unref?.();
    timer = t;
    // a beat at the start too: a new account is not kept waiting a whole beat, nor a chat's cache across a restart
    void beat();
  }
  return { beat, close: () => clearInterval(timer) };
}

/** What this controller is, kept in a file of its ledger folder: made once (a random id), so two controllers with the
 *  same folder path on two machines are not taken for one (the heartbeat's owner label). One that cannot be kept lasts
 *  this run. */
export function controllerId(file: string): string {
  try {
    const kept = readFileSync(file, "utf8").trim();
    if (/^[\w-]{8,64}$/.test(kept)) return kept;
  } catch { /* none yet */ }
  const made = crypto.randomUUID();
  try { writeFileSync(file, made + "\n", { mode: 0o600, flag: "wx" }); return made; } catch { /* there: another made it, or it does not read */ }
  const kept = readKept(file);
  if (kept) return kept;
  // one that does not read is made again, whole (a rename), so the next start reads the same
  try { writeFileSync(file + ".new", made + "\n", { mode: 0o600 }); renameSync(file + ".new", file); } catch { /* this run only */ }
  return made;
}
const readKept = (file: string): string | null => { try { const k = readFileSync(file, "utf8").trim(); return /^[\w-]{8,64}$/.test(k) ? k : null; } catch { return null; } };
