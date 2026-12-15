import { resource } from "@tinkered/core";

import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";

// The chats on no mission (the human, 12-15: "enabling the rest of chat threads for agents from paseo so they can have
// a place"; then "a new item on the sidebar, that'll be for those chats, still be able to group by projects"). A chat
// is an agent that is no mission's lead (labels role=lead) and no sub-agent (Paseo's label paseo.parent-agent-id: it
// shows under its parent). What a chat is for is its Paseo label `purpose`, set by `paseo run --label purpose=<word>`
// or `paseo agent update <id> --label purpose=<word>`. The places stay: projects by name, a project's chats newest
// made first, so the menu does not jump when a chat talks (as the missions menu, src/chats/menu-groups.tsx).

/** One project's chats, the newest made first. A chat in no Paseo project has the project "". */
export type ChatGroup = { project: string; chats: readonly Agent[] };

/** Which agents are chats, what each is for, and the chats by project. */
export const chatsView = resource({
  label: "chats.threads.view",
  depends: {},
  factory: () => {
    const isChat = (agent: Agent) =>
      agent.labels.role !== "lead" && agent.labels["paseo.parent-agent-id"] === undefined;
    return {
      isChat,
      /** What a chat is for: its label `purpose`, trimmed; "" when it has none. */
      purposeOf: (agent: Agent) => (agent.labels.purpose ?? "").trim(),
      /** The chats by project: projects by name, the one with no project last; a project's chats newest made first. */
      groups: (list: readonly Agent[]): ChatGroup[] => {
        const chats = list
          .filter(isChat)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
        return [...new Set(chats.map((one) => one.project))]
          .sort((a, b) => Number(a === "") - Number(b === "") || a.localeCompare(b))
          .map((project) => ({ project, chats: chats.filter((one) => one.project === project) }));
      },
    };
  },
});

/** The chats on no mission by project, live as the agents change. */
export const chatGroups = resource({
  label: "chats.threads",
  config: {},
  depends: { list: agents, view: chatsView },
  factory: ({ list, view }) => view.groups(list),
});
