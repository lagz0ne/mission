import { host } from "@repo/src/mission/deps.ts";
import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { boardApi } from "./contract";

// A mission's page and its worktree, for its progress panel. The page is `docs/missions/<slug>.md` where the mission
// works: in its worktree while it has one (as `mission start` reads it), else in its project's folder. The projects
// and the ones whose missions get worktrees come from the mission config file, read on each call as `mission` reads
// it, so a change to the config needs no restart.

/** The env the server runs with: where the config file is (MISSION_CONFIG, XDG_CONFIG_HOME, HOME). */
const env = tag<Record<string, string | undefined>>({ label: "page.env" });

/** The folder of the ledgers the board reads: one folder per project, one `<slug>.jsonl` per mission. */
const ledgers = tag<string>({ label: "page.ledgers" });

/** A page longer than this is cut: the panel shows its start, the file keeps the rest. */
const pageMax = 60_000;

/** The parts of the config file the page reads; any other shape counts as none. */
const configFile = z.object({
  projects: z.catch(z.record(z.string(), z.string()), {}),
  worktrees: z.catch(z.union([z.array(z.string()), z.record(z.string(), z.unknown())]), []),
});

/** A ledger line that may name a worktree: a step of the whole mission. */
const stepLine = z.object({ kind: z.literal("step"), stream: z.literal("-"), text: z.string() });

/**
 * The config file: each project's folder ("~" for the home folder) and the projects with worktrees (a list of names,
 * or { <project>: { "setup": ... } } with false for off).
 */
export const whereOf = operation({
  label: "page.where",
  depends: { env, host: host.required },
  run: ({ env, host }) => {
    const home = env.HOME ?? "";
    const file =
      env.MISSION_CONFIG || `${env.XDG_CONFIG_HOME || `${home}/.config`}/mission/config.json`;
    const text = host.get().read(file) ?? "{}";

    let raw: unknown = {};
    try {
      raw = JSON.parse(text);
    } catch {
      raw = {};
    }

    const got = configFile.safeParse(raw);
    const cfg = got.success ? got.data : { projects: {}, worktrees: [] };
    const projects = Object.fromEntries(
      Object.entries(cfg.projects).map(([name, dir]) => [name, dir.replace(/^~(?=\/|$)/, home)]),
    );
    const worktrees = Array.isArray(cfg.worktrees)
      ? cfg.worktrees.filter((name) => name !== "")
      : Object.entries(cfg.worktrees).flatMap(([name, on]) => (on === false ? [] : [name]));
    return { projects, worktrees };
  },
});

/** The text of a ledger line that is a step of the whole mission and names a worktree; "" for any other line. */
export const stepText = operation({
  label: "page.stepText",
  run: (_, { input }: { input: string }) => {
    if (!input.includes('"worktree')) return "";

    let raw: unknown = null;
    try {
      raw = JSON.parse(input);
    } catch {
      return "";
    }

    const line = stepLine.safeParse(raw);
    return line.success ? line.data.text : "";
  },
});

/**
 * "worktree: <dir> on <branch>" (the mission works there) or "worktree made: <dir> on <branch>; ..." (for its next
 * lead), as ctx.worktreeOf and worktreeMade read them.
 */
const named = /^worktree(?<made> made)?: (?<dir>.+) on (?<branch>\S+)(?:; .*)?$/;

/** One ledger line as a worktree step: gone, in or made; null for any other line. */
export const worktreeStep = operation({
  label: "page.step",
  depends: { stepText },
  run: ({ stepText }, { input }: { input: string }) => {
    const text = stepText.run({ input });
    if (text.startsWith("worktree gone: ")) return { state: "none", dir: "", branch: "" } as const;

    const hit = named.exec(text)?.groups;
    if (!hit) return null;

    const state = hit.made === undefined ? "in" : "made";
    return { state, dir: hit.dir ?? "", branch: hit.branch ?? "" } as const;
  },
});

/** The worktree of a mission: the last step that names one, unless its folder is gone; none without a step. */
export const worktreeIn = operation({
  label: "page.worktree",
  depends: { ledgers, host: host.required, worktreeStep },
  run: (
    { ledgers, host, worktreeStep },
    { input }: { input: { project: string; slug: string } },
  ) => {
    const file = `${ledgers}/${input.project}/${input.slug}.jsonl`;
    const none = { state: "none", dir: "", branch: "" } as const;
    const disk = host.get();
    if (!disk.exists(file)) return none;

    for (const line of disk.linesFromEnd(file)) {
      const step = worktreeStep.run({ input: line });
      if (step !== null) return step.state === "none" || disk.exists(step.dir) ? step : none;
    }
    return none;
  },
});

/** A mission's page where it works, and its worktree ("off" when its project has none in the config). */
export const pageOf = operation({
  label: "page.read",
  input: boardApi["mission.page"].input,
  depends: { host: host.required, whereOf, worktreeIn },
  run: ({ host, whereOf, worktreeIn }, { input }) => {
    const where = whereOf.run();
    const folder = where.projects[input.project] ?? "";
    const on = where.worktrees.includes(input.project) && input.slug !== "reporter";
    const wt = on ? worktreeIn.run({ input }) : ({ state: "off", dir: "", branch: "" } as const);

    const path = `docs/missions/${input.slug}.md`;
    const text =
      folder === "" ? null : host.get().read(`${wt.state === "in" ? wt.dir : folder}/${path}`);
    return { page: (text ?? "").slice(0, pageMax), path, worktree: wt.state, branch: wt.branch };
  },
});

/**
 * The page on the server. The cmd gives the env, the ledgers and the host of the mission tools, and fills the board's
 * call: `board.api({ implement: { "mission.page": missionPage.read } })`.
 */
export const missionPage = capsule({
  label: "page",
  config: { env: env.required, ledgers: ledgers.required, host: host.required },
  exports: { read: pageOf },
});
