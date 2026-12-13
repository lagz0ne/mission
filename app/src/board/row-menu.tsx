import { ContextMenu } from "@base-ui/react/context-menu";
import { useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ClipboardCopy, MessageSquare, PanelRight, ScrollText, Search } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { swipe } from "@/chats/swipe";
import { agents } from "@/paseo/chat";
import { finds, toggleFind } from "@/paseo/find";
import { setChat, setPanel } from "@/shell/state";

// A mission's line, held (a long press on a phone, a right click on a computer): a menu of what to do with it at once
// (the human, 12-13: "holding should pop the menu to quickly access"). Base UI's ContextMenu opens on both and keeps
// the focus inside it; a move of the finger before 500 ms is a scroll, not a hold.

/** The class of each item: a line of 40 px a finger can take, its icon before its words. */
const item =
  "flex h-10 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground";

/**
 * The line, as the trigger, and the menu it holds: the chat, find in it (with a lead: the human, 12-13, "Bring
 * find-in-chat back somewhere less visible"), the brief, every leg, the key copied.
 */
export function RowMenu({
  project,
  slug,
  row,
  children,
}: {
  project: string;
  slug: string;
  row: ReactElement;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const swiper = useResource(swipe);
  const chat = useRun(setChat);
  const panel = useRun(setPanel);
  const lead = useData(
    agents,
    (list) =>
      list.find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === project &&
          agent.labels.mission === slug &&
          agent.status !== "closed",
      )?.id ?? "",
  );
  const finding = useData(finds.of({ agent: lead }));
  const find = useRun(toggleFind);
  const params = { project, slug };

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={row}>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-none">
          <ContextMenu.Popup
            aria-label={`${project}/${slug}`}
            className="min-w-48 origin-(--transform-origin) rounded-lg bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 duration-150 ease-out outline-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
            onClick={() => swiper.shut(document.querySelector("[data-swipe]"))}
          >
            <ContextMenu.Item
              className={item}
              onClick={() => {
                chat.run({ input: true });
                void navigate({ to: "/m/$project/$slug", params });
              }}
            >
              <MessageSquare />
              The chat
            </ContextMenu.Item>
            {lead ? (
              <ContextMenu.Item
                className={item}
                onClick={() => {
                  chat.run({ input: true });
                  if (!finding) find.run({ input: { agent: lead } });
                  void navigate({ to: "/m/$project/$slug", params });
                }}
              >
                <Search />
                Find in chat
              </ContextMenu.Item>
            ) : null}
            <ContextMenu.Item
              className={item}
              onClick={() => {
                chat.run({ input: false });
                void navigate({ to: "/m/$project/$slug", params });
              }}
            >
              <ScrollText />
              The brief
            </ContextMenu.Item>
            <ContextMenu.Item
              className={item}
              onClick={() => {
                panel.run({ input: true });
                void navigate({ to: "/m/$project/$slug", params });
              }}
            >
              <PanelRight />
              All legs
            </ContextMenu.Item>
            <ContextMenu.Item
              className={item}
              onClick={() => void navigator.clipboard?.writeText(`${project}/${slug}`)}
            >
              <ClipboardCopy />
              Copy {project}/{slug}
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
