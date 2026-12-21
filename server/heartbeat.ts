// The heartbeat (mission/app eng-probe P2; the human 12-20: "with long term token, use a heartbeat check session, use the
// cheapest model at lowest effort and retain cache, keep heartbeat at low frequency but no longer than 5 mins"). An
// account whose daemon reads no usage of it (a sign-in by long-term token) gets one background chat on its harness's
// cheapest model at the lowest thinking. Each beat (270 s: the prompt cache lives 5 min, so the chat's cache stays warm)
// reads how the chat's last turn ended, then sends one short prompt into the same chat. A turn that ended in an error:
// the account is not ok, with that error. A turn that ran: ok. A turn still running: no news yet. A chat that is gone:
// a new one. A chat a day old is archived and a new one starts, so its history stays short.
import type { Config, PaseoPort, PortAgent } from "mission-core/types.ts";

import type { KeepAccounts } from "./rotation.ts";
import type { Probe } from "./probe.ts";

export const BEAT_PROMPT = "Mission heartbeat: reply with the one word ok.";
/** how long one chat beats before a new one takes over */
export const CHAT_MS = 24 * 3600_000;
/** each harness's cheapest model and lowest thinking, when the config's "probe" names none */
export const CHEAP: Record<string, { model: string; thinking: string }> = { claude: { model: "claude-haiku-5-5", thinking: "" } };

/** The probe word of a config, with the defaults filled in. */
export const probeWord = (c: Config): { beatMs: number; dir: string; cheap: Record<string, { model: string; thinking: string }> } =>
  ({ beatMs: c.probe?.beatMs ?? 270_000, dir: c.probe?.dir ?? "/tmp", cheap: { ...CHEAP, ...c.probe?.cheap } });

/** What a chat's last turn says of its account: null while a turn runs or the chat starts. */
export function beatOf(chat: PortAgent, host: string, at: number): Probe | null {
  if (chat.status === "running" || chat.status === "initializing") return null;

  const id = chat.labels.account ?? "";
  if (chat.status === "error") return { id, host, by: "heartbeat", ok: false, why: chat.lastError || "its turn failed", at };
  return { id, host, by: "heartbeat", ok: true, why: "", at };
}

export interface KeepBeats {
  cfg: Config | (() => Config);
  ports: KeepAccounts["ports"];
  /** each beat at a host that had a word: its accounts' probes, by the host's id */
  probes?: (host: string, list: Probe[]) => void;
  say?: (line: string) => void;
  now?: () => number;
  /** 0: no timer (the tests beat by hand); none: the config's beatMs */
  everyMs?: number;
}

/** Starts the heartbeat; no rotation in the config: it does nothing. beat: one beat now. */
export function keepHeartbeats(o: KeepBeats): { beat: () => Promise<void>; close: () => void } {
  const now = o.now ?? Date.now;
  const said = new Set<string>();
  const sayOnce = (line: string): void => { if (!said.has(line)) { said.add(line); o.say?.(line); } };
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  const start = async (port: PaseoPort, name: string, account: string, w: ReturnType<typeof probeWord>, cheap: { model: string; thinking: string }): Promise<void> => {
    try { await port.heartbeat?.({ account, model: cheap.model, thinking: cheap.thinking, dir: w.dir, prompt: BEAT_PROMPT }); }
    catch (e) { o.say?.(`accounts: ${account} on ${name}: its heartbeat did not start: ${why(e)}`); }
  };

  // one account on one host: start its chat, or read its last turn and beat again
  const one = async (port: PaseoPort, name: string, account: string, chats: PortAgent[], w: ReturnType<typeof probeWord>, cheap: { model: string; thinking: string }): Promise<Probe | null> => {
    const chat = chats.find((a) => a.labels.role === "heartbeat" && a.labels.account === account && a.status !== "closed");
    if (!chat) { await start(port, name, account, w, cheap); return null; }

    const probe = beatOf(chat, name, now());
    if (!probe) return null;

    if (now() - Date.parse(chat.createdAt) >= CHAT_MS) {
      await port.archiveAgent(chat.id).catch((e: unknown) => o.say?.(`accounts: ${account} on ${name}: its old heartbeat was not archived: ${why(e)}`));
      await start(port, name, account, w, cheap);
      return probe;
    }

    await port.send(chat.id, BEAT_PROMPT, { steer: false, from: "" }).catch((e: unknown) => o.say?.(`accounts: ${account} on ${name}: no heartbeat sent: ${why(e)}`));
    return probe;
  };

  // the accounts of one host that need a beat: the rotation's and its fallback's that it has and reads no usage of
  const beatAt = async (c: Config, name: string, key: string, port: PaseoPort): Promise<void> => {
    if (!port.heartbeat || !port.usage) return;

    const [usage, have, bases, chats] = await Promise.all([port.usage(), port.providers?.() ?? null, port.providerBases?.() ?? Promise.resolve<Record<string, string>>({}), port.agents("all")]);
    const w = probeWord(c);
    const ids = [...new Set([...(c.rotation?.accounts ?? []), ...(c.rotation?.fallback ?? [])])]
      .filter((id) => !usage.some((u) => u.id === id) && (!have || have.includes(id)));
    const list: Probe[] = [];
    for (const id of ids) {
      const base = bases[id] ?? id;
      const cheap = w.cheap[base];
      if (!cheap) { sayOnce(`accounts: ${id} on ${name}: no cheap model for ${base} in "probe": no heartbeat`); continue; }
      const p = await one(port, name, id, chats, w, cheap);
      if (p) list.push(p);
    }
    if (list.length) o.probes?.(key, list);
  };

  const read = (): Config | null => {
    try { return typeof o.cfg === "function" ? o.cfg() : o.cfg; } catch (e) { o.say?.(`accounts: heartbeat: ${why(e)}`); return null; }
  };
  let busy: Promise<void> | null = null;
  const beatOnce = async (): Promise<void> => {
    const c = read();
    if (!c?.rotation) return;
    const { ports, close } = await o.ports();
    try {
      for (const p of ports) {
        if ("error" in p) continue;
        try { await beatAt(c, p.name, p.id ?? p.name, p.port); } catch (e) { o.say?.(`accounts: heartbeat on ${p.name}: ${why(e)}`); }
      }
    } finally { await close().catch(() => {}); }
  };
  const beat = (): Promise<void> => (busy ??= beatOnce().catch((e: unknown) => { o.say?.(`accounts: heartbeat: ${why(e)}`); }).finally(() => { busy = null; }));

  // the beat's pace is read once at the start: a new pace waits for a restart
  const first = read();
  const every = o.everyMs ?? (first ? probeWord(first).beatMs : 270_000);
  let timer: ReturnType<typeof setInterval> | undefined;
  if (every > 0) {
    const t: any = setInterval(() => { void beat(); }, every);
    t.unref?.();
    timer = t;
  }
  return { beat, close: () => clearInterval(timer) };
}
