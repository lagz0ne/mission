import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import type { Observed } from "./contract";
import { toolNames, type Tool, type UpdateBook, type UpdateItem } from "./updates";

const running = z.object({ id: z.string(), status: z.string(), provider: z.string() });
const listed = z.object({ entries: z.array(z.object({ agent: running })) });

/** A cancellation can also look like running → idle. Only a live completion from
 * home counts. No chat history, content, agent ids or provider output is saved. */
export const homeUse = resource({
  label: "updates.homeUse",
  depends: { link },
  factory: async ({ link }, { clock, defer }) => {
    const seen = new Map<string, { version: string; since: number; tested: boolean }>();
    const streams = new Map<string, () => void>();
    let home: string | undefined;
    let stop: (() => void) | undefined;

    const self = {
      disconnect: () => {
        stop?.();
        stop = undefined;
        for (const close of streams.values()) close();
        streams.clear();
      },
      clear: () => {
        self.disconnect();
        seen.clear();
      },
      complete: (id: string, event: Observed) => {
        if (event.kind !== "update" || event.message.type !== "agent_stream") return;
        const { agentId, timestamp, event: turn } = event.message.payload;
        if (agentId !== id || turn.type !== "turn_completed") return;
        const time = Date.parse(timestamp);
        self.finish(turn.provider, time);
      },
      finish: (provider: string, time: number) => {
        const proof = seen.get(provider);
        if (
          !proof ||
          !Number.isFinite(time) ||
          time <= proof.since ||
          time > clock.currentTimeMillis() + 1000
        ) {
          return;
        }
        proof.tested = true;
        if (self.enough()) self.disconnect();
      },
      enough: () => Array.from(seen.values()).every((p) => p.tested),
      watch: (agent: z.infer<typeof running>) => {
        const { id } = agent;
        if (agent.status !== "running" || seen.get(agent.provider)?.tested !== false) {
          streams.get(id)?.();
          streams.delete(id);
        } else if (!streams.has(id)) {
          streams.set(
            id,
            link.observe("observeTimeline", [[id]], (event) => self.complete(id, event), home),
          );
        }
      },
      receive: (event: Observed) => {
        if (event.kind === "error") return self.clear();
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
        for (const close of streams.values()) close();
        streams.clear();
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
          seen.set(tool, { version, since: clock.currentTimeMillis(), tested: false });
        }
      },
      tested: (tool: Tool, version: string) => {
        const proof = seen.get(tool);
        return proof?.version === version && proof.tested;
      },
    };
    defer(self.clear);
    return self;
  },
});
