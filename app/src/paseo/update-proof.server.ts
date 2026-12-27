import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import type { Observed } from "./contract";
import { toolNames, versionNumber, type Tool, type UpdateBook, type UpdateItem } from "./updates";

const running = z.object({
  id: z.string(),
  status: z.string(),
  provider: z.string(),
  activeTurn: z.nullish(z.object({ turnId: z.string(), startedAt: z.nullable(z.string()) })),
});

const listed = z.object({ entries: z.array(z.object({ agent: running })) });

// The first observation of this installation is the lower bound, not the last
// release check. A successful turn has no separate age limit.
const completed = z.object({
  server: z.string(),
  tool: z.enum(["claude", "codex"]),
  version: versionNumber,
  since: z.int().check(z.positive()),
  start: z.int(),
  at: z.int(),
});

const saved = z.object({ proofs: z.array(completed).check(z.maxLength(2)) });

type Proof = {
  version: string;
  since: number;
  passed?: { start: number; at: number };
  pending: Map<string, { turnId: string | undefined; start: number }>;
};

/** A cancellation can also look like running → idle. Only a live completion from
 * home counts. No chat history, content, agent ids or provider output is saved. */
export const homeUse = resource({
  label: "updates.homeUse",
  depends: { link },
  factory: async ({ link }, { clock, defer }) => {
    const seen = new Map<string, Proof>();
    const streams = new Map<string, () => void>();
    const settling = new Map<string, number>();
    let home: string | undefined;
    let stop: (() => void) | undefined;

    let changed: (() => void) | undefined;
    const self = {
      restore: (book: UpdateBook, raw: unknown, notify: () => void) => {
        changed = notify;
        home = book.home;
        const local = book.places.find((p) => p.id === home);
        const read = saved.safeParse(raw);
        if (!home || book.error || !local || local.error || !read.success) return;

        for (const entry of read.data.proofs) {
          const item = local.items.find((i) => i.name === toolNames[entry.tool]);
          self.accept(entry, item);
        }
      },
      accept: (
        { server, tool, version, since, start, at }: z.infer<typeof completed>,
        item?: UpdateItem,
      ) => {
        if (!item || item.error || item.installed !== version) return;
        if (
          server !== home ||
          start <= since ||
          at < start ||
          at > clock.currentTimeMillis() + 1000
        ) {
          return;
        }
        seen.set(tool, { version, since, passed: { start, at }, pending: new Map() });
      },
      proofs: () =>
        Array.from(seen).flatMap(([tool, { version, since, passed }]) =>
          passed ? [{ server: home, tool, version, since, ...passed }] : [],
        ),

      closeStreams: () => {
        for (const close of streams.values()) close();
        streams.clear();
        settling.clear();
        for (const proof of seen.values()) proof.pending.clear();
      },
      disconnect: () => {
        stop?.();
        stop = undefined;
        self.closeStreams();
      },
      clear: () => {
        self.disconnect();
        seen.clear();
      },
      forget: (id: string, close = false) => {
        for (const proof of seen.values()) proof.pending.delete(id);
        if (settling.delete(id) || close) {
          streams.get(id)?.();
          streams.delete(id);
        }
      },
      begin: (id: string, provider: string, turnId: string | undefined, timestamp: string) => {
        if (settling.has(id)) return;
        self.forget(id);
        const proof = seen.get(provider);
        const start = Date.parse(timestamp);
        if (proof && start > proof.since && start <= clock.currentTimeMillis() + 1000) {
          proof.pending.set(id, { turnId, start });
        }
      },
      stream: (id: string, event: Observed) => {
        if (event.kind !== "update" || event.message.type !== "agent_stream") return;
        const { agentId, timestamp, event: turn } = event.message.payload;
        if (agentId !== id) return;
        if (turn.type === "turn_canceled" || turn.type === "turn_failed") return self.forget(id);

        if (turn.type === "turn_started") self.begin(id, turn.provider, turn.turnId, timestamp);
        if (turn.type === "turn_completed") self.finish(id, turn.provider, turn.turnId, timestamp);
      },
      finish: (id: string, provider: string, turnId: string | undefined, timestamp: string) => {
        const proof = seen.get(provider);
        if (!proof) return;
        const pending = proof.pending.get(id);
        if (!pending || pending.turnId !== turnId) return;

        self.forget(id);
        const end = Date.parse(timestamp);
        if (!(end >= pending.start && end <= clock.currentTimeMillis() + 1000)) return;
        proof.passed = { start: pending.start, at: end };
        changed?.();
        if (self.enough()) self.disconnect();
      },
      enough: () => Array.from(seen.values()).every((p) => p.passed),
      idle: (id: string, proof: Proof) => {
        // Paseo sends idle before the timeline's terminal event. Hold only the
        // named turn we saw running. Idle itself proves nothing.
        if (!proof.pending.get(id)?.turnId) return self.forget(id, true);
        if (!settling.has(id)) settling.set(id, clock.currentTimeMillis());
      },
      watch: (agent: z.infer<typeof running>) => {
        const { id } = agent;
        const proof = seen.get(agent.provider);
        if (!proof || proof.passed) return self.forget(id, true);

        if (agent.status === "idle") return self.idle(id, proof);
        if (agent.status !== "running") return self.forget(id, true);
        self.follow(agent);
      },
      follow: ({ id, provider, activeTurn: turn }: z.infer<typeof running>) => {
        if (settling.delete(id)) self.forget(id);

        // Subscription can start after turn_started. Paseo also identifies the live turn.
        if (turn?.startedAt) self.begin(id, provider, turn.turnId, turn.startedAt);
        if (!streams.has(id)) {
          streams.set(
            id,
            link.observe(
              "observeTimeline",
              [[id]],
              (event) => {
                if (event.kind === "error") return self.forget(id, true);
                self.stream(id, event);
              },
              home,
            ),
          );
        }
      },
      receive: (event: Observed) => {
        if (event.kind === "error") {
          self.clear();
          return changed?.();
        }
        if (event.kind === "snapshot") return self.snapshot(event.value);
        if (event.kind === "update" && event.message.type === "agent_update") {
          const change = event.message.payload;
          self.watch(
            change.kind === "upsert"
              ? change.agent
              : { id: change.agentId, status: "removed", provider: "" },
          );
        }
      },
      snapshot: (value: unknown) => {
        self.closeStreams();
        for (const { agent } of listed.safeParse(value).data?.entries ?? []) {
          self.watch(agent);
        }
      },
      track: (book: UpdateBook) => {
        if (home !== book.home) self.clear();
        home = book.home;
        const local = book.places.find((p) => p.id === home);
        if (!home || !local || local.error || book.error) return self.clear();

        for (const tool of ["claude", "codex"] as const) {
          const item = local.items.find((i) => i.name === toolNames[tool]);
          self.record(tool, item);
        }
        self.listen();
      },
      listen: () => {
        if (self.enough()) return self.disconnect();
        // Reap a lost final event on a later roll pass, without racing a tick at idle.
        for (const [id, at] of settling) {
          if (clock.currentTimeMillis() - at >= 60000) self.forget(id, true);
        }
        stop ??= link.observe(
          "observeAgents",
          [{ filter: { includeBackground: true } }],
          self.receive,
          home,
        );
      },
      record: (tool: Tool, item?: UpdateItem) => {
        const version = item?.error ? undefined : item?.installed;
        if (!version) seen.delete(tool);
        else if (seen.get(tool)?.version !== version) {
          seen.set(tool, {
            version,
            since: clock.currentTimeMillis(),
            pending: new Map(),
          });
        }
      },
      tested: (tool: Tool, version: string) => {
        const proof = seen.get(tool);
        return proof?.version === version && !!proof.passed;
      },
    };
    defer(self.clear);
    return self;
  },
});
