import { channel, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import { paseoApi, type QueueRow, queueRows } from "./contract";
import { daemonEnv, jsonOf, textOf } from "./own.server";

/** A trusted work workspace, set on the server. Tabs cannot choose a host or a command. */
const location = z.object({ server: z.string(), dir: z.string(), workspaceId: z.string() });

// Include the state and comment count because the Hub timestamps have second precision.
const version = '[(.updated_at // .created_at), (.comments | length), .status] | join(":")';

const snapshot = `bash -eo pipefail -c '
  . ./lib/queue.sh
  all | jq -ac "$1"
' queue 'map(select(.status != "closed") |
    {id, title, status, priority, created_at, version: (${version}),
     from: ([.labels[]? | select(startswith("from:")) | ltrimstr("from:")][0] // .created_by // "Unknown")}
    + (if .updated_at != null then {updated_at} else {} end)
    + (if .status == "blocked" then
         {reason: ([.comments[]? | select(.author == "hub") | .text |
            select(startswith("BLOCKED on the human: ")) | ltrimstr("BLOCKED on the human: ")] | last // "")}
       else {} end))'`;

// Serialize Mission callers on the Hub. Never pass a note to unblock: the CLI
// interprets a note resembling an hq-id as another request to resume.
const change = `bash -eo pipefail -c '
  . ./lib/queue.sh
  exec 9<.
  flock -w 5 9
  current=$(req_get "$1")
  actual=$(jq -r "$4" <<<"$current")
  status=$(jq -r ".status" <<<"$current")
  [[ "$actual" == "$2" && "$status" != closed ]] || exit 42
  case "$3" in
    unblock)
      [[ "$status" == blocked ]] || exit 42
      ./bin/work-q unblock "$1" 9>&- ;;
    note)
      note=$(cat)
      ./bin/work-q note "$1" "$note" 9>&- ;;
    *) exit 43 ;;
  esac
' queue "$1" "$2" "$3" '${version}'`;

const termModule = resource({
  label: "module:@repo/server/term-run.ts",
  factory: async () => {
    const { termRunOn } = await import("@repo/server/term-run.ts");
    return { termRunOn };
  },
});

const readerModule = resource({
  label: "module:@repo/server/term-read.ts",
  factory: async () => {
    const { queueReader } = await import("@repo/server/term-read.ts");
    return { queueReader };
  },
});

const watchModule = resource({
  label: "module:@repo/server/term-watch.ts",
  factory: async () => {
    const { queueWatch } = await import("@repo/server/term-watch.ts");
    return { queueWatch };
  },
});

export const queueEvents = resource({
  label: "queue.events",
  depends: { link, env: daemonEnv, textOf, jsonOf, watchModule },
  factory: async ({ link, env, textOf, jsonOf, watchModule }, { defer }) => {
    const feed = watchModule.queueWatch();
    defer(() => feed.close());
    const file = `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission/queue.json`;
    return async (signal: AbortSignal, notify: (event: "ready" | "changed") => void) => {
      if (!link.via || signal.aborted) return;
      const cfg = location.parse(jsonOf.run({ input: await textOf.run({ input: file }) }));
      const client = await link.via(cfg.server);
      await feed.subscribe(client, { cwd: cfg.dir, workspaceId: cfg.workspaceId }, signal, notify);
    };
  },
});

export const queueTerminal = resource({
  label: "queue.terminal",
  depends: { link, env: daemonEnv, textOf, jsonOf, termModule, readerModule },
  factory: async ({ link, env, textOf, jsonOf, termModule, readerModule }, { defer }) => {
    const reader = readerModule.queueReader(snapshot, detail);
    defer(reader.close);
    const file = `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission/queue.json`;
    return async (script: string, args: string[], input: string) => {
      const cfg = location.parse(jsonOf.run({ input: await textOf.run({ input: file }) }));
      if (!link.via) throw new Error("No work host");

      const client = await link.via(cfg.server);
      const place = {
        cwd: cfg.dir,
        workspaceId: cfg.workspaceId,
        name: "Mission Hub queue",
        ms: 15000,
      };
      const once = () => termModule.termRunOn(client, place)(script, args, input);
      if (script === change) return once();

      // A lost reader can safely repeat a read. Never replay an action.
      return reader.read(client, place, args).catch(once);
    };
  },
});

// Only the validated display rows, in memory for this server scope. A preview is never
// a substitute for refreshing the visible page or checking a write at the Hub.
type Reads = {
  pending?: Promise<string>;
  last?: { rows: QueueRow[]; updated: number };
  generation: number;
  revision: number;
};

const reads = resource({
  label: "queue.reads",
  factory: (): Reads => ({ generation: 0, revision: 0 }),
});

/** The browser can only listen for invalidation, never choose a command or read raw events. */
export const queueFollow = operation({
  label: "paseo.server.queue.follow",
  input: paseoApi["queue.follow"].input,
  depends: { channel, watch: queueEvents, held: reads },
  run: async ({ channel, watch, held }) => {
    await watch(channel.closed, (event) => {
      held.revision++;
      delete held.last;
      delete held.pending;
      channel.send(event);
    });
  },
});

/** Share concurrent reads, but never reuse a snapshot from before a write. */
export const queueSource = resource({
  label: "queue.source",
  depends: { terminal: queueTerminal, held: reads },
  factory: async ({ terminal, held }) => {
    const read = async () => {
      const answer = await terminal(snapshot, [], "");
      if (answer.code !== 0) throw new Error("Hub queue unavailable");

      return answer.out;
    };
    return () => {
      if (held.pending) return held.pending;
      const pending = read().finally(() => {
        if (held.pending === pending) delete held.pending;
      });
      held.pending = pending;
      return pending;
    };
  },
});

/** A failed read never means the queue is empty. */
export const queueRead = operation({
  label: "queue.read",
  input: paseoApi["queue.read"].input,
  depends: { source: queueSource, jsonOf, held: reads },
  run: async ({ source, jsonOf, held }, { input, clock }) => {
    const { last, generation, revision } = held;
    if (input.preview && last && clock.currentTimeMillis() - last.updated < 300_000) {
      return { kind: "cached", ...last } as const;
    }

    try {
      const rows = queueRows.parse(jsonOf.run({ input: await source() }));
      if (held.generation !== generation) return { kind: "failed" } as const;

      // A notification during the read schedules a catch-up. Keep the older result out of previews.
      if (held.revision === revision) held.last = { rows, updated: clock.currentTimeMillis() };
      return { kind: "read", rows } as const;
    } catch {
      return { kind: "failed" } as const;
    }
  },
});

export const queueAction = operation({
  label: "queue.action",
  input: paseoApi["queue.action"].input,
  depends: { terminal: queueTerminal, held: reads },
  run: async ({ terminal, held }, { input }) => {
    const note = input.note.trim();
    if (input.note.includes("\0") || (input.action === "note" ? !note : input.note !== "")) {
      return { kind: "invalid" } as const;
    }
    try {
      const answer = await terminal(change, [input.id, input.version, input.action], note);
      if (answer.code === 42) return { kind: "changed" } as const;
      if (answer.code === 0) return { kind: "saved" } as const;
      return { kind: "failed" } as const;
    } catch {
      return { kind: "failed" } as const;
    } finally {
      held.generation++;
      delete held.last;
      delete held.pending;
    }
  },
});

// The host with the full request checks the selection before any description leaves it.
const detail = `bash -eo pipefail -c '
  . ./lib/queue.sh
  req_get "$1" | jq -ace --arg id "$1" --arg version "$2" "$3"
' queue "$1" "$2" 'select(.id == $id and (.status == "open" or .status == "blocked" or .status == "in_progress") and
    (${version}) == $version) | {id, version: $version, description: (.description // "")}'`;

const requestContent = z.strictObject({
  id: z.string(),
  version: z.string(),
  description: z.string(),
});

export const queueDetail = operation({
  label: "queue.detail",
  input: paseoApi["queue.detail"].input,
  depends: { terminal: queueTerminal, jsonOf },
  run: async ({ terminal, jsonOf }, { input }) => {
    try {
      const answer = await terminal(detail, [input.id, input.version], "");
      if (answer.code !== 0) return { kind: "failed" } as const;

      const row = requestContent.parse(jsonOf.run({ input: answer.out }));
      if (row.id !== input.id || row.version !== input.version) {
        return { kind: "failed" } as const;
      }
      return { kind: "read", description: row.description } as const;
    } catch {
      return { kind: "failed" } as const;
    }
  },
});
