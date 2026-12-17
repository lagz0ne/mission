// Only commands submitted by the local lead can run. Home identifies the stored command by digest.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CheckRun } from "mission-core/types.ts";
import { runCheckProcess } from "./core/check.ts";

async function digest(path: string) {
  try {
    if (!statSync(path).isFile()) return null;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
  } catch { return null; }
}

type Context = { cwd: string; env: NodeJS.ProcessEnv; commands: Map<string, string> };
export function pluginChecks() {
  const leads = new Map<string, Context>();
  function bind(agent: string, cwd: string, env: NodeJS.ProcessEnv) {
    const old = leads.get(agent);
    leads.set(agent, { cwd, env, commands: old && old.cwd === cwd ? old.commands : new Map() });
  }
  function forCall(agent: string, tool: string, input: Record<string, unknown>) {
    const here = leads.get(agent);
    if (!here || typeof input.mission !== "string" || typeof input.stream !== "string") return;
    const key = JSON.stringify([input.mission, input.stream]);
    const cmd = tool === "mission_open" ? input.check : tool === "mission_close" ? here.commands.get(key) : undefined;
    if (typeof cmd !== "string" || !cmd) return;
    return async (seconds: string, sha?: string): Promise<CheckRun> => {
      if (leads.get(agent) !== here || (sha && createHash("sha256").update(cmd).digest("hex") !== sha)) throw new Error("mission: check mismatch");
      const dir = mkdtempSync(join(tmpdir(), "mission-check-"));
      try {
        const marker = join(dir, "not-run");
        const r = await runCheckProcess(here.cwd, cmd, seconds, { ...here.env, MISSION_IN_CHECK: "1", MISSION_NOT_RUN: marker, PASEO_AGENT_ID: agent });
        if (existsSync(marker)) return { ...r, notRun: "mission: the check lost contact with home" };
        if (tool === "mission_open") here.commands.set(key, cmd);
        const file = r.out.split("\n").findLast(line => /^evidence: ./.test(line))?.slice(10);
        if (!file) return r;
        const path = resolve(here.cwd, file.replace(/^~(?=\/|$)/, here.env.HOME || homedir()));
        return { ...r, evidence: { path, sha256: await digest(path) } };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    };
  }
  return { bind, forCall, archive(agent: string) { leads.delete(agent); } };
}
