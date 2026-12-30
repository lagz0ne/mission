import { resource } from "@tinkered/core";

import { board } from "@/board";
import { waitingAgents } from "@/board/order";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";

import { chatDoers } from "./doers";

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
      agent.labels.role !== "lead" &&
      agent.labels.role !== "doer" &&
      agent.labels["paseo.parent-agent-id"] === undefined;
    // a chat is scratch, or it is in its project's group
    const isScratch = (agent: Agent) =>
      agent.labels.role !== "lead" &&
      agent.labels.role !== "doer" &&
      agent.labels["paseo.parent-agent-id"] === undefined &&
      (agent.labels.purpose ?? "").trim() === "scratch";
    const inProject = (agent: Agent) =>
      agent.labels.role !== "lead" &&
      agent.labels.role !== "doer" &&
      agent.labels["paseo.parent-agent-id"] === undefined &&
      (agent.labels.purpose ?? "").trim() !== "scratch";
    const byNewest = (a: Agent, b: Agent) =>
      b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
    return {
      isChat,
      /** The order of a menu's rows: the newest made first, so none jumps as a chat talks. */
      byNewest,
      /** How many of these wait on a permission, for their group's head. */
      waits: (list: readonly Agent[]) =>
        list.filter((one) => one.asks?.length && one.status !== "closed").length,
      /** What a chat is for: its label `purpose`, trimmed; "" when it has none. */
      purposeOf: (agent: Agent) => (agent.labels.purpose ?? "").trim(),
      /** The scratch chats (purpose scratch), the newest made first: in no project's group, the menu's top. */
      scratch: (list: readonly Agent[]) => list.filter(isScratch).toSorted(byNewest),
      /** The chats by project: projects by name, the one with no project last; a project's chats newest made first. */
      groups: (list: readonly Agent[]): ChatGroup[] => {
        const chats = list.filter(inProject).toSorted(byNewest);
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

/**
 * The scratch chats (the human, 12-16: "no-man's land", "the category will be scratch, style to be slightly different
 * and always be on top"): chats with the purpose scratch, each in a throwaway folder (scratch.server.ts), live.
 */
export const scratchChats = resource({
  label: "chats.threads.scratch",
  config: {},
  depends: { list: agents, view: chatsView },
  factory: ({ list, view }) => view.scratch(list),
});

const missions = board.live.missions.where({});

/**
 * The agents that wait on a permission and have no row in a menu: a sub-agent, and a lead or a doer whose mission is
 * retired or not on this board, here or on a linked host. While each waits, the chats menu has a row that leads to it.
 * A mission's row marks its own lead and doers, and a project's head its Project chat (board/order.ts).
 */
export const strays = resource({
  label: "chats.threads.strays",
  config: {},
  depends: {
    waiting: waitingAgents({}),
    view: chatsView,
    rows: missions,
    state: board.live.status(missions),
  },
  factory: ({ waiting, view, rows, state }) => {
    // the board not read yet: each mission would look as if it had no row
    if (!["ready", "fault"].includes(state.get()?.status ?? "")) return [];

    const shown = [...rows.get()].filter((one) => !one.retired && one.slug !== "reporter");
    const marks = new Set(
      shown.flatMap((one) => [`${one.project}/${one.slug}`, `${one.project}/reporter`]),
    );
    const lost = waiting.get().filter(({ agent, server }) => {
      const { role, project, mission } = agent.labels;
      const marked = (role === "lead" || role === "doer") && marks.has(`${project}/${mission}`);
      return !marked && !(server === "" && view.isChat(agent));
    });
    return lost.sort((a, b) => view.byNewest(a.agent, b.agent));
  },
});

/** How many wait on a permission in the chats menu: the sum of the numbers on its groups, for the places' Chats icon. */
export const chatsWaiting = resource({
  label: "chats.threads.waiting",
  config: {},
  depends: {
    scratch: scratchChats({}),
    groups: chatGroups({}),
    strays: strays({}),
    doers: chatDoers({}),
    view: chatsView,
  },
  factory: ({ scratch, groups, strays, doers, view }) =>
    [scratch.get(), ...groups.get().map((one) => one.chats)].reduce(
      (sum, chats) => sum + view.waits(chats),
      strays.get().length + doers.get().filter((one) => one.state === "waiting-you").length,
    ),
});
