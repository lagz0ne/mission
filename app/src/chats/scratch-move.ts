import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { freshNew } from "@/board/new-draft";
import { setNewOpen } from "@/board/new-mission";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { go } from "@/paseo/state";

// A scratch chat moves out from its menu (the human, 12-16: no-man's land goes "to either misison and to non mission";
// "scratch-move: yes, both from the chat's menu"). Paseo cannot move an agent to another folder, so a move is a fork of
// the whole chat: to a project, a new agent in that folder gets it; to a mission, its lead does (board/hand-over.ts).
// Then the scratch chat is archived. Its folder stays, so what it wrote can be copied over.

/** The whole chat, as the daemon gives it for a fork: one text attachment, or none. */
const context = z.custom<Awaited<ReturnType<DaemonClient["buildAgentForkContext"]>>>();

/** The agent Paseo made. */
const made = z.custom<{ id: string }>();

/** Moves the scratch chat `agent` to the folder `cwd`: a new chat there with the whole chat; the scratch one archived. */
export const moveToProject = operation({
  label: "chats.scratch.moveToProject",
  input: z.object({ agent: z.string(), cwd: z.string().check(z.minLength(1)) }),
  depends: { call: bridge.api["daemon.call"], agents: agents.controller, go },
  run: async ({ call, agents, go }, { input: { agent, cwd } }) => {
    const source = agents.get().find((one) => one.id === agent);
    if (!source) return { kind: "failed", error: "This chat is no longer listed" } as const;

    const read = await call.run({ input: { method: "buildAgentForkContext", args: [agent, {}] } });
    if (read.kind === "failed") return read;

    const attachment = context.parse(read.value).attachment;
    if (!attachment) return { kind: "failed", error: "Paseo gave no chat to move" } as const;

    // what the scratch chat runs with; a setting it does not have is left to the provider
    const setup = Object.fromEntries(
      Object.entries({
        modeId: source.mode,
        model: source.model,
        thinkingOptionId: source.thinking,
      }).filter(([, value]) => value),
    );
    const prompt = `This chat moved here from a scratch chat. Its conversation is attached; what it wrote is in ${source.cwd}: copy what you need into this folder, then go on from where it left off.`;
    const answer = await call.run({
      input: {
        method: "createAgent",
        args: [
          {
            ...setup,
            provider: source.provider,
            cwd,
            initialPrompt: prompt,
            attachments: [attachment],
          },
        ],
      },
    });
    if (answer.kind === "failed") return answer;

    const id = made.parse(answer.value).id;
    await call.run({ input: { method: "archiveAgent", args: [agent] } });
    go(`/chats/${id}`);
    return { kind: "moved", id } as const;
  },
});

/** Opens New mission for the scratch chat `agent`: the goal from its name; its lead gets the chat once it is up. */
export const moveToMission = operation({
  label: "chats.scratch.moveToMission",
  input: z.object({ agent: z.string() }),
  depends: { freshNew, open: setNewOpen, agents: agents.controller },
  run: ({ freshNew, open, agents }, { input: { agent } }) => {
    const goal = agents.get().find((one) => one.id === agent)?.title ?? "";
    freshNew.run({ input: { from: agent, goal } });
    open.run({ input: true });
    return { kind: "opened", agent } as const;
  },
});
