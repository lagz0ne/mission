// Runs a check of a stream the way the bash CLI does: in the project folder, under timeout, stdin closed,
// stderr joined to stdout. The exit code 124 means the time ran out.
import { spawn } from "node:child_process";

export function runCheckProcess(dir: string, cmd: string, seconds: string, env?: Record<string, string | undefined>): Promise<{ rc: number; out: string }> {
  return new Promise((resolve) => {
    const p = spawn("bash", ["-c", 'cd "$1" && timeout "$2" bash -c "$3" 2>&1 </dev/null', "mission", dir, String(seconds), cmd], { stdio: ["ignore", "pipe", "ignore"], ...(env ? { env } : {}) });
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("error", () => resolve({ rc: 127, out: "" }));
    p.on("close", (code) => resolve({ rc: code ?? 1, out: Buffer.concat(chunks).toString("utf8").replace(/\n+$/, "") }));
  });
}
