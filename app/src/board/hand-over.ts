import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { leadOf } from "@/paseo/lead-of";

// A mission started from a scratch chat (the human, 12-16: "scratch-move: yes, both from the chat's menu"): once its
// lead is up, the lead gets the scratch chat's whole conversation, as Paseo gives it for a fork, and where its files
// are; then the scratch chat is archived.

/** The whole chat, as the daemon gives it for a fork: one text attachment, or none. */
const context = z.custom<Awaited<ReturnType<DaemonClient["buildAgentForkContext"]>>>();

/** Hands the scratch chat `from` over to the lead of `project`/`slug`: its chat to the lead, then it is archived. */
export const handOver = operation({
  label: "board.handOver",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    from: z.string(),
    host: z.optional(z.string()),
    expected: z.optional(z.string()),
  }),
  depends: {
    call: bridge.api["daemon.call"],
    agents: agents.controller,
    far: bridge.live.farLeads.where({}),
    pick: leadOf,
  },
  run: async ({ call, agents, far, pick }, { input: { project, slug, from, host, expected } }) => {
    const list = agents.get();
    const source = list.find((one) => one.id === from);
    // the new lead, on its host: its one open lead (lead-of.ts), so an old closed one never gets the chat
    const current = () => {
      const lead = pick.agentOf(
        pick.of({
          project,
          slug,
          agents: host ? [] : agents.get(),
          far: [...far.get()].filter((one) => host && one.server === host && !one.stale),
          reach: "on",
        }),
      );
      if (expected && (lead?.id !== expected || lead.status === "closed")) return;
      return lead;
    };

    const lead = current();
    if (!source || !lead) {
      return { kind: "failed", error: "The scratch chat or the new lead is not listed" } as const;
    }

    const read = await call.run({ input: { method: "buildAgentForkContext", args: [from, {}] } });
    if (read.kind === "failed") return read;

    const attachment = context.parse(read.value).attachment;
    if (!attachment) return { kind: "failed", error: "Paseo gave no chat to hand over" } as const;

    const unchanged = () => !expected || current();
    if (!unchanged()) {
      return { kind: "failed", error: "The original lead is no longer available" } as const;
    }
    const text = `This mission started from a scratch chat, "${source.title}". Its conversation is attached; what it wrote is in ${source.cwd}.`;
    const sent = await call.run({
      input: {
        method: "sendAgentMessage",
        server: host,
        args: [
          lead.id,
          text,
          { attachments: [attachment], ...(host ? { activeTurnBehavior: "queue" } : {}) },
        ],
      },
    });
    if (sent.kind === "failed") return sent;

    await call.run({ input: { method: "archiveAgent", args: [from] } });
    return { kind: "handed", lead: lead.id } as const;
  },
});
