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
