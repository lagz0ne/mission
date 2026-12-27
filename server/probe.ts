// The probe (mission/app eng-probe; the human 12-20: "probe feature for providers and account, with ones that come with
// verifiable sub, use api to validity"): can each account be used now? A daemon reads the usage of an account signed in
// with a subscription (Paseo's listProviderUsage asks the provider's API); the rotation keeper does that read each minute
// anyway, so the probe makes no new call. "available": ok; any other status: not ok, with the daemon's words (a token
// that expired waits on a human to sign in again). An account the daemon says nothing of (a sign-in by long-term token:
// Paseo shows no usage for it) is not known yet: it waits on a heartbeat session. One of a kind that no heartbeat asks (no cheap
// model for it: server/heartbeat.ts) says that nothing checks it.
import type { PortUsage } from "mission-core/types.ts";

import { BEAT_DAY_MS, PROBE_OUT_MS } from "../shared/beat-pace.ts";
import { tells } from "../shared/model-window.ts";

/** One account's probe on one host. ok: it can be used; null: not known (it waits on a heartbeat, or nothing checks it). why: the daemon's
 *  words when not ok. by: what proved it. at: when (ms). until: how long a failed heartbeat holds, where its next one is a
 *  day off. */
export interface Probe { id: string; host: string; by: "usage" | "heartbeat"; ok: boolean | null; why: string; at: number; until?: number }

/** Why an account with no usage read is not known yet. */
export const NO_READ = "no usage read: waits on a heartbeat";
/** The same, of one that no heartbeat asks. */
export const NO_CHECK = "no usage read, and no cheap model for its kind: nothing checks it";

/**
 * The probes of one look at a host: each account whose usage its daemon read, then each of ids (the rotation's and its
 * fallback's) that the host has (have; null: all) but said nothing of (or not how much of it is used: tells). beaten: does a heartbeat ask it. A usage read that failed
 * says nothing: no probes.
 */
export function probesOf(host: string, usage: PortUsage[] | null, ids: string[], have: string[] | null, at: number, beaten: (id: string) => boolean = () => true): Probe[] {
  if (!usage) return [];

  const quiet = [...new Set(ids)].filter((id) => !usage.some((u) => u.id === id && tells(u, at)) && (!have || have.includes(id)));
  const read = usage.filter((u) => !quiet.includes(u.id)).map((u): Probe => (u.status === "available"
    ? { id: u.id, host, by: "usage", ok: true, why: "", at }
    : { id: u.id, host, by: "usage", ok: false, why: u.error || u.status, at }));
  return [...read, ...quiet.map((id): Probe => ({ id, host, by: "heartbeat", ok: null, why: beaten(id) ? NO_READ : NO_CHECK, at }))];
}

/** A probe as a file kept it: one that does not read is left out. */
export function probesRead(v: unknown): Probe[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((p: unknown): Probe[] => {
    if (!p || typeof p !== "object") return [];
    const id = Reflect.get(p, "id"), host = Reflect.get(p, "host"), by = Reflect.get(p, "by"), ok = Reflect.get(p, "ok"), why = Reflect.get(p, "why"), at = Reflect.get(p, "at");
    if (typeof id !== "string" || typeof host !== "string" || (by !== "usage" && by !== "heartbeat") || typeof why !== "string" || typeof at !== "number") return [];
    return typeof ok === "boolean" || ok === null ? [{ id, host, by, ok, why, at }] : [];
  });
}

/**
 * What a host's probes are made of: its last usage read (every account it has, a token account as a wait; null before
 * the first read) and the heartbeats' last word on each account. Kept apart, so neither has to guess the other's order.
 */
export interface HostProbes { read: Probe[] | null; beats: Probe[] }

/** A host's probes to show: the usage read's word on each account, a wait taking the heartbeat's word when it has one;
 *  before the first read, the heartbeats' alone. An account the read left out is not shown. refused: the accounts whose
 *  login is refused: one that reads its usage all the same shows its heartbeat, as only a turn tells of the login. */
export function shownProbes(h: HostProbes, refused: readonly string[] = []): Probe[] {
  if (!h.read) return h.beats;
  return h.read.map((p) => ((p.ok === null && p.by === "heartbeat") || (p.ok === true && refused.includes(p.id)) ? h.beats.find((b) => b.id === p.id) ?? p : p));
}

/** A host after its heartbeats: each account's newest turn stays (a restart that reads an older turn changes nothing). */
export function withBeats(h: HostProbes, list: readonly Probe[]): HostProbes {
  const beats = new Map(h.beats.map((b) => [b.id, b]));
  for (const p of list) {
    const old = beats.get(p.id);
    if (!old || p.at > old.at) beats.set(p.id, p);
  }
  return { read: h.read, beats: [...beats.values()] };
}

/** A host as a file kept it; one that does not read starts empty. */
export function hostRead(v: unknown): HostProbes {
  // a host as P1 kept it (one list): that list was its usage read
  if (Array.isArray(v)) return { read: probesRead(v), beats: [] };
  if (!v || typeof v !== "object") return { read: null, beats: [] };
  const read = Reflect.get(v, "read");
  return { read: Array.isArray(read) ? probesRead(read) : null, beats: probesRead(Reflect.get(v, "beats")) };
}

/** A host after a usage read: the read is its word now, and only the heartbeats of the accounts it says wait stay (one
 *  that left, or reads its usage now, takes no old heartbeat with it if it comes back), and of those that are refused. */
export function withRead(h: HostProbes, read: Probe[], refused: readonly string[] = []): HostProbes {
  const waits = new Set(read.filter((p) => p.ok === null && p.by === "heartbeat").map((p) => p.id));
  return { read, beats: h.beats.filter((b) => waits.has(b.id) || refused.includes(b.id)) };
}

/** The probes of each host, by its id, as the keepers read and write them. kept: as they were at the last write; refused:
 *  the accounts of a host whose login is refused now (server/account-memory.ts); long: those of them that are asked once a
 *  day only. */
export function probeBook(kept: Record<string, HostProbes>, refused: (host: string) => readonly string[], write: (all: Record<string, HostProbes & { shown: Probe[] }>) => void, long: (host: string) => readonly string[] = () => []) {
  const all = { ...kept };
  const shown = (host: string): Probe[] => shownProbes(all[host] ?? { read: null, beats: [] }, refused(host))
    .map((p) => (p.by === "heartbeat" && p.ok === false && long(host).includes(p.id) ? { ...p, until: p.at + BEAT_DAY_MS + PROBE_OUT_MS } : p));
  const beats = (host: string, ok: boolean): Probe[] => shown(host).filter((p) => p.by === "heartbeat" && p.ok === ok);
  return {
    shown,
    /** a usage read names every account of the host (whole); a heartbeat only its own */
    put: (host: string, list: Probe[], whole: boolean): void => {
      const was = all[host] ?? { read: null, beats: [] };
      all[host] = whole ? withRead(was, list, refused(host)) : withBeats(was, list);
      write(Object.fromEntries(Object.entries(all).map(([h, p]) => [h, { ...p, shown: shown(h) }])));
    },
    /** the accounts whose heartbeat failed, and those whose heartbeat was answered */
    outs: (host: string): { id: string; at: number; why: string }[] => beats(host, false).map((p) => ({ id: p.id, at: p.at, why: p.why })),
    beats: (host: string): { id: string; at: number }[] => beats(host, true).map((p) => ({ id: p.id, at: p.at })),
  };
}
