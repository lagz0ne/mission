import { ContextMenu } from "@base-ui/react/context-menu";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowDown, ArrowUp, ClipboardCopy, MessageSquare, ScrollText, Search } from "lucide-react";
import type { ReactNode } from "react";

import { showDoer } from "@/chats/pair";
import { swipe } from "@/chats/swipe";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { finds, toggleFind } from "@/paseo/find";
import { leadOf } from "@/paseo/lead-of";
import { MoveEntry } from "@/paseo/move-entry";
import { setChat } from "@/shell/state";

import { board } from "./index";
import { LeadControls, RetireAsk, StopAsk } from "./life";
import { groupsOf, moveMission } from "./order";

// A mission's line, held (a long press on a phone, a right click on a computer): a menu of what to do with it at once
// (the human, 12-13: "holding should pop the menu to quickly access"). Base UI's ContextMenu opens on both and keeps
// the focus inside it; a move of the finger before 500 ms is a scroll, not a hold.

/** The class of each item: a line of 40 px a finger can take, its icon before its words; off, faded. */
const item =
  "flex h-10 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm outline-hidden select-none data-disabled:opacity-50 data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground";

/**
 * Move up and Move down in its project's group: a phone has no drag (the menu's order, src/board/order.ts; the human,
 * 12-14: "static position and can change position"). At the group's top or end, the way it cannot go is off.
 */
function MoveItems({ project, slug }: { project: string; slug: string }) {
  const groups = useData(groupsOf({}));
  const move = useRun(moveMission);
  const shown =
    [...groups.active, ...groups.older].find(
      (one) => one.project === project && one.missions.includes(slug),
    )?.missions ?? [];
  const full = (groups.all.find((one) => one.project === project)?.missions ?? []).filter(
    (one) => one !== slug,
  );
  const at = shown.indexOf(slug);

  return (
    <>
      <ContextMenu.Item
        className={item}
        disabled={at <= 0}
        onClick={() =>
          move.run({ input: { project, slug, to: full.indexOf(shown[at - 1] ?? "") } })
        }
      >
        <ArrowUp />
        Move up
      </ContextMenu.Item>
      <ContextMenu.Item
        className={item}
        disabled={at < 0 || at >= shown.length - 1}
        onClick={() =>
          move.run({ input: { project, slug, to: full.indexOf(shown[at + 1] ?? "") + 1 } })
        }
      >
        <ArrowDown />
        Move down
      </ContextMenu.Item>
    </>
  );
}

/**
 * The box of the line's cells, as the trigger, and the menu it holds: the chat, find in it (with a lead: the human,
 * 12-13, "Bring find-in-chat back somewhere less visible"), the brief, the key copied; then its lead's admin, as the brief's foot.
 */
export function RowMenu({
  project,
  slug,
  className,
  children,
}: {
  project: string;
  slug: string;
  /** the box of the line's cells: the same as the one that stands in until this loads (mission-row.tsx) */
  className: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const swiper = useResource(swipe);
  const chat = useRun(setChat);
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  // where the ledger names its lead (xr-s8): with each host's reach, as the foot reads it (life.tsx), so they agree
  const hosts = useData(bridge.live.farReach);
  const ledgerRow = useData(board.live.missions.of({ project, slug }));
  // its ledger not read yet: null, not known
  const pick = useData(
    agents,
    (list) =>
      leads.of({
        project,
        slug,
        agents: list,
        far: farLeads,
        reach,
        host: ledgerRow ? ledgerRow.host : null,
        hosts,
      }),
    leads.same,
  );
  const lead = leads.homeOf(pick)?.id ?? "";
  const finding = useData(finds.of({ agent: lead }));
  const find = useRun(toggleFind);
  const see = useRun(showDoer);
  const params = { project, slug };

  return (
    <>
      <ContextMenu.Root>
        {/* the box of the line's cells, padding and all, as it stood before this loaded: the line stays the mission
            row's own, and a hold anywhere on it lands in the trigger */}
        <ContextMenu.Trigger className={className}>{children}</ContextMenu.Trigger>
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
                    // the lead's chat, which this finds in: a doer shown full screen over it shuts
                    see.run({ input: { key: `${project}/${slug}`, how: "" } });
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
                  // the route opens the chat as it enters (src/routes.tsx), so the brief goes after it; a navigation a
                  // later one took over resolves too, so only while the tab is still on this mission's route: the
                  // router's match, as a path with a trailing slash or a search is this mission too (an exact match
                  // fails on the slash; the route has no children, so fuzzy adds no other page). The match alone is
                  // safe: navigate settles only once the router is idle, so the resolved location is the latest one
                  void navigate({ to: "/m/$project/$slug", params }).then(() => {
                    const here = router.matchRoute(
                      { to: "/m/$project/$slug", params },
                      { fuzzy: true, includeSearch: false },
                    );
                    if (here) chat.run({ input: false });
                  });
                }}
              >
                <ScrollText />
                The brief
              </ContextMenu.Item>
              <ContextMenu.Item
                className={item}
                onClick={() => void navigator.clipboard?.writeText(`${project}/${slug}`)}
              >
                <ClipboardCopy />
                Copy {project}/{slug}
              </ContextMenu.Item>
              <MoveEntry project={project} slug={slug} />
              <MoveItems project={project} slug={slug} />
              {/* what to do with its lead, as the brief's foot: start one, or stop its turn; retire */}
              <ContextMenu.Separator className="-mx-1 my-1 h-px bg-border" />
              <LeadControls
                project={project}
                slug={slug}
                look={{
                  kind: "menu",
                  Item: ContextMenu.Item,
                  Separator: ContextMenu.Separator,
                  className: item,
                }}
              />
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {/* Stop's and retire's questions, outside the menu: the menu shuts as one opens (src/board/admin.ts) */}
      <StopAsk project={project} slug={slug} />
      <RetireAsk project={project} slug={slug} />
    </>
  );
}
