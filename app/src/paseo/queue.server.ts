import { channel, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import { paseoApi, type QueueRow, queueRows } from "./contract";
import { daemonEnv, jsonOf, textOf } from "./own.server";

/** A trusted work workspace, set on the server. Tabs cannot choose a host or a command. */
const location = z.object({ server: z.string(), dir: z.string(), workspaceId: z.string() });

// Include the state and comment count because the Hub timestamps have second precision.
const version = '[(.updated_at // .created_at), (.comments | length), .status] | join(":")';

const summary = `{id, title, status, priority, created_at, version: (${version}),
     from: ([.labels[]? | select(startswith("from:")) | ltrimstr("from:")][0] // .created_by // "Unknown")}
    + (if .updated_at != null then {updated_at} else {} end)
    + (if .status == "blocked" then
         {reason: ([.comments[]? | select(.author == "hub") | .text |
            select(startswith("BLOCKED on the human: ")) | ltrimstr("BLOCKED on the human: ")] | last // "")}
       else {} end)`;

const list = `bash -eo pipefail -c '
  . ./lib/queue.sh
  all | jq -ac "$1"
' queue`;

// open requests, and those closed in the last 3 days: an id someone names in a chat can still be found (the human,
// 12-20: "some one mentioned hq-axe but I don't see any job with that id")
const recent = `(.status != "closed" or
    ((((.closed_at // .updated_at // .created_at // "") | fromdateiso8601?) // 0) > (now - 259200)))`;

const kept = `select(${recent})`;

const snapshot = `${list} 'map(${kept} | ${summary})'`;

// A request as its page shows it: its text, its thread, who filed it, the agent that blocked it. Only a selected
// request's page crosses the terminal; the thread keeps its last 50 notes, each cut at 4000 characters.
const page = `{description: (.description // ""),
    comments: [(.comments // [])[-50:][] | {author: (.author // ""), text: ((.text // "")[0:4000]), at: (.created_at // "")}],
    attachments: [(.attachments // [])[] | {name: (.name // ""), size: ((.size // 0) | tonumber? // 0), at: (.at // "")}],
    labels: (.labels // []), filedBy: (.created_by // ""), blockedBy: (.blocked_by_agent // ""),
    startedAt: (.started_at // ""), leaseUntil: (.lease_expires_at // ""),
    closedAt: (.closed_at // ""), closeReason: (.close_reason // "")}`;

// Captured only inside the remote reader. No descriptions in list or follow replies.
const index = `${list} 'map(${kept} |
    {row: (${summary}), description: (.description // ""), detail: (${page})})'`;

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
      ./bin/work-q unblock "$1" 9>&- >/dev/null
      echo
      jq -c "{created_by, title}" <<<"$current" || true ;;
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
    const reader = readerModule.queueReader(snapshot, detail, index);
    defer(reader.close);
    const file = `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission/queue.json`;
    return async (script: string, args: string[], input: string, selected = false) => {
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
      return reader.read(client, place, args, selected).catch(once);
    };
  },
});

/** Only this adapter asks the Hub for a list. */
export const queueSource = resource({
  label: "queue.source",
  depends: { terminal: queueTerminal },
  factory:
    async ({ terminal }) =>
    async () => {
      const answer = await terminal(snapshot, [], "");
      if (answer.code !== 0) throw new Error("Hub queue unavailable");
      return answer.out;
    },
});

type Snapshot = { kind: "snapshot"; rows: QueueRow[]; updated: number };
type Subscriber = { send: (value: Snapshot) => void; stop: () => void };

/** One Mission view per server. Subscribe before reconciling, recover missed deletes on a
 * deadline, and never publish a result overtaken by a notification or an attempted write. */
const queueMirror = resource({
  label: "queue.mirror",
  depends: { source: queueSource, watch: queueEvents, jsonOf },
  factory: async ({ source, watch, jsonOf }, { clock, defer }) => {
    const listeners = new Set<Subscriber>();

    let feed: AbortController | undefined;
    let connected = false;
    let current = false;
    let last: Snapshot | undefined;
    let epoch = 0;
    let pending: Promise<Snapshot | undefined> | undefined;

    let repair: ReturnType<typeof setTimeout> | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;

    const self = {
      fresh: () =>
        current && last && clock.currentTimeMillis() - last.updated < 60_000 ? last : undefined,
      selected: (view: Snapshot | undefined, id: string, version: string) =>
        !view || view.rows.some((row) => row.id === id && row.version === version),
      invalidate: () => {
        current = false;
        last = undefined;
        epoch++;
      },
      stop: () => {
        const previous = feed;
        feed = undefined;
        connected = false;
        current = false;

        clearTimeout(repair);
        clearTimeout(idle);
        previous?.abort();
        for (const sub of listeners) sub.stop();
      },
      publish: (rows: QueueRow[]): Snapshot => {
        // Sort once for every tab. The Hub takes the oldest request at each priority first.
        rows.sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));
        last = { kind: "snapshot", rows, updated: clock.currentTimeMillis() };
        if (!connected) return last;

        current = true;
        clearTimeout(repair);
        repair = setTimeout(self.changed, 60_000);
        for (const sub of listeners) sub.send(last);
        return last;
      },
      reconcile: async (): Promise<Snapshot | undefined> => {
        try {
          for (;;) {
            const before = epoch;
            const rows = queueRows.parse(jsonOf.run({ input: await source() }));
            if (before === epoch) return self.publish(rows);
            if (!connected) return undefined;
          }
        } catch {
          if (connected) self.stop();
          return undefined;
        } finally {
          pending = undefined;
        }
      },
      sync: () => {
        // Schedule once for a burst. While reading, at most one replacement is needed.
        pending ??= Promise.resolve().then(self.reconcile);
        return pending;
      },
      changed: () => {
        self.invalidate();
        if (connected) void self.sync();
      },
      start: () => {
        if (feed) return;
        const active = new AbortController();
        feed = active;
        const finish = () => {
          if (active === feed) self.stop();
        };
        void watch(active.signal, (event) => {
          if (feed !== active) return;
          if (event === "ready") connected = true;
          self.changed();
        }).then(finish, finish);
      },
      prime: () => {
        if (feed) return;
        self.start();
        idle = setTimeout(self.stop, 75_000);
      },
      preview: () =>
        !connected && last && clock.currentTimeMillis() - last.updated < 300_000 ? last : undefined,
      read: async (preview?: boolean) => {
        const hit = self.fresh();
        if (hit) return { kind: "read", rows: hit.rows } as const;
        const cached = preview && self.preview();
        if (cached) {
          self.prime();
          return { kind: "cached", rows: cached.rows, updated: cached.updated } as const;
        }

        const value = await self.sync();
        // Prime the feed on warmup, with a bounded lifetime when nobody opens Queue.
        if (preview && value) self.prime();
        return value
          ? ({ kind: "read", rows: value.rows } as const)
          : ({ kind: "failed" } as const);
      },
      follow: (signal: AbortSignal, send: (value: Snapshot) => void) =>
        new Promise<void>((done) => {
          if (signal.aborted) return done();
          clearTimeout(idle);
          const sub: Subscriber = {
            send: (value) => {
              try {
                send(value);
              } catch {
                sub.stop();
              }
            },
            stop: () => {
              signal.removeEventListener("abort", sub.stop);
              listeners.delete(sub);
              if (!listeners.size && feed) self.stop();
              done();
            },
          };

          listeners.add(sub);
          signal.addEventListener("abort", sub.stop, { once: true });
          self.start();
          const existing = self.fresh();
          if (existing) sub.send(existing);
        }),
    };
    defer(self.stop);
    return self;
  },
});

/** Older tabs can still ask for just the invalidation signals. */
export const queueFollow = operation({
  label: "paseo.server.queue.follow",
  input: paseoApi["queue.follow"].input,
  depends: { channel, mirror: queueMirror },
  run: async ({ channel, mirror }, { input }) => {
    let first = true;
    await mirror.follow(channel.closed, (value) => {
      channel.send(input.snapshots ? value : first ? "ready" : "changed");
      first = false;
    });
  },
});

export const queueRead = operation({
  label: "queue.read",
  input: paseoApi["queue.read"].input,
  depends: { mirror: queueMirror },
  run: ({ mirror }, { input }) => mirror.read(input.preview),
});

/** Who filed a request, as `hubq send` records it from the lead's HUBQ_FROM: `<project>/<slug>`. Any other word
 * (a person, a tool) names no mission. */
const missionKey = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** What the unblock script says last: the request as it was before the Resume. */
const filed = z.object({ created_by: z.nullish(z.string()), title: z.nullish(z.string()) });

/**
 * Tells a mission's lead a line, as the human's `mission send <key> "<text>"`: the command line the human runs
 * (APP_MISSION_BIN, else `mission` where the user has it). As an answer to an ask, it joins a running turn: a send
 * with no agent goes as the human's. True when it took the message.
 */
export const missionTell = resource({
  label: "queue.tell",
  depends: { env: daemonEnv },
  factory:
    ({ env }) =>
    async (key: string, text: string) => {
      const path = `${env.PATH ?? ""}:${env.HOME ?? ""}/.local/bin`;
      const bin = env.APP_MISSION_BIN || Bun.which("mission", { PATH: path }) || "mission";
      const run = Bun.spawn([bin, "send", key, text], {
        env: { ...env, PASEO_AGENT_ID: undefined },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        timeout: 30_000,
      });
      return (await run.exited) === 0;
    },
});

/**
 * On a Resume, the mission that filed the request hears of it (the human, 12-20: "the request should be enqueued
 * onto the corresponding missions"). It never holds or changes the answer: the Hub took the Resume already.
 */
export const tellFiler = operation({
  label: "queue.tellFiler",
  input: z.object({ id: z.string(), out: z.string() }),
  depends: { tell: missionTell, jsonOf },
  run: async ({ tell, jsonOf }, { input }) => {
    const last = input.out.trimEnd().split("\n").pop() ?? "";
    let row;
    try {
      row = filed.safeParse(jsonOf.run({ input: last }));
    } catch {
      return { kind: "unknown" } as const;
    }
    const key = row.success ? (row.data.created_by ?? "") : "";
    if (!missionKey.test(key)) return { kind: "unknown" } as const;

    const title = row.success && row.data.title ? ` ("${row.data.title}")` : "";
    const text = `Work Hub: the human resumed Hub request ${input.id}${title}, which this mission filed. The Hub works on it again; no reply is needed.`;
    void tell(key, text).then(
      (took) =>
        took || console.warn(`queue: mission send ${key} did not take the Resume of ${input.id}`),
      () => console.warn(`queue: mission send ${key} did not run for the Resume of ${input.id}`),
    );
    return { kind: "told", key } as const;
  },
});

export const queueAction = operation({
  label: "queue.action",
  input: paseoApi["queue.action"].input,
  depends: { terminal: queueTerminal, mirror: queueMirror, tellFiler },
  run: async ({ terminal, mirror, tellFiler }, { input }) => {
    const note = input.note.trim();
    if (input.note.includes("\0") || (input.action === "note" ? !note : input.note !== "")) {
      return { kind: "invalid" } as const;
    }
    try {
      const answer = await terminal(change, [input.id, input.version, input.action], note);
      if (answer.code === 42) return { kind: "changed" } as const;
      if (answer.code !== 0) return { kind: "failed" } as const;
      if (input.action === "unblock") {
        await tellFiler.run({ input: { id: input.id, out: answer.out } }).catch(() => undefined);
      }
      return { kind: "saved" } as const;
    } catch {
      return { kind: "failed" } as const;
    } finally {
      mirror.changed();
    }
  },
});

// The host with the full request checks the selection before any description leaves it.
const detail = `bash -eo pipefail -c '
  . ./lib/queue.sh
  req_get "$1" | jq -ace --arg id "$1" --arg version "$2" "$3"
' queue "$1" "$2" 'select(.id == $id and ${recent} and
    (${version}) == $version) | {id, version: $version} + (${page})'`;

// Every field of a page is there, empty when the Hub has none: an old reader sends only the text.
const requestContent = z.strictObject({
  id: z.string(),
  version: z.string(),
  description: z.string(),
  comments: z._default(
    z.array(z.strictObject({ author: z.string(), text: z.string(), at: z.string() })),
    [],
  ),
  attachments: z._default(
    z.array(z.strictObject({ name: z.string(), size: z.number(), at: z.string() })),
    [],
  ),
  labels: z._default(z.array(z.string()), []),
  filedBy: z._default(z.string(), ""),
  blockedBy: z._default(z.string(), ""),
  startedAt: z._default(z.string(), ""),
  leaseUntil: z._default(z.string(), ""),
  closedAt: z._default(z.string(), ""),
  closeReason: z._default(z.string(), ""),
});

/** The host the Hub runs on, as the server's queue.json names it ("" for none): a page opens an agent there. */
export const hubServer = operation({
  label: "queue.hubServer",
  depends: { env: daemonEnv, textOf, jsonOf },
  run: async ({ env, textOf, jsonOf }) => {
    const file = `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission/queue.json`;
    const cfg = location.safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    return cfg.success ? cfg.data.server : "";
  },
});

export const queueDetail = operation({
  label: "queue.detail",
  input: paseoApi["queue.detail"].input,
  depends: { terminal: queueTerminal, jsonOf, hub: hubServer, mirror: queueMirror },
  run: async ({ terminal, jsonOf, hub, mirror }, { input }) => {
    try {
      const view = mirror.fresh();
      if (!mirror.selected(view, input.id, input.version)) {
        return { kind: "failed" } as const;
      }

      const answer = await terminal(detail, [input.id, input.version], "", !!view);
      if (view && view !== mirror.fresh()) return { kind: "failed" } as const;
      if (answer.code !== 0) return { kind: "failed" } as const;

      const { id, version, ...page } = requestContent.parse(jsonOf.run({ input: answer.out }));
      if (id !== input.id || version !== input.version) {
        return { kind: "failed" } as const;
      }
      return { kind: "read", ...page, server: await hub.run() } as const;
    } catch {
      return { kind: "failed" } as const;
    }
  },
});
