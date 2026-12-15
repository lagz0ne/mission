import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { cn } from "cn";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ChatScreen } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { NewAgent } from "@/paseo/new-agent";

import { chatGroups, chatsView } from "./threads";

// The chats on no mission, their own place (the human, 12-15: "there should be a new item on the sidebar, that'll be
// for those chats, still be able to group by projects. The rest, render and everything, I guess they are the same"):
// a menu of them by Paseo project beside the chat, drawn as any agent's chat is (src/paseo/chat-screen.tsx). Wide, the
// menu is a column beside the chat; on a phone the menu is the page, and a chat is a page over it with the way back.

/** An agent's state as a dot: running, waits on the human, failed, or at rest. */
const dots: Record<string, string> = {
  running: "bg-leg-now",
  error: "bg-destructive",
  initializing: "bg-leg-next",
};

/** A project's name over its chats: as the missions menu's head, with no drag. */
const head =
  "flex h-8 items-center gap-2 border-b bg-primary/5 px-4 pt-1 font-mono text-xs font-medium text-primary shadow-[inset_2px_0_0_var(--color-primary)] select-none";

/** One chat: its state, its name, what it is for. A tap opens it; the one on screen is marked. */
function ChatRow({ chat }: { chat: Agent }) {
  const view = useResource(chatsView);
  const purpose = view.purposeOf(chat);
  return (
    <li>
      <Link
        to="/chats/$agent"
        params={{ agent: chat.id }}
        data-chat={chat.id}
        className="flex h-10 items-center gap-2.5 border-b px-4 text-sm hover:bg-muted data-[status=active]:bg-accent data-[status=active]:font-medium"
      >
        <span
          role="img"
          aria-label={chat.attention ? "Waits on you" : chat.status}
          className={cn(
            "size-2 shrink-0 rounded-full",
            chat.attention ? "bg-leg-ask" : (dots[chat.status] ?? "bg-muted-foreground/40"),
          )}
        />
        <span className="min-w-0 flex-1 truncate">{chat.title || "Untitled"}</span>
        {purpose ? (
          <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {purpose}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** The chats on no mission by project; a chat in no project last. `open`: a chat is on screen (a phone hides the menu). */
function ChatsMenu({ open }: { open: boolean }) {
  const groups = useData(chatGroups({}));
  return (
    <nav
      aria-label="Chats menu"
      className={cn(
        "flex min-h-0 flex-col border-r bg-background sm:w-(--menu-w,20rem) sm:shrink-0 sm:bg-card",
        open ? "max-sm:hidden" : "max-sm:flex-1",
      )}
    >
      <div className="flex h-12 shrink-0 items-center border-b pr-2 pl-4 text-sm sm:h-11">
        <Link
          to="/"
          aria-label="Back to the missions"
          className="mr-2 text-muted-foreground hover:text-foreground sm:hidden"
        >
          Missions
        </Link>
        <h2 className="font-medium">Chats</h2>
        <span className="ml-auto">
          <NewAgent place="chats" />
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">No chats outside the missions.</p>
        ) : (
          groups.map((group) => (
            <section key={group.project} aria-label={group.project || "No project"}>
              <h3 className={head}>{group.project || "No project"}</h3>
              <ul>
                {group.chats.map((chat) => (
                  <ChatRow key={chat.id} chat={chat} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </nav>
  );
}

/** The chats' place: the menu, and beside it the chat on screen, or a word to pick one. */
export function ChatsScreen({ agent = "" }: { agent?: string }) {
  return (
    <div className="flex min-h-0 flex-1">
      <ChatsMenu open={agent !== ""} />
      <div className={cn("flex min-w-0 flex-1 flex-col", agent === "" && "max-sm:hidden")}>
        {agent === "" ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Chats</EmptyTitle>
              <EmptyDescription>Pick a chat from the menu, or start a new one.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ChatScreen agent={agent} home="chats" />
        )}
      </div>
    </div>
  );
}
