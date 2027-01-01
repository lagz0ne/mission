import { spawn } from "node:child_process";

/** Runs a program with its arguments and no shell, in "/": nothing of the caller's folder is loaded by it. code null: it did
 *  not run, or ran longer than ms. */
export const runProgram = (argv: string[], ms: number): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const [file = "", ...args] = argv;
  let out = "", err = "", late = false;
  let child: ReturnType<typeof spawn>;
  try { child = spawn(file, args, { cwd: "/", stdio: ["ignore", "pipe", "pipe"] }); } catch { done({ code: null, out, err }); return; }
  const timer = setTimeout(() => { late = true; child.kill("SIGKILL"); child.stdout?.destroy(); child.stderr?.destroy(); done({ code: null, out, err }); }, ms);
  child.stdout?.on("data", (b: Buffer) => { if (out.length < 65_536) out += b.toString("utf8"); });
  child.stderr?.on("data", (b: Buffer) => { if (err.length < 65_536) err += b.toString("utf8"); });
  child.on("error", () => { clearTimeout(timer); done({ code: null, out, err }); });
  child.on("close", (code) => { clearTimeout(timer); done({ code: late ? null : code, out, err }); });
});
