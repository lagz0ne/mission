import { configLock } from "@repo/shared/config-lock.ts";
import { doerOnlyFault, doerOnlyOf } from "@repo/shared/provider-mode.ts";
import { host } from "@repo/src/mission/deps.ts";
import { capsule, operation, type Operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { fsSyncModule } from "@/paseo/own.server";

import { boardApi } from "./contract";

// A mission's page and its worktree, for the end of its brief. The page is `docs/missions/<slug>.md` where the mission
// works: in its worktree while it has one (as `mission start` reads it), else in its project's folder. The projects
// and the ones whose missions get worktrees come from the mission config file, read on each call as `mission` reads
// it, so a change to the config needs no restart.

/** The env the server runs with: where the config file is (MISSION_CONFIG, XDG_CONFIG_HOME, HOME). */
export const env = tag<Record<string, string | undefined>>({ label: "page.env" });

/** The folder of the ledgers the board reads: one folder per project, one `<slug>.jsonl` per mission. */
const ledgers = tag<string>({ label: "page.ledgers" });

/** A page longer than this is cut: the brief shows its start, the file keeps the rest. */
const pageMax = 60_000;

/** The parts of the config file the page reads; any other shape counts as none. */
const configFile = z.object({
  projects: z.catch(z.record(z.string(), z.string()), {}),
  worktrees: z.catch(z.union([z.array(z.string()), z.record(z.string(), z.unknown())]), []),
});

/** A ledger line that may name a worktree: a step of the whole mission. */
const stepLine = z.object({ kind: z.literal("step"), stream: z.literal("-"), text: z.string() });

/** A JSON object, as the config file's top is: any other value is no config. */
const object = z.record(z.string(), z.unknown());

/**
 * The config file, where `mission` reads it (MISSION_CONFIG, else XDG_CONFIG_HOME's or HOME's .config): its path, its
 * text (null when none reads), and what it holds ({} when there is no file; null when it is no JSON object, or is there
 * and does not read, so nothing writes over it).
 */
export const configOf = operation({
  label: "page.config",
  depends: { env, host: host.required },
  run: ({ env, host }) => {
    const home = env.HOME ?? "";
    const file =
      env.MISSION_CONFIG || `${env.XDG_CONFIG_HOME || `${home}/.config`}/mission/config.json`;
    const disk = host.get();
    const text = disk.read(file);

    let raw: unknown = null;
    try {
      raw = JSON.parse(text ?? (disk.exists(file) ? "" : "{}"));
    } catch {
      raw = null;
    }

    const got = object.safeParse(raw);
    return { file, home, text, raw: got.success ? got.data : null };
  },
});

/** The file a path names in the end, through its links, also when that file is not there yet; "" when they lead nowhere. */
const linkEnd = operation({
  label: "page.config.end",
  depends: { host: host.required, fs: fsSyncModule },
  run: async ({ host, fs }, { input: file }: { input: string }) => {
    let at = file;
    for (let links = 0; links < 40; links += 1) {
      const real = host.get().realpath(at);
      if (real) return real;

      try {
        const next = fs.readlinkSync(at);
        at = next.startsWith("/") ? next : `${at.slice(0, at.lastIndexOf("/"))}/${next}`;
      } catch {
        return at;
      }
    }
    return "";
  },
});

/** The words of the config file that name a provider for work, as a person says them. */
const workWords = {
  lead: "lead",
  doer: "default doer",
  reporter: "project manager",
  reviewer: "reviewer",
  rotation: "a rolling or fallback account",
} as const;

/**
 * A provider that the config keeps for doers only (its "doerOnly") and still names for other work: `mission` reads no
 * such file, so one save could stop it. `why` says it of a save, `wrong` of the file as it is; null: none.
 */
export const doerOnlyWrong = operation({
  label: "page.config.doerOnly",
  run: (_, { input }: { input: unknown }) => {
    const got = object.safeParse(input);
    if (!got.success || !doerOnlyFault(got.data)) return null;

    const ids = Object.keys(doerOnlyOf(got.data.doerOnly).doerOnly ?? {});
    for (const [key, work] of Object.entries(workWords)) {
      const named = got.data[key];
      const id = ids.find((one) => doerOnlyFault({ doerOnly: { [one]: {} }, [key]: named }));
      if (id === undefined) continue;

      const name = id.charAt(0).toUpperCase() + id.slice(1);
      const why = `${name} is for doers only`;
      return { why, wrong: `The settings file names ${name} as ${work}. ${why}. Change it there.` };
    }
    return null;
  },
});

export const configBusy = { kind: "refused", why: "Somebody else is saving, try again" } as const;

/**
 * Puts a new text in the config file's place, in one step: it keeps its mode (0600 for a new one), and a link still
 * names it. "moved": the file is no longer what the change was made from (another program wrote it), so nothing is put.
 * "busy": another writer held the lock through the wait. "failed": the file could not be written.
 * Refused, with why: `mission` could not read the new text, as it names a provider for doers only (doerOnlyWrong).
 */
export const configPut = operation({
  label: "page.config.put",
  depends: { host: host.required, fs: fsSyncModule, linkEnd, doerOnlyWrong },
  run: async (
    { host, fs, linkEnd, doerOnlyWrong },
    {
      input: { file, was, text },
      random,
    }: Operation.Ctx<{ file: string; was: string | null; text: string }>,
  ) => {
    const disk = host.get();
    const real = await linkEnd.run({ input: file });
    if (!real) return "failed";

    const wrong = doerOnlyWrong.run({ input: JSON.parse(text) });
    if (wrong) return { kind: "refused", why: wrong.why } as const;

    const temp = `${real}.${random.uuid()}.tmp`;
    let free: (() => Promise<void>) | undefined;
    const write = async () => {
      fs.mkdirSync(real.slice(0, real.lastIndexOf("/")), { recursive: true });
      const lock = await disk.flock(configLock(real), 20);
      if (lock === "busy") return "busy" as const;
      free = lock;
      if ((await linkEnd.run({ input: file })) !== real) return "moved" as const;

      const mode = fs.existsSync(real) ? fs.statSync(real).mode & 0o777 : 0o600;
      fs.writeFileSync(temp, text, { mode: 0o600 });
      fs.chmodSync(temp, mode);

      // the last look, right before the one step: also catches a manual edit
      if (disk.read(file, true) !== was) return "moved" as const;

      fs.renameSync(temp, real);
      return "put" as const;
    };
    try {
      return await write();
    } catch {
      return "failed";
    } finally {
      await free?.();
      if (free) fs.rmSync(temp, { force: true });
    }
  },
});

/** What a change makes of the config: the whole of what it holds next, or why not. */
type ConfigMade =
  | { next: Record<string, unknown> }
  /** changed: the file says other words than the change was made from */
  | { why: string; changed?: true };

/**
 * Changes the config file: the change gets what the file holds and gives the whole of what it holds next, or why not
 * (then nothing is written). When another program writes the file in between, the change is made again from that.
 */
export const configChange = operation({
  label: "page.config.change",
  depends: { configOf, configPut },
  run: async (
    { configOf, configPut },
    { input: change }: { input: (raw: Record<string, unknown>) => ConfigMade },
  ) => {
    let file = "";
    for (let tries = 0; tries < 5; tries += 1) {
      const now = configOf.run();
      file = now.file;
      if (!now.raw) {
        return { kind: "refused", why: `${file} is no JSON object; it is left as it is` } as const;
      }

      const made = change(now.raw);
      if (!("next" in made)) return { kind: "refused", ...made } as const;

      const text = `${JSON.stringify(made.next, null, 2)}\n`;
      const put = await configPut.run({ input: { file, was: now.text, text } });
      if (put === "put") return { kind: "written" } as const;
      if (put === "busy") return { ...configBusy, plain: true } as const;
      // its words are for the person, with no path in them
      if (typeof put === "object") return { ...put, plain: true } as const;
      if (put === "failed") break;
    }
    return { kind: "refused", why: `Could not write ${file}` } as const;
  },
});

/**
 * The config file: each project's folder ("~" for the home folder) and the projects with worktrees (a list of names,
 * or { <project>: { "setup": ... } } with false for off).
 */
export const whereOf = operation({
  label: "page.where",
  depends: { configOf },
  run: ({ configOf }) => {
    const { home, raw } = configOf.run();
    const got = configFile.safeParse(raw ?? {});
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
 * The projects of the config file, by name, each with its folder; and the folder most of them sit in (the home
 * folder when none do), where a new project goes unless you say otherwise.
 */
export const projectsOf = operation({
  label: "page.projects",
  input: boardApi["projects.read"].input,
  depends: { whereOf, configOf, env },
  run: ({ whereOf, configOf, env }) => {
    const { projects } = whereOf.run();

    const dirs = Object.values(projects).map((dir) =>
      dir.slice(0, Math.max(dir.lastIndexOf("/"), 0)),
    );
    // the parent named most often; the first of a tie
    const counted = dirs.map((dir) => [dir, dirs.filter((one) => one === dir).length] as const);
    const most = counted.reduce<readonly [string, number]>(
      (best, one) => (one[1] > best[1] ? one : best),
      [configOf.run().home, 0],
    );

    return {
      projects: Object.entries(projects)
        .map(([name, dir]) => ({ name, dir }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      parent: most[0],
      ...(env.APP_FAR_DOER === "1" ? { farDoer: true } : {}),
      ...(env.APP_LEAST_BUSY === "1" ? { least: true } : {}),
    };
  },
});

/**
 * Puts a project in the config file (the human, 12-13: "We'll need to be able to create new project ... Make use of
 * what's provided by paseo already"): Paseo made or found its folder, and from now on `mission` knows it by its name.
 * Only the projects change; the rest of the file stays as it was. A name the file has, a folder that is not there, or
 * a file that is no JSON object: nothing is written, and the answer says why.
 */
export const addProjectOf = operation({
  label: "page.addProject",
  input: boardApi["project.add"].input,
  depends: { host: host.required, configChange, whereOf },
  run: async ({ host, configChange, whereOf }, { input: { name, dir } }) => {
    if (Object.hasOwn(whereOf.run().projects, name)) {
      return { kind: "failed", why: `${name} is a project already` } as const;
    }

    const disk = host.get();
    if (!dir.startsWith("/") || !disk.isDir(dir)) {
      return { kind: "failed", why: `${dir} is no folder on this machine` } as const;
    }

    const said = await configChange.run({
      input: (raw) => {
        const had = object.safeParse(raw.projects);
        return { next: { ...raw, projects: { ...(had.success ? had.data : {}), [name]: dir } } };
      },
    });
    if (said.kind === "refused") return { kind: "failed", why: said.why } as const;

    return { kind: "added", name, dir } as const;
  },
});

/**
 * The page on the server. The cmd gives the env, the ledgers and the host of the mission tools, and fills the board's
 * call: `board.api({ implement: { "mission.page": missionPage.read } })`; and the projects of the config file:
 * `"projects.read": missionPage.projects`, `"project.add": missionPage.add`.
 */
export const missionPage = capsule({
  label: "page",
  config: { env: env.required, ledgers: ledgers.required, host: host.required },
  exports: { read: pageOf, projects: projectsOf, add: addProjectOf },
});
