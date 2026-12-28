// What the guard of a Pi doer (server/pi-guard.ts) has from Mission: whether Mission started this doer, and the mission tools. The guard brings the
// tools itself, by "mission mcp" of its own release, outside the box: so they are there also when the Paseo of the doer has no Mission plugin.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startedOn } from "../shared/doer-on.ts";
import { TOOLS } from "../shared/lead-tools.ts";
import { launchStore } from "./core/launch-store.ts";

/** Is this agent a doer that Mission started on this provider? works: it has its place, so it may ask its model, looked up again at each call; not
 *  works: it had one, and its chat may be read. Anyone else is refused, and so is everybody when a list or the ledger does not read. */
export function doerOf(dir: string, id: string, provider: string): { key: string; works: () => boolean } {
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) throw new Error("no doer: Paseo names no agent");
  const missions = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => {
    const names = readdirSync(join(dir, d.name)).flatMap((f) => /^\.(.+)\.(?:crew|first-doer)$/.exec(f)?.[1] ?? /^([^.].*)\.jsonl$/.exec(f)?.[1] ?? []);
    return [...new Set(names)].map((s) => ({ p: d.name, s }));
  });
  const has = (m: { p: string; s: string }): boolean => startedOn(launchStore, dir, m).some((x) => x.id === id && x.on === provider);
  let fault: unknown;
  for (const m of missions) try { if (has(m)) return { key: `${m.p}/${m.s}`, works: () => { try { return has(m); } catch { return false; } } }; } catch (e) { fault ??= e; }
  if (fault !== undefined) throw new Error(`no doer that is known: ${fault instanceof Error ? fault.message : String(fault)}`);
  // stopped, or handed over: the ledger still has its start
  const start = `decided: doer ${id} start: model ${provider}/`;
  for (const m of missions) { const f = join(dir, m.p, m.s + ".jsonl"); if (existsSync(f) && readFileSync(f, "utf8").includes(`"text":"${start}`)) return { key: `${m.p}/${m.s}`, works: () => false }; }
  throw new Error("no doer: Mission did not start this agent here");
}

/** The tools of a doer: its road, its streams, its notes. The rest is the lead's or the reviewer's. */
export const DOER_TOOLS: readonly string[] = ["road", "leg", "open", "log", "close", "note", "rules"];
/** What "mission mcp" gets of the guard's own environment: no key, and not where they lie. */
const PASSED = ["HOME", "PATH", "USER", "LANG", "TZ", "XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "PASEO_HOME", "MISSION_CONFIG", "PASEO_AGENT_ID"];

/** The mission tools for Pi, each a call of one "mission mcp" that starts with the first and ends with the session. ledgerDir: where the guard found its doer. */
export function missionTools(program: string, env: NodeJS.ProcessEnv, provider: string, ledgerDir: string, start: typeof spawn = spawn): { tools: { name: string; label: string; description: string; parameters: object; execute(id: string, input: unknown, signal?: AbortSignal): Promise<any> }[]; end: () => void } {
  let child: ChildProcess | null = null, last = 0, over = false;
  const waits = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  const open = (): ChildProcess => {
    if (over) throw new Error("the session is over");
    if (child) return child;
    // "/": no file of the worktree is read by it, such as a .env
    const c = start(program, ["mcp"], { cwd: "/", env: { ...Object.fromEntries(PASSED.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]]))), PWD: "/", MISSION_DOER_BOX: provider, MISSION_LEDGER_DIR: resolve(ledgerDir) }, stdio: ["pipe", "pipe", "ignore"] });
    let had = "";
    const gone = (why: string) => (): void => { if (child !== c) return; child = null; for (const [id, w] of waits) { waits.delete(id); w.no(new Error(why)); } };
    c.on("error", gone("mission mcp does not start")); c.on("close", gone("mission mcp ended")); c.stdin!.on("error", () => { /* close says it */ });
    c.stdout!.setEncoding("utf8").on("data", (d: string) => {
      const lines = (had + d).split("\n");
      had = lines.pop()!;
      for (const l of lines) { let m: any; try { m = JSON.parse(l); } catch { continue; } const w = waits.get(m?.id); waits.delete(m?.id); if (w) m.error ? w.no(new Error(String(m.error.message))) : w.ok(m.result); }
    });
    return (child = c);
  };
  const call = (name: string, input: unknown, signal?: AbortSignal): Promise<any> => new Promise((ok, no) => {
    if (signal?.aborted) return no(new Error("cancelled"));
    const id = ++last, c = open(), say = (m: object): void => { c.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); };
    const stop = (): void => { say({ method: "notifications/cancelled", params: { requestId: id } }); waits.delete(id); no(new Error("cancelled")); };
    waits.set(id, { ok: (v) => { signal?.removeEventListener("abort", stop); ok(v); }, no });
    signal?.addEventListener("abort", stop, { once: true });
    say({ id, method: "tools/call", params: { name, arguments: input } });
  });
  return {
    tools: TOOLS.filter((t) => DOER_TOOLS.includes(t.name)).map((t) => ({ name: "mission_" + t.name, label: "mission " + t.name, description: t.description, parameters: { type: "object", properties: t.props, required: t.required },
      execute: async (_id, input, signal) => {
        const r = await call(t.name, input, signal), text = (r?.content ?? []).map((c: any) => String(c?.text ?? "")).join("\n");
        if (r?.isError) throw new Error(text);
        return { content: [{ type: "text", text }], details: undefined };
      } })),
    end: () => { over = true; child?.kill("SIGTERM"); },
  };
}
