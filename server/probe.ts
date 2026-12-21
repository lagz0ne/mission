// The probe (mission/app eng-probe; the human 12-20: "probe feature for providers and account, with ones that come with
// verifiable sub, use api to validity"): can each account be used now? A daemon reads the usage of an account signed in
// with a subscription (Paseo's listProviderUsage asks the provider's API); the rotation keeper does that read each minute
// anyway, so the probe makes no new call. "available": ok; any other status: not ok, with the daemon's words (a token
// that expired waits on a human to sign in again). An account the daemon says nothing of (a sign-in by long-term token:
// Paseo shows no usage for it) is not known yet: it waits on a heartbeat session.
import type { PortUsage } from "mission-core/types.ts";

/** One account's probe on one host. ok: it can be used; null: not known yet (it waits on a heartbeat). why: the daemon's
 *  words when not ok. by: what proved it. at: when (ms). */
export interface Probe { id: string; host: string; by: "usage" | "heartbeat"; ok: boolean | null; why: string; at: number }

/** Why an account with no usage read is not known yet. */
export const NO_READ = "no usage read: waits on a heartbeat";

/**
 * The probes of one look at a host: each account whose usage its daemon read, then each of ids (the rotation's and its
 * fallback's) that the host has (have; null: all) but said nothing of. A usage read that failed says nothing: no probes.
 */
export function probesOf(host: string, usage: PortUsage[] | null, ids: string[], have: string[] | null, at: number): Probe[] {
  if (!usage) return [];

  const read = usage.map((u): Probe => (u.status === "available"
    ? { id: u.id, host, by: "usage", ok: true, why: "", at }
    : { id: u.id, host, by: "usage", ok: false, why: u.error || u.status, at }));
  const quiet = [...new Set(ids)].filter((id) => !usage.some((u) => u.id === id) && (!have || have.includes(id)));
  return [...read, ...quiet.map((id): Probe => ({ id, host, by: "heartbeat", ok: null, why: NO_READ, at }))];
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
 * A host's probes after new ones. whole: the list of a usage read, which names every account the host has now: one it
 * leaves out goes, and its "waits on a heartbeat" keeps the heartbeat's last word. Not whole: a heartbeat's, which
 * says only its own accounts, and never over a word that is as new or newer (a usage read that came while it ran, or a
 * kept heartbeat after a restart).
 */
export function mergeProbes(kept: readonly Probe[], list: readonly Probe[], whole: boolean): Probe[] {
  const was = new Map(kept.map((p) => [p.id, p]));
  const next = new Map(whole ? [] : was);
  for (const p of list) {
    const old = was.get(p.id);
    // a heartbeat names no account a usage read of the host left out (taken off the rotation meanwhile); before the
    // host's first read it counts
    if (!whole && !old && kept.length > 0) continue;
    // nor a turn as old as the word it meets or older: a usage read's, its wait's (the read that found no usage), or a
    // kept heartbeat's after a restart
    if (!whole && old && p.at <= old.at) continue;
    // a wait meets a heartbeat's word or an older wait: that one stays, with its time (a wait made new each minute
    // would make every turn look old)
    next.set(p.id, p.ok === null && old?.by === "heartbeat" ? old : p);
  }
  return [...next.values()];
}
