// A golden world's owner file (golden-tmp): /tmp/mgolden-XXXXXX.owner, beside the world and out of any run dir, says
// the world is a mission test run's. The test preload (scripts/test-tmp.preload.ts) and a record script (test/world.ts)
// write it when they make a world; the preload's sweep removes an old world only through it, and the owner file last.
import { existsSync, rmSync, writeFileSync } from "node:fs";

/** the text of an owner file */
export const OWNED = "a golden world of a mission test run (scripts/test-tmp.preload.ts)\n";
/** says this world is ours, for a later sweep if this process never cleans up (SIGKILL, or a signal to a record script) */
export const owned = (w: string): void => writeFileSync(w + ".owner", OWNED);
/** removes a golden world, its lock and guard; its owner file only when all three are gone, so a sweep can try again */
export const drop = (w: string): void => {
  const parts = [w, w + ".lock", w + ".lock.guard"];
  for (const q of parts) try { rmSync(q, { recursive: true, force: true }); } catch { /* the next sweep */ }
  if (parts.every((q) => !existsSync(q))) try { rmSync(w + ".owner", { force: true }); } catch { /* the next sweep */ }
};
