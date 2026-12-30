import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight, CircleAlert, MessageSquareWarning } from "lucide-react";

import { Age } from "@/board/mission-row";
import { AgentName } from "@/components/agent-name";
import { numberBox } from "@/components/number-box";
import { ChatScreen } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { NewAgent } from "@/paseo/new-agent";

import {
  type ChatDoer,
  chatDoers,
  type ChatEntry,
  idleDoersOpen,
  mixChats,
  toggleIdleDoers,
} from "./doers";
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

/** A doer's mission key, with its linked host on the right when it is not here. */
function DoerHead({ doer }: { doer: Pick<ChatDoer, "key" | "host"> }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="truncate font-mono text-[10px] text-muted-foreground">{doer.key}</span>
      {doer.host ? (
        <span
          data-doer-host={doer.host}
          className="ml-auto shrink-0 truncate font-mono text-[10px] text-muted-foreground/70"
        >
          <span className="sr-only">on </span>
          {doer.host}
        </span>
      ) : null}
    </span>
  );
}

/** The state on a doer row: red only for Waiting for you; waiting for the lead, working and error each keep their own
 *  quiet tone and word. */
function DoerState({ doer }: { doer: ChatDoer }) {
  const ink =
    doer.state === "waiting-you"
      ? "font-medium text-signal-text"
      : doer.state === "working"
        ? "font-medium text-working"
        : doer.state === "waiting-lead"
          ? "font-medium text-muted-foreground"
          : "font-medium text-foreground";
  return (
    <span
      data-doer-state-label={doer.state}
      className={cn("inline-flex min-w-0 items-center gap-1", ink)}
    >
      {doer.state === "waiting-you" ? (
        <MessageSquareWarning data-waits aria-hidden className="size-3.5 shrink-0" />
      ) : null}
      {doer.state === "error" ? (
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      ) : null}
      <span className="truncate">{doer.label}</span>
    </span>
  );
}

/** One open doer: its mission key over its short work title, then its state and age, opening its own chat in one tap. */
function DoerRow({ doer, nested = false }: { doer: ChatDoer; nested?: boolean }) {
  const to = doer.server
    ? ({
        to: "/hosts/$server/a/$agent",
        params: { server: doer.server, agent: doer.agent.id },
      } as const)
    : ({ to: "/chats/$agent", params: { agent: doer.agent.id } } as const);
  return (
    <li className={placeRow}>
      <Link
        {...to}
        data-doer={doer.agent.id}
        data-doer-server={doer.server}
        data-doer-key={doer.key}
        data-doer-state={doer.state}
        aria-label={`Doer ${doer.slot}: ${doer.key} — ${doer.title}, ${doer.label}${doer.host ? `, on ${doer.host}` : ""}`}
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-1 py-2.5 pr-4 text-sm",
          nested ? "pl-7" : "pl-4",
        )}
      >
        <span className="flex min-w-0 flex-1 items-start gap-2">
          <span
            data-doer-slot={doer.slot}
            aria-hidden
            className={cn(
              numberBox,
              "mt-0.5 h-4 min-w-4 shrink-0 px-1 text-[10px]",
            )}
          >
            {doer.slot}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <DoerHead doer={doer} />
            <span className="truncate text-foreground" title={doer.title}>
              {doer.title}
            </span>
            <span className="flex min-h-5 items-center gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1">
                <DoerState doer={doer} />
              </span>
              <Age at={doer.at} />
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Several idle doers of one mission: one folded row saying "2 idle" once; a tap opens its direct choices. */
function IdleGroup({
  entry,
  open,
  onToggle,
}: {
  entry: Extract<ChatEntry, { kind: "idle" }>;
  open: boolean;
  onToggle: () => void;
}) {
  const id = `doer-idle-${entry.key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  return (
    <li className={placeRow} data-doer-group={entry.key}>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          data-doer-toggle={entry.key}
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex w-full min-w-0 flex-col gap-1 px-4 py-2.5 text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <DoerHead doer={entry} />
          <span className="truncate text-foreground" title={entry.title}>
            {entry.title}
          </span>
          <span className="flex min-h-5 items-center gap-2 text-xs text-muted-foreground">
            <span
              data-doer-state-label="idle-count"
              className="min-w-0 flex-1 truncate font-medium text-muted-foreground"
            >
              {entry.doers.length} idle
            </span>
            <Age at={entry.at} />
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                open && "rotate-90",
              )}
            />
          </span>
        </button>
        {open ? (
          <ul id={id} data-doer-idle-list={entry.key} className="border-t bg-muted/20">
            {entry.doers.map((doer) => (
              <DoerRow key={`${doer.server}:${doer.agent.id}`} doer={doer} nested />
            ))}
          </ul>
        ) : null}
      </div>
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
          <ChatRow key={`${server}:${agent.id}`} chat={agent} server={server} />
        ))}
      </ul>
    </section>
  );
}

/** One row of a project's Chats list. */
function ListEntry({
  entry,
  open,
  toggle,
}: {
  entry: ChatEntry;
  open: boolean;
  toggle: (key: string) => void;
}) {
  if (entry.kind === "chat") return <ChatRow chat={entry.chat} />;

  if (entry.kind === "doer") return <DoerRow doer={entry.doer} />;

  return <IdleGroup entry={entry} open={open} onToggle={() => toggle(entry.key)} />;
}

function ChatList() {
  const groups = useData(chatGroups({}));
  const doers = useData(chatDoers({}));
  const view = useResource(chatsView);
  const mix = useResource(mixChats);
  const openGroups = useData(idleDoersOpen);
  const toggleGroup = useRun(toggleIdleDoers);
  const mixed = mix(groups, doers);
  const toggle = (key: string) => toggleGroup.run({ input: { key } });
  const waitsOf = (entries: readonly ChatEntry[]): number => {
    let count = 0;
    for (const entry of entries) {
      if (entry.kind === "chat") count += view.waits([entry.chat]);
      else if (entry.kind === "doer" && entry.doer.state === "waiting-you") count += 1;
    }

    return count;
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ScratchGroup />
      <Strays />
      {mixed.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">No chats in a project yet.</p>
      ) : (
        mixed.map((group) => (
          <section key={group.project} aria-label={group.project || "No project"}>
            <h3 className={head}>
              <span className="truncate">{group.project || "No project"}</span>
              <WaitCount n={waitsOf(group.entries)} />
            </h3>
            <ul>
              {group.entries.map((entry) => (
                <ListEntry
                  key={entry.id}
                  entry={entry}
                  open={openGroups[entry.kind === "idle" ? entry.key : ""] === true}
                  toggle={toggle}
                />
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
