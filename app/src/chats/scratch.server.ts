import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { daemonEnv, fsModule } from "@/paseo/own.server";

// No-man's land (the human, 12-16: "we need no-man's land session, to either misison and to non mission. No man's land
// leave in a space where the write doesn't matter"): a scratch chat runs in a folder made fresh for it, in no project
// and no repo, so what it writes harms nothing. The root is a machine fact: APP_SCRATCH_DIR in the server's env, else
// the user's data folder, mission/scratch.

/** POST scratch.make: a new empty folder for one scratch chat, named by its day and a few random letters. */
export const scratchMake = operation({
  label: "chats.scratch.make",
  input: z.object({}),
  depends: { env: daemonEnv, fs: fsModule },
  run: async ({ env, fs }) => {
    // the root: APP_SCRATCH_DIR, else the data folder's mission/scratch; none with no home to put it in
    const data = env.XDG_DATA_HOME || (env.HOME ? `${env.HOME}/.local/share` : "");
    const root = env.APP_SCRATCH_DIR || (data ? `${data}/mission/scratch` : "");
    if (!root) return { kind: "failed", error: "No folder for scratch chats: set APP_SCRATCH_DIR" } as const;

    const cwd = `${root}/${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    return { kind: "made", cwd } as const;
  },
});
