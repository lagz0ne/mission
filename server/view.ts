// What the tab shows: the board of a project and the road of one of its missions, in the text the commands print.
// So the tab, the command line and the report of a lead never differ. It only reads.
import { statSync } from "node:fs";
import { join } from "node:path";
import { type Deps, runCli } from "./core/cli.ts";
import { globLedgers } from "./core/ctx.ts";
import { collate } from "./core/jq.ts";
import type { PaseoPort } from "./core/port.ts";
import { projectOf } from "./scope.ts";

export interface ViewInput { cwd?: string; project?: string; mission?: string }
export interface View { projects: string[]; project: string | null; board: string; note: string; missions: string[]; mission: string | null; road: string }

/** The missions of these projects that have a ledger, as <project>/<slug>: the ledger written last comes first. */
function missionsOf(ledgerDir: string, projects: string[]): string[] {
  const rows: { key: string; at: number }[] = [];
  for (const p of projects) for (const s of globLedgers(join(ledgerDir, p))) {
    if (s === "reporter") continue;
    let at = 0;
    try { at = statSync(join(ledgerDir, p, s + ".jsonl")).mtimeMs; } catch { /* gone in this moment */ }
    rows.push({ key: `${p}/${s}`, at });
  }
  return rows.sort((a, b) => b.at - a.at || collate(a.key, b.key)).map((r) => r.key);
}

/** A port that gives up after a time: each open tab asks again every few seconds, on the one thread of the plugin, so
 *  a daemon that is slow must cost a board with no leads, not a pile of calls that wait. */
function capped(open: () => Promise<PaseoPort>, ms: number): () => Promise<PaseoPort> {
  const late = <T>(p: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`Paseo gave no answer in ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer));
  };
  return async () => {
    const port = await late(open()), out: Record<string, unknown> = {};
    for (const k of Object.keys(port) as (keyof PaseoPort)[]) out[k] = (...a: unknown[]) => late((port[k] as (...x: unknown[]) => Promise<unknown>)(...a));
    return out as unknown as PaseoPort;
  };
}

export async function view(input: ViewInput, deps: Pick<Deps, "cfg" | "paseo" | "now"> & { /** how long Paseo may take, in ms */ wait?: number }): Promise<View> {
  const { cfg } = deps, projects = Object.keys(cfg.projects);
  // a picked project must be one of the config file; with no pick, the folder of the workspace names it; "" is all
  const project = input.project === "" ? null
    : input.project !== undefined && Object.hasOwn(cfg.projects, input.project) ? input.project : projectOf(cfg, input.cwd ?? "");
  const missions = missionsOf(cfg.ledgerDir, project === null ? projects : [project]);
  // a picked mission must be one of the list: the name comes from the app, and it becomes the name of a file
  const mission = input.mission !== undefined && missions.includes(input.mission) ? input.mission : missions[0] ?? null;
  const paseo = capped(deps.paseo, deps.wait ?? 3000);
  const run = async (argv: string[]): Promise<{ out: string; err: string }> => {
    try {
      const r = await runCli(argv, { cfg, now: deps.now, paseo, check: async () => { throw new Error("the tab runs no check"); } });
      return { out: r.stdout, err: r.stderr };
    } catch (err) { return { out: "", err: `mission: ${(err as Error).message}\n` }; }
  };
  const [board, road] = await Promise.all([run(project === null ? ["board"] : ["board", project]), mission === null ? { out: "", err: "" } : run(["road", mission])]);
  return { projects, project, board: board.out, note: board.err, missions, mission, road: road.out || road.err };
}
