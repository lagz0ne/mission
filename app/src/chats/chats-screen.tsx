import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";

import { Age } from "@/board/mission-row";
import { AgentName } from "@/components/agent-name";
import { ChatScreen } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { NewAgent } from "@/paseo/new-agent";

import { NewScratch } from "./new-scratch";
import { PlacePanes, placeRow } from "./place-panes";
import { chatGroups, chatsView, scratchChats, strays } from "./threads";
import { WaitCount } from "./wait-count";

// The chats on no mission, their own place (the human, 12-15: "there should be a new item on the sidebar, that'll be
// for those chats, still be able to group by projects. The rest, render and everything, I guess they are the same"):
// a menu of them by Paseo project beside the chat, drawn as any agent's chat is (src/paseo/chat-screen.tsx). Wide, the
// menu is a column beside the chat; on a phone the menu is the page, and a chat lies over it with the way back. The
// chat swipes as a mission's does (the human, 12-15: "Non mission chat should be having same swiping gesture"): a swipe
// right shows the menu under it, the chat kept at the right edge; a swipe left on the menu, a tap on that edge or on a
// chat's row brings it back (src/chats/swipe.ts).

/** A project's name over its chats: as the missions menu's head, with no drag. */
const head =
  "flex h-8 items-center gap-2 border-b bg-primary/5 px-4 pt-1 font-mono text-xs font-medium text-primary shadow-[inset_2px_0_0_var(--color-primary)] select-none";

/**
 * The Scratch head (the human, 12-16: "the category will be scratch, style to be slightly different and always be on
 * top"): a project's head gone quiet, grey and dashed where a project's is the primary colour.
 */
const scratchHead =
  "flex h-8 items-center gap-2 border-b border-dashed max-sm:h-11 bg-muted/60 pr-2 pl-4 pt-1 font-mono text-xs font-medium text-muted-foreground shadow-[inset_2px_0_0_var(--color-muted-foreground)] select-none";

/**
 * One chat: its name in its state's tone (AgentName, no dot), what it is for. A tap opens it, on its host (`server`) when
 * it is on a linked one; the one on screen is marked.
 */
function ChatRow({ chat, server = "" }: { chat: Agent; server?: string }) {
  const view = useResource(chatsView);
  const purpose = view.purposeOf(chat);
  const to = server
    ? ({ to: "/hosts/$server/a/$agent", params: { server, agent: chat.id } } as const)
    : ({ to: "/chats/$agent", params: { agent: chat.id } } as const);
  return (
    <li className={placeRow}>
      <Link
        {...to}
        data-chat={chat.id}
        className="flex min-w-0 flex-1 flex-col gap-1 px-4 py-2.5 text-sm"
      >
        <span className="flex min-w-0 items-center gap-2">
          <AgentName agent={chat} />
          {purpose && purpose !== "scratch" ? (
            <span className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {purpose}
            </span>
          ) : null}
        </span>
        <span className="flex min-h-5 items-center gap-2 text-xs text-muted-foreground">
          <span className="flex-1 truncate">
            {[chat.provider, chat.model].filter(Boolean).join(" · ")}
          </span>
          <Age at={chat.updatedAt} />
        </span>
      </Link>
    </li>
  );
}

/** The scratch chats, always the menu's first group, even with none: its head starts one. */
function ScratchGroup() {
  const chats = useData(scratchChats({}));
  const view = useResource(chatsView);
  return (
    <section aria-label="Scratch" data-scratch="" className="bg-muted/20">
      <div className={scratchHead}>
        <h3>Scratch</h3>
        <WaitCount n={view.waits(chats)} />
        <NewScratch />
      </div>
      {chats.length === 0 ? (
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">
          Throwaway chats, each in a folder of its own.
        </p>
      ) : (
        <ul>
          {chats.map((chat) => (
            <ChatRow key={chat.id} chat={chat} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The agents that wait on a permission and have a row in no menu (strays), while they wait; none: no group. */
function Strays() {
  const waiting = useData(strays({}));
  return waiting.length === 0 ? null : (
    <section aria-label="Waits on you" data-strays="">
      <h3 className={head}>
        <span className="truncate">Other agents</span>
        <WaitCount n={waiting.length} />
      </h3>
      <ul>
        {waiting.map(({ agent, server }) => (
          <ChatRow key={agent.id} chat={agent} server={server} />
        ))}
      </ul>
    </section>
  );
}

function ChatList() {
  const groups = useData(chatGroups({}));
  const view = useResource(chatsView);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ScratchGroup />
      <Strays />
      {groups.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">No chats in a project yet.</p>
      ) : (
        groups.map((group) => (
          <section key={group.project} aria-label={group.project || "No project"}>
            <h3 className={head}>
              <span className="truncate">{group.project || "No project"}</span>
              <WaitCount n={view.waits(group.chats)} />
            </h3>
            <ul>
              {group.chats.map((chat) => (
                <ChatRow key={chat.id} chat={chat} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

export function ChatsScreen({ agent = "" }: { agent?: string }) {
  return (
    <PlacePanes title="Chats" action={<NewAgent place="chats" />} list={<ChatList />}>
      {agent ? <ChatScreen agent={agent} home="chats" /> : null}
    </PlacePanes>
  );
}
