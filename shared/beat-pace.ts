// How often the heartbeat (server/heartbeat.ts) asks an account, and how long its word holds: the keepers and mission
// start read the same times.

/** How long a heartbeat that failed puts its account out, from that beat (its next beats may say otherwise). */
export const PROBE_OUT_MS = 10 * 60_000;
/** How often an account whose login is refused is beaten, once it has been for BEAT_QUICK_MS. */
export const BEAT_SLOW_MS = 60 * 60_000, BEAT_QUICK_MS = 15 * 60_000;
/** One refused for this long, with no turn there that worked, is beaten once a day: it stays out, and a new sign-in is noticed. */
export const REFUSED_WEEK_MS = 7 * 24 * 60 * 60_000, BEAT_DAY_MS = 24 * 60 * 60_000;
/** How long after its last one an account whose login is refused for so long gets its next heartbeat; 0: at each beat. */
export const beatEvery = (refusedFor: number): number => (refusedFor >= REFUSED_WEEK_MS ? BEAT_DAY_MS : refusedFor >= BEAT_QUICK_MS ? BEAT_SLOW_MS : 0);
/** How long the heartbeat that failed puts its account out: until the next one can say otherwise. refused: its login was. */
export const beatOutMs = (refused: boolean): number => (refused ? BEAT_SLOW_MS : 0) + PROBE_OUT_MS;
