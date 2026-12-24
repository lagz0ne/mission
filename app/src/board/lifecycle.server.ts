import { farLeadIdOf } from "@repo/server/lead-tokens.ts";
import { host } from "@repo/src/mission/deps.ts";
import { readLedger } from "@repo/src/mission/ledger.ts";
import { capsule, operation, type Operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { agents } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";

import { boardApi, firstStarts, firstWords, type Ran } from "./contract";
import { hostOf } from "./ledgers.server";
import { configOf, env } from "./page.server";

// A mission's lifecycle from the app: new, start, retire, worktree. The server runs the command line the human runs
// (`mission`), so a lead starts, a mission retires and a worktree is made through the same core: the same locks, the
// same ledger lines, the same words back.

/**
 * The command line: its program and first words (none: find `mission`), how long a command may go quiet (each line it
 * says is an item done, and starts the time again, as a CI job's no-output timeout), how long it may run in all
 * however much it says (a net), and the environment it gets.
 */
export type Cli = {
  tell?: (args: unknown[], server?: string) => Promise<boolean>;
  argv: readonly string[];
  itemSeconds: number;
  capSeconds: number;
  env: Record<string, string | undefined>;
};

const cli = tag<Cli>({ label: "lifecycle.cli" });

/** What a command says, kept to its end: a retire lists files, a start names its workspace and the lead. */
const kept = 4000;

/**
 * How long a stopped command gets to end before it is killed hard, and how long its output may stay open after it
 * ended (a child it started can hold the pipes).
 */
const graceMs = 5000;

/**
 * The command line to run: the cmd's words, else APP_MISSION_BIN, else `mission` on the PATH or where it installs for
 * the user (a service's PATH lacks that folder).
 */
export const programOf = operation({
  label: "lifecycle.program",
  depends: { cli },
  run: ({ cli }): readonly string[] => {
    if (cli.argv.length > 0) return cli.argv;
    const path = `${cli.env.PATH ?? ""}:${cli.env.HOME ?? ""}/.local/bin`;
    return [cli.env.APP_MISSION_BIN || Bun.which("mission", { PATH: path }) || "mission"];
  },
});

/**
 * Whether a running command goes on: how long it may wait for its next line, or why it is stopped (it went quiet for
 * the item time, after the line it said last, or it ran past the cap).
 */
export const goesOn = operation({
  label: "lifecycle.goesOn",
  input: z.object({
    command: z.string(),
    begun: z.number(),
    heard: z.number(),
    last: z.string(),
    now: z.number(),
  }),
  depends: { cli },
  run: ({ cli }, { input }) => {
    const { command, begun, heard, last, now } = input;
    const quiet = cli.itemSeconds * 1000 - (now - heard);
    const cap = cli.capSeconds * 1000 - (now - begun);

    if (cap <= 0) {
      const said = last === "" ? "it said nothing" : `it said last: ${last}`;
      return {
        kind: "stop",
        why: `mission ${command} still ran after ${cli.capSeconds} s, its cap; ${said}`,
      } as const;
    }

    if (quiet <= 0) {
      const after = last === "" ? "before its first line" : `after: ${last}`;
      return {
        kind: "stop",
        why: `mission ${command} went quiet for ${cli.itemSeconds} s ${after}`,
      } as const;
    }

    return { kind: "wait", ms: Math.min(quiet, cap) } as const;
  },
});

/** A running command, as the watch sees it: what it heard last (and why it stopped it), and whether it ended. */
type Watched = {
  command: string;
  begun: number;
  heard: { at: number; last: string; stopped: string };
  run: {
    exitCode: number | null;
    signalCode: number | string | null;
    kill: (signal?: "SIGKILL") => void;
  };
  ended: AbortSignal;
};

/**
 * The watch of a running command: wakes when the item time or the cap would end (goesOn), and stops the command if it
 * still runs and no line came by then; one that does not end in the grace is killed hard. Ended, it lets go; a watch
 * that breaks does not leave the command running.
 */
export const watchRun = operation({
  label: "lifecycle.watch",
  depends: { goesOn },
  run: async ({ goesOn }, { input, clock }: Operation.Ctx<Watched>) => {
    const { command, begun, heard, run, ended } = input;
    try {
      while (!ended.aborted) {
        const now = clock.currentTimeMillis();
        const next = goesOn.run({
          input: { command, begun, heard: heard.at, last: heard.last, now },
        });
        // stopped only if it still runs: one that ended just now ran, whatever its code
        if (next.kind === "stop" && run.exitCode === null && run.signalCode === null) {
          heard.stopped = next.why;
          run.kill();
          await clock.sleep(graceMs, ended);
          run.kill("SIGKILL");
          return;
        }

        await clock.sleep(next.kind === "wait" ? next.ms : graceMs, ended);
      }
    } catch {
      // ended: the command is gone, nothing to watch; else the watch broke, and the command is not left running
      if (!ended.aborted) run.kill("SIGKILL");
    }
  },
});

/** A command line to run as the human, and its name as its words say it (`mission <command> ...`). */
type Argv = { argv: readonly string[]; command: string };

/**
 * Runs a mission command as the human (runMission, runDoer): it reads what the command says as it says it, watches it
 * (watchRun), and says it ran (any exit code, with what it said), could not run, or was stopped.
 */
export const runArgv = operation({
  label: "lifecycle.argv",
  depends: { cli, watchRun },
  run: async ({ cli, watchRun }, { input: { argv, command }, clock }: Operation.Ctx<Argv>) => {
    // the command once it runs, so a throw on the way stops it; ended when it ended, or the run let go of it
    const held: { kill: (signal?: "SIGKILL") => void }[] = [];
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    const ended = new AbortController();
    const drained = new AbortController();

    try {
      const run = Bun.spawn([...argv], {
        // a person clicked it: the command line takes no terminal and no agent id as the human only with this
        env: {
          ...cli.env,
          PASEO_AGENT_ID: undefined,
          MISSION_HUMAN: "1",
          ...(command === "reporter" ? { APP_MISSION_BIN: argv[0], MISSION_SELF: argv[0] } : {}),
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      held.push(run);

      const begun = clock.currentTimeMillis();
      const heard = { out: "", err: "", last: "", at: begun, stopped: "" };
      readers.push(run.stdout.getReader(), run.stderr.getReader());
      const reading = Promise.all(
        readers.map(async (reader, at) => {
          const side = at === 0 ? "out" : "err";
          const text = new TextDecoder();
          try {
            for (let next = await reader.read(); !next.done; next = await reader.read()) {
              heard[side] = (heard[side] + text.decode(next.value, { stream: true })).slice(-kept);
              heard.last = heard[side].trimEnd().split("\n").pop()?.trim() || heard.last;
              heard.at = clock.currentTimeMillis();
            }
          } catch {
            // a pipe that breaks ends that side: what came before it is kept
          }
        }),
      );

      const watching = watchRun.run({
        input: { command, begun, heard, run, ended: ended.signal },
      });

      const code = await run.exited;
      ended.abort();
      await watching;

      // what it said to its end, or as much as came in the grace: a child it started may keep the pipes open
      await Promise.race([reading, clock.sleep(graceMs, drained.signal).catch(() => undefined)]);
      drained.abort();
      await Promise.allSettled(readers.map((reader) => reader.cancel()));
      await reading;

      // stopped while it ran, however it ended then (a command that traps the stop ends with a code)
      if (heard.stopped !== "") return { kind: "failed", why: heard.stopped } as const;

      return { kind: "ran", code, out: heard.out, err: heard.err } as const;
    } catch (error) {
      // a throw once it runs: stopped, killed hard after the grace, its pipes let go
      held.forEach((one) => one.kill());
      if (held.length > 0) await clock.sleep(graceMs);
      held.forEach((one) => one.kill("SIGKILL"));
      await Promise.allSettled(readers.map((reader) => reader.cancel()));

      const why = error instanceof Error ? error.message : String(error);
      return { kind: "failed", why: `cannot run mission: ${why}` } as const;
    } finally {
      ended.abort();
      drained.abort();
    }
  },
});

/** Concurrent tabs share the same command. The pinned CLI also locks and checks reuse across processes. */
const reporters = resource({
  label: "lifecycle.reporters",
  depends: { cli, runArgv },
  factory: ({ cli, runArgv }) => {
    const running = new Map<string, Promise<Ran>>();
    return {
      open: async (project: string): Promise<Ran> => {
        const bin = cli.env.APP_REPORTER_BIN;
        if (!bin?.startsWith("/")) {
          return {
            kind: "failed",
            why: "Project chat needs an absolute APP_REPORTER_BIN on the app server.",
          };
        }
        const current = running.get(project);
        if (current) return current;

        const command = runArgv.run({
          input: { argv: [bin, "reporter", project], command: "reporter" },
        });
        running.set(project, command);
        try {
          return await command;
        } finally {
          running.delete(project);
        }
      },
    };
  },
});

// Do not trust a host supplied by the tab. The CLI consults its active remote lead
// before the board necessarily has the host step. Refuse Home-only actions on either source.
const remoteMission = operation({
  label: "lifecycle.remoteMission",
  input: z.object({ project: z.string(), slug: z.string() }),
  depends: { cli, configOf, readLedger, hostOf },
  run: ({ cli, configOf, readLedger, hostOf }, { input }) => {
    const { home, raw } = configOf.run();
    const configured =
      typeof raw?.ledgerDir === "string" ? raw.ledgerDir : "~/.local/share/mission";
    const dir = (cli.env.MISSION_LEDGER_DIR || configured).replace(/^~(?=\/|$)/, home);
    const key = input.project + "/" + input.slug;

    if (farLeadIdOf(dir)(key)) return true;
    const dirs = new Set([dir, cli.env.APP_LEDGER_DIR]);
    return [...dirs].some((folder) => {
      if (!folder) return false;
      const lines = readLedger.run({ input: folder + "/" + key + ".jsonl" });
      return hostOf.run({ input: lines }) !== "here";
    });
  },
});

/**
 * Runs `mission <command> <project>/<slug> [goal] [--long] [--main]` as the human: with no agent id, so the ledger says `by: human`,
 * and MISSION_HUMAN=1, so its role check (src/mission/who.ts) lets the human retire.
 * It reads what the command says as it says it: each line is an item done, so a command that works through long items
 * (a worktree's setup) runs on, and one that goes quiet for the item time is stopped (goesOn). It ran (any exit code,
 * with what it said), or it could not run, or it was stopped, with the line it said last.
 */
const runLead = operation({
  label: "lifecycle.lead",
  input: boardApi["mission.run"].input,
  depends: { programOf, runArgv, reporters, cli, remoteMission },
  run: async ({ programOf, runArgv, reporters, cli, remoteMission }, { input }): Promise<Ran> => {
    const farDisabled = () =>
      input.command === "new" && (input.host || input.least) && cli.env.APP_FAR_DOER !== "1";
    const refusal = () => {
      if (input.least && cli.env.APP_LEAST_BUSY !== "1") {
        return "Least busy server is off. Choose Home or a named server.";
      }
      if (farDisabled()) {
        return "This server cannot start a doer. Choose Home.";
      }
      if ((input.command === "reporter") !== (input.slug === "reporter")) {
        return "The reporter name is reserved for Project chat.";
      }
      if (input.command === "worktree" && remoteMission.run({ input })) {
        return "The lead runs on another server. A worktree here would be on Home.";
      }

      return "";
    };
    const why = refusal();
    if (why) return { kind: "failed", why };

    if (input.command === "reporter") return reporters.open(input.project);

    const flags = (
      [
        ["--long", input.long],
        ["--main", input.main],
      ] as const
    )
      .filter(([, on]) => on === true)
      .map(([flag]) => flag);
    // Only the explicit least-busy choice leaves placement to the CLI. Home stays pinned.
    const pin = () => (input.least ? [] : ["--host", input.host || "here"]);
    const words = input.command === "new" ? [input.goal, ...flags, ...pin()] : [];
    const argv = [...programOf.run(), input.command, `${input.project}/${input.slug}`, ...words];

    return runArgv.run({ input: { argv, command: input.command } });
  },
});

/** The words the app's doer commands carry as their why: the ledger says the human did it, from the app. */
export const doerWhy = "by the human, in the app";

/**
 * Runs `mission doer start|stop|set <project>/<slug>` as the human, as runMission runs the lifecycle (runArgv): start with
 * its brief and --why; stop with its why as its text; set with --why; each with the flags given (--model, --effort,
 * --mode, --id). The command line checks the rest (the doer cap, a far lead, a second doer).
 */
const commandDoer = operation({
  label: "lifecycle.commandDoer",
  input: boardApi["doer.run"].input,
  depends: { programOf, runArgv, remoteMission, cli },
  run: async ({ programOf, runArgv, remoteMission, cli }, { input }): Promise<Ran> => {
    if (cli.env.APP_FAR_DOER !== "1" && remoteMission.run({ input })) {
      return {
        kind: "failed",
        why: "The lead runs on another server: mission doer runs a doer at home only for now.",
      };
    }

    const flags = (
      [
        ["--model", input.model],
        ["--effort", input.effort],
        ["--mode", input.mode],
        ["--id", input.id],
      ] as const
    ).flatMap(([flag, value]) => (value === undefined ? [] : [flag, value]));
    const said = {
      start: [input.brief ?? "", ...flags, "--why", doerWhy],
      stop: [doerWhy, ...flags],
      set: [...flags, "--why", doerWhy],
    }[input.command];
    const argv = [
      ...programOf.run(),
      "doer",
      input.command,
      `${input.project}/${input.slug}`,
      ...said,
    ];
    return runArgv.run({ input: { argv, command: `doer ${input.command}` } });
  },
});

// The tab can go away between the two commands. Keep ownership on this server until both have ended.
const busy = { kind: "failed", why: "New mission is setting up the doer." } as const;

export const runDoer = operation({
  label: "lifecycle.doer",
  input: boardApi["doer.run"].input,
  depends: { commandDoer, starts: firstStarts.controller },
  run: ({ commandDoer, starts }, { input }) => {
    const { project, slug } = input;
    if (input.command === "start" && starts.of({ project, slug }).get()) return busy;
    return commandDoer.run({ input });
  },
});

const firstNotice = operation({
  label: "lifecycle.firstNotice",
  input: z.object({ project: z.string(), slug: z.string(), lead: z.string(), id: z.string() }),
  depends: { firstWords, cli, local: agents.where({}), remote: farLeads.where({}) },
  run: async ({ firstWords, cli, local, remote }, { input, random, clock }) => {
    const { lead, id, project, slug } = input;
    const note = { lead, id, messageId: random.uuid(), sent: false };
    const matches = (labels: Readonly<Record<string, string>>) =>
      labels.role === "lead" && labels.project === project && labels.mission === slug;
    const target = () => {
      const home = local.get().find((a) => a.id === lead);
      const away = remote.get().find((a) => a.agent.id === lead);
      const ambiguous = () => away && (home || away.stale);
      if (ambiguous()) return;

      const a = home ?? away?.agent;

      if (!a || a.status === "closed") return;
      const labels = a.labels;
      if (matches(labels)) return { server: away?.server };
      return undefined;
    };

    const ready = Promise.withResolvers<void>();
    const look = () => {
      if (target()) ready.resolve();
    };
    const stops = [local.watch(look), remote.watch(look)];
    const late = new AbortController();

    try {
      look();
      await Promise.race([ready.promise, clock.sleep(10000, late.signal)]);
      const to = target();
      if (!to || !cli.tell) return note;

      const args = [
        lead,
        firstWords.tell(id),
        { activeTurnBehavior: "queue", messageId: note.messageId },
      ];
      const sent = await cli.tell(args, to.server).catch(() => false);
      return { ...note, sent };
    } finally {
      late.abort();
      stops.forEach((stop) => stop());
    }
  },
});

// Remove this adapter when mission new owns the first assignment. Legacy tabs omit doer and own it themselves.
export const runMission = operation({
  label: "lifecycle.run",
  input: boardApi["mission.run"].input,
  depends: { firstWords, runLead, commandDoer, firstNotice, starts: firstStarts.controller },
  run: async (
    { firstWords, runLead, commandDoer, firstNotice, starts },
    { input },
  ): Promise<Ran> => {
    if (input.command !== "new" || input.doer === undefined) return runLead.run({ input });
    const { project, slug, goal } = input;
    const key = { project, slug };
    if (starts.of(key).get()) return busy;

    starts.set(key);
    try {
      const made = await runLead.run({ input });
      if (made.kind !== "ran" || made.code !== 0) return made;
      const name = project + "/" + slug;
      const brief = firstWords.brief(name, goal);

      const first = await commandDoer
        .run({ input: { command: "start", project, slug, brief, ...input.doer } })
        .catch(() => ({ kind: "failed" as const, why: "Doer start unconfirmed." }));
      const notify = async () => {
        if (first.kind !== "ran" || first.code !== 0) return;
        const receipt = /^doer (\S+) of (\S+): /m.exec(first.out);
        const id = receipt?.[1];
        if (!id || receipt?.[2] !== name) return;

        const lead = made.out.trim().split(/\s+/).at(-1) ?? "";
        return firstNotice.run({ input: { ...key, lead, id } });
      };
      return { ...made, first, notice: await notify() };
    } finally {
      starts.delete(key);
    }
  },
});

/**
 * The lifecycle on the server. The cmd gives the command line, and fills the board's call:
 * `board.api({ implement: { "mission.run": lifecycle.run } })`.
 */
export const missionLife = capsule({
  label: "lifecycle",
  config: { cli: cli.required, host: host.required, env: env.required },
  exports: { run: runMission, doer: runDoer },
});
