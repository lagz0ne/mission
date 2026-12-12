import { capsule, operation, tag } from "@tinkered/core";

import { boardApi } from "./contract";

// A mission's lifecycle from the app: new, start, retire, worktree. The server runs the command line the human runs
// (`mission`), so a lead starts, a mission retires and a worktree is made through the same core: the same locks, the
// same ledger lines, the same words back.

/**
 * The command line: its program and first words (none: find `mission`), how long a command may take, and the
 * environment it gets.
 */
export type Cli = {
  argv: readonly string[];
  seconds: number;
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
 * Runs `mission <command> <project>/<slug> [goal]` as the human: with no agent id, so the ledger says `by: human`.
 * It ran (any exit code, with what it said), or it could not run, or it ran out of time.
 */
export const runMission = operation({
  label: "lifecycle.run",
  input: boardApi["mission.run"].input,
  depends: { cli, programOf },
  run: async ({ cli, programOf }, { input }) => {
    const words = input.command === "new" ? [input.goal] : [];
    const argv = [...programOf.run(), input.command, `${input.project}/${input.slug}`, ...words];
    try {
      const run = Bun.spawn(argv, {
        env: { ...cli.env, PASEO_AGENT_ID: undefined },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: cli.seconds * 1000,
      });
      const [out, err, code] = await Promise.all([
        new Response(run.stdout).text(),
        new Response(run.stderr).text(),
        run.exited,
      ]);
      if (run.signalCode !== null) {
        return {
          kind: "failed",
          why: `mission ${input.command} stopped after ${cli.seconds} s`,
        } as const;
      }
      return { kind: "ran", code, out: out.slice(-kept), err: err.slice(-kept) } as const;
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
