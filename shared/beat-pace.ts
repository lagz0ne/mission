// How often the heartbeat (server/heartbeat.ts) asks an account, and how long its word holds: the keepers and mission
// start read the same times.

/** How long a heartbeat that failed puts its account out, from that beat (its next beats may say otherwise). */
export const PROBE_OUT_MS = 10 * 60_000;
/** How often an account whose login is refused is beaten, once it has been for BEAT_QUICK_MS. */
export const BEAT_SLOW_MS = 60 * 60_000, BEAT_QUICK_MS = 15 * 60_000;
/** How long the heartbeat that failed puts its account out: until the next one can say otherwise. refused: its login was. */
export const beatOutMs = (refused: boolean): number => (refused ? BEAT_SLOW_MS : 0) + PROBE_OUT_MS;
