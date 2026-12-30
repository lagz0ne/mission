// Used by the operator's services and by the builder's launcher. Each side installs its own copy.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";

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
