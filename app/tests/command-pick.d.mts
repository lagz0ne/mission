// The types of command-pick.mjs. It is plain JavaScript because it loads the whole `mission` command, which is checked
// with the root's types, not the app's.

/** Runs `mission new` on a config and a made-up daemon's answers, and gives the account its lead started on. */
export function commandPick(world: {
  /** a folder of the test's own: the home folder of the command */
  home: string;
  /** the config file */
  config: string;
  /** the folder of the app's token probes */
  state: string;
  /** what the daemon answers to a call */
  call: (method: string, args: unknown[]) => Promise<unknown>;
}): Promise<string>;
