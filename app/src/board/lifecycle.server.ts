import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { boardApi } from "./contract";

// A mission's lifecycle from the app: new, start, retire, worktree. The server runs the command line the human runs
// (`mission`), so a lead starts, a mission retires and a worktree is made through the same core: the same locks, the
// same ledger lines, the same words back.

/**
 * The command line: its program and first words (none: find `mission`), how long a command may go quiet (each line it
 * says is an item done, and starts the time again, as a CI job's no-output timeout), how long it may run in all
 * however much it says (a net), and the environment it gets.
 */
export type Cli = {
  argv: readonly string[];
  itemSeconds: number;
  capSeconds: number;
  env: Record<string, string | undefined>;
};

const cli = tag<Cli>({ label: "lifecycle.cli" });

/** What a command says, kept to its end: a retire lists files, a start names its workspace and the lead. */
const kept = 4000;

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

/**
 * Runs `mission <command> <project>/<slug> [goal]` as the human: with no agent id, so the ledger says `by: human`.
 * It reads what the command says as it says it: each line is an item done, so a command that works through long items
 * (a worktree's setup) runs on, and one that goes quiet for the item time is stopped (goesOn). It ran (any exit code,
 * with what it said), or it could not run, or it was stopped, with the line it said last.
 */
export const runMission = operation({
  label: "lifecycle.run",
  input: boardApi["mission.run"].input,
  depends: { cli, programOf, goesOn },
  run: async ({ cli, programOf, goesOn }, { input, clock }) => {
    const words = input.command === "new" ? [input.goal] : [];
    const argv = [...programOf.run(), input.command, `${input.project}/${input.slug}`, ...words];
    try {
      const run = Bun.spawn(argv, {
        env: { ...cli.env, PASEO_AGENT_ID: undefined },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });

      const begun = clock.currentTimeMillis();
      const heard = { out: "", err: "", last: "", at: begun, stopped: "" };
      const reading = Promise.all(
        (["out", "err"] as const).map(async (side) => {
          const text = new TextDecoder();
          for await (const chunk of side === "out" ? run.stdout : run.stderr) {
            heard[side] = (heard[side] + text.decode(chunk, { stream: true })).slice(-kept);
            heard.last = heard[side].trimEnd().split("\n").pop()?.trim() || heard.last;
            heard.at = clock.currentTimeMillis();
          }
        }),
      );

      // the watch: wakes when the item time or the cap would end, and stops the command if no line came by then
      const ended = new AbortController();
      const watching = (async () => {
        while (!ended.signal.aborted) {
          const now = clock.currentTimeMillis();
          const next = goesOn.run({
            input: { command: input.command, begun, heard: heard.at, last: heard.last, now },
          });
          if (next.kind === "stop") {
            heard.stopped = next.why;
            run.kill();
            return;
          }
          await clock.sleep(next.ms, ended.signal).catch(() => undefined);
        }
      })();

      const [code] = await Promise.all([run.exited, reading]);
      ended.abort();
      await watching;

      if (heard.stopped !== "") return { kind: "failed", why: heard.stopped } as const;
      return { kind: "ran", code, out: heard.out, err: heard.err } as const;
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { kind: "failed", why: `cannot run mission: ${why}` } as const;
    }
  },
});

/**
 * The lifecycle on the server. The cmd gives the command line, and fills the board's call:
 * `board.api({ implement: { "mission.run": lifecycle.run } })`.
 */
export const missionLife = capsule({
  label: "lifecycle",
  config: { cli: cli.required },
  exports: { run: runMission },
});
