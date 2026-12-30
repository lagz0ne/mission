// Used by the operator's services and by the builder's launcher. Each side installs its own copy.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const LAYER = 18316,
  PROXY = 18317;
const name = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
export function valid(s: string) {
  if (typeof s !== "string" || !name.test(s)) throw Error("Invalid name.");
  return s;
}
export const random = () => randomBytes(32).toString("hex");
export function privateDir(d: string) {
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
}
export function save(path: string, value: string) {
  const tmp = path + "." + random();
  writeFileSync(tmp, value, { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
}
/** One command at a time changes the files of this folder. The work is short and never waits: no network, no input. */
export async function locked<T>(d: string, work: () => T, seconds = 10): Promise<T> {
  const file = openSync(join(d, "lock"), "a", 0o600);
  try {
    // flock locks the open file, so the lock stays ours after it exits, until we close the file or die.
    const flock = Bun.which("flock");
    if (!flock) throw Error("flock is missing. Install util-linux and put flock on the PATH of this account.");
    const child = Bun.spawn([flock, "-w", String(seconds), "3"], { stdio: ["ignore", "ignore", "ignore", file] });
    if ((await child.exited) !== 0) throw Error("Another command is still at work here. Try again.");
    return work();
  } finally {
    closeSync(file);
  }
}
export async function childProcess(binary: string, args: string[], env: Record<string, string>, cwd: string, quiet = false) {
  const io = quiet ? "ignore" : "inherit";
  const child = Bun.spawn([binary, ...args], { env, cwd, stdin: io, stdout: io, stderr: io });
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.once(sig, () => {
      stopping = true;
      child.kill(sig);
    });
  const status = await child.exited;
  return stopping ? null : status;
}
/** Only short messages of our own reach a terminal or a journal. */
export const explain = (e: unknown, otherwise: string) =>
  e instanceof Error && !e.message.includes("\n") && !e.message.includes("{") && e.name === "Error" ? e.message : otherwise;
