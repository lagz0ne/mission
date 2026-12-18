import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { AgentName } from "@/components/agent-name";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ChatScreen } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { NewAgent } from "@/paseo/new-agent";
import { BackLink } from "@/shell/back-swipe";

import { NewScratch } from "./new-scratch";
import { swipe } from "./swipe";
import { chatGroups, chatsView, scratchChats } from "./threads";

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

/** One chat: its name in its state's tone (AgentName, no dot), what it is for. A tap opens it; the one on screen is marked. */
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
        <AgentName agent={chat} />
        {purpose && purpose !== "scratch" ? (
          <span className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {purpose}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** The scratch chats, always the menu's first group, even with none: its head starts one. */
function ScratchGroup() {
  const chats = useData(scratchChats({}));
  return (
    <section aria-label="Scratch" data-scratch="" className="bg-muted/20">
      <div className={scratchHead}>
        <h3>Scratch</h3>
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

/**
 * The chats on no mission by project; a chat in no project last. `open`: a chat is on screen; on a phone the menu then
 * lies under it, hidden until the chat moves (style.css, data-under), and a finger to the left takes the chat back.
 */
function ChatsMenu({ open }: { open: boolean }) {
  const groups = useData(chatGroups({}));
  const swiper = useResource(swipe);
  return (
    <nav
      aria-label="Chats menu"
      data-under={open ? "" : undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-col border-r bg-background sm:w-(--menu-w,20rem) sm:shrink-0 sm:bg-card",
        open
          ? "max-sm:invisible max-sm:fixed max-sm:inset-y-0 max-sm:left-0 max-sm:right-14 max-sm:pt-[env(safe-area-inset-top)]"
          : "max-sm:flex-1",
      )}
      // the chat is the menu's next sibling (ChatsScreen)
      onTouchStartCapture={open ? swiper.begin : undefined}
      onTouchCancel={open ? swiper.cancel : undefined}
      onTouchMove={(event) => {
        if (!open) return;
        const strip = event.currentTarget.nextElementSibling;
        if (strip instanceof HTMLElement) swiper.pull(event, strip);
      }}
      onTouchEnd={(event) => {
        if (!open) return;
        const strip = event.currentTarget.nextElementSibling;
        if (strip instanceof HTMLElement) swiper.drop(event, strip);
      }}
      onClickCapture={(event) => {
        // a chat's row goes to it: the chat slides back over the menu as it goes
        if (event.target instanceof Element && event.target.closest("a")) {
          swiper.shut(event.currentTarget.nextElementSibling);
        }
      }}
    >
      <div className="flex h-12 shrink-0 items-center border-b pr-2 pl-4 text-sm sm:h-11">
        {open ? (
          <button
            type="button"
            aria-label="Back to the chat"
            className="-ml-2 mr-1 grid size-10 place-items-center rounded-md text-muted-foreground hover:text-foreground sm:hidden"
            onClick={(event) =>
              swiper.shut(event.currentTarget.closest("nav")?.nextElementSibling ?? null)
            }
          >
            <ChevronRight className="size-5" />
          </button>
        ) : (
          <BackLink />
        )}
        <h2 className="font-medium">Chats</h2>
        <span className="ml-auto">
          <NewAgent place="chats" />
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ScratchGroup />
        {groups.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">No chats in a project yet.</p>
        ) : (
          groups.map((group) => (
            <section key={group.project} aria-label={group.project || "No project"}>
              <h3 className={head}>
                <span className="truncate">{group.project || "No project"}</span>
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
    </nav>
  );
}

/**
 * The chat over the menu on a phone, as a mission's chat lies over the missions menu: back (a swipe right) the chat
 * follows the finger and rests at the right edge, the menu under it; a tap on that edge brings it back. Wide, the menu
 * is a column beside it: a finger moves nothing aside.
 */
function ChatStrip({ children }: { children: ReactNode }) {
  const swiper = useResource(swipe);
  return (
    <div
      data-swipe
      className="relative z-10 flex min-w-0 flex-1 touch-pan-y flex-col bg-background"
      onTouchStart={(event) => {
        if (!matchMedia("(min-width: 40rem)").matches) swiper.begin(event);
      }}
      onTouchCancel={swiper.cancel}
      onTouchMove={(event) => swiper.drag(event, true)}
      onTouchEnd={(event) => swiper.fold(event, true) || swiper.spring(event)}
      onClickCapture={(event) => {
        // with the menu open, a tap on the chat at the edge brings it back, and does nothing else
        if (!event.currentTarget.hasAttribute("data-menu")) return;
        event.preventDefault();
        event.stopPropagation();
        swiper.shut(event.currentTarget);
      }}
    >
      {children}
    </div>
  );
}

/** The chats' place: the menu, and beside it the chat on screen, or a word to pick one. */
export function ChatsScreen({ agent = "" }: { agent?: string }) {
  if (agent !== "") {
    return (
      <div className="flex min-h-0 flex-1">
        <ChatsMenu open />
        <ChatStrip>
          <ChatScreen agent={agent} home="chats" />
        </ChatStrip>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <ChatsMenu open={false} />
      <div className="flex min-w-0 flex-1 flex-col max-sm:hidden">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Chats</EmptyTitle>
            <EmptyDescription>Pick a chat from the menu, or start a new one.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    </div>
  );
}
