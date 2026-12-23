// The locks the bash CLI takes with flock, on the same files, so the bash CLI and this core keep out of each other.
import { spawn } from "node:child_process";
import { mkdirSync, rmdirSync, statSync } from "node:fs";

/** Takes the lock on file f: wait 0 is flock -n, else flock -w <wait>; shared: flock -s. busy() runs when another holds it.
 *  Gives the function that lets go. */
export async function flock(f: string, wait: number, busy: () => never, shared = false): Promise<() => Promise<void>> {
  const lock = await tryFlock(f, wait, shared);
  return lock === "busy" ? busy() : lock;
}

export async function tryFlock(f: string, wait: number, shared = false): Promise<(() => Promise<void>) | "busy"> {
  const got = await new Promise<(() => Promise<void>) | "busy" | "no flock">((done) => {
    // the child holds the lock while its stdin is open; it lets go when this process ends, however it ends
    const ch = spawn("flock", [...(shared ? ["-s"] : []), ...(wait > 0 ? ["-w", String(wait)] : ["-n"]), f, "sh", "-c", "echo ok; read x"], { stdio: ["pipe", "pipe", "ignore"] });
    ch.on("error", () => done("no flock"));
    // letting go is done only when the child is gone: the next lock in this process must find the file free
    ch.stdout.once("data", () => done(() => new Promise<void>((gone) => { if (ch.exitCode !== null || ch.signalCode !== null) return gone(); ch.once("close", () => gone()); ch.stdin.end(); })));
    ch.on("close", () => done("busy"));
  });
  if (got !== "no flock") return got;
  // a box with no flock: a folder is the lock; one older than 10 minutes was left behind
  const d = f + ".d";
  try { if (Date.now() - statSync(d).mtimeMs > 600_000) rmdirSync(d); } catch { /* none */ }
  // A concurrent open must wait for discovery even on machines without flock.
  const until = Date.now() + wait * 1000;
  for (;;) {
    try { mkdirSync(d); break; }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || Date.now() >= until) return "busy";
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  return async () => { try { rmdirSync(d); } catch { /* gone */ } };
}
