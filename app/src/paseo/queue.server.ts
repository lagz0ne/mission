import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import { paseoApi, queueRows } from "./contract";
import { daemonEnv, jsonOf, textOf } from "./own.server";

/** A trusted work workspace, set on the server. Tabs cannot choose a host or a command. */
const location = z.object({ server: z.string(), dir: z.string(), workspaceId: z.string() });

// Use work q's live snapshot and sender rule. Leave comments, bodies and attachments on the Hub.
const snapshot = `bash -eo pipefail -c '
  . ./lib/queue.sh
  snap | jq -ac "map(select(.status != \\"closed\\") |
    {id, title, status, priority, created_at,
     from: ([.labels[]? | select(startswith(\\"from:\\")) | ltrimstr(\\"from:\\")][0] // .created_by // \\"Unknown\\")})"
'`;

const termModule = resource({
  label: "module:@repo/server/term-run.ts",
  factory: async () => {
    const { termRunOn } = await import("@repo/server/term-run.ts");
    return { termRunOn };
  },
});

/** One short read on the existing route, shared by tabs that open the page together. */
export const queueSource = resource({
  label: "queue.source",
  depends: { link, env: daemonEnv, textOf, jsonOf, termModule },
  factory: async ({ link, env, textOf, jsonOf, termModule }) => {
    const file = `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission/queue.json`;
    const read = async () => {
      const cfg = location.parse(jsonOf.run({ input: await textOf.run({ input: file }) }));
      if (!link.via) throw new Error("No work host");

      const client = await link.via(cfg.server);
      const run = termModule.termRunOn(client, {
        cwd: cfg.dir,
        workspaceId: cfg.workspaceId,
        name: "Read Hub queue",
        ms: 15000,
      });
      const answer = await run(snapshot, [], "");
      if (answer.code !== 0) throw new Error("Hub queue unavailable");

      return answer.out;
    };
    const held: { pending?: Promise<string> } = {};
    return () => {
      held.pending ??= read().finally(() => {
        delete held.pending;
      });
      return held.pending;
    };
  },
});

/** A failed read never means the queue is empty. */
export const queueRead = operation({
  label: "queue.read",
  input: paseoApi["queue.read"].input,
  depends: { source: queueSource, jsonOf },
  run: async ({ source, jsonOf }) => {
    try {
      const rows = queueRows.parse(jsonOf.run({ input: await source() }));
      return { kind: "read", rows } as const;
    } catch {
      return { kind: "failed" } as const;
    }
  },
});
