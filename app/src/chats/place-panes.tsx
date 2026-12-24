import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import type { ReactNode } from "react";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { selectedRow } from "@/shell/selected";
import { menu, panes, setMenu } from "@/shell/state";

import { Splitter } from "./splitter";
import { swipe } from "./swipe";

export const placeRow = "flex min-w-0 items-center border-b hover:bg-muted/60 " + selectedRow;

/** The places with a menu and a detail, each with the word for one of its items. */
const nouns = {
  Chats: "a chat",
  Terminals: "a terminal",
  Accounts: "an account",
  Harnesses: "a harness",
} as const;

type PaneTitle = keyof typeof nouns;

export function PlaceFrame({ children }: { children: ReactNode }) {
  const widths = useData(panes);

  return (
    <div
      data-panes
      // the panes' widths as the tab kept them (Splitter): the menu's here, the brief's in its pane
      ref={(node) => {
        node?.style.setProperty("--menu-w", `${widths.menu}px`);
        node?.style.setProperty("--brief-w", `${widths.brief}px`);
      }}
      className="flex min-h-0 flex-1"
    >
      {children}
    </div>
  );
}

/**
 * How the menu sits wide, so no pane is squeezed (the human, 12-14: "some min width so even on destkop, the app cannot
 * be over squeezed"). Shut: folded. Split, a lead's: folded, so its chat and brief fit side by side. Narrow, no lead:
 * folded below lg, where it would leave the brief less than 30rem. Open by hand: a column from lg, folded below (so a
 * kept open never covers the chat). Over, opened just now: a column from lg; below, it lies over the screen beside the
 * Rail. The Rail reads `data-fold` to show the mission folded (src/shell/rail.tsx).
 */
const folds = {
  shut: "md:hidden",
  split: "md:hidden",
  narrow: "md:max-lg:hidden",
  open: "md:max-lg:hidden",
  over: "md:max-lg:fixed md:max-lg:inset-y-0 md:max-lg:left-12 md:max-lg:z-30 md:max-lg:shadow-lg",
} as const;

/** Detail sits immediately after its menu, so a swipe can move it without remounting the session. */
export function PlaceMenu({
  title,
  action,
  children,
  back,
  shape,
  selected = true,
}: {
  title: "Missions" | PaneTitle;
  action: ReactNode;
  children: ReactNode;
  back?: ReactNode;
  shape?: keyof typeof folds;
  selected?: boolean;
}) {
  const swiper = useResource(swipe);
  const fold = useData(menu);
  const pick = useRun(setMenu);
  const menuStyle = () =>
    cn(
      "flex min-h-0 min-w-0 flex-col border-r bg-background",
      shape
        ? [
            "invisible fixed inset-y-0 left-0 right-14 pt-[env(safe-area-inset-top)] md:visible md:pt-0 md:relative md:w-(--menu-w,20rem) md:shrink-0 md:bg-card",
            folds[shape],
          ]
        : [
            "sm:relative sm:w-(--menu-w,20rem) sm:shrink-0 sm:bg-card",
            selected
              ? "max-sm:invisible max-sm:fixed max-sm:inset-y-0 max-sm:left-0 max-sm:right-14 max-sm:pt-[env(safe-area-inset-top)]"
              : "max-sm:flex-1",
            selected && fold === "shut" && "sm:hidden",
          ],
    );
  return (
    <nav
      aria-label={title + " menu"}
      data-under={selected ? "" : undefined}
      data-fold={shape}
      data-place-menu={selected && !shape ? title : undefined}
      className={menuStyle()}
      onTouchStartCapture={selected ? swiper.begin : undefined}
      onTouchCancel={selected ? swiper.cancel : undefined}
      onTouchMove={(event) => {
        const strip = event.currentTarget.nextElementSibling;
        if (selected && strip instanceof HTMLElement) swiper.pull(event, strip);
      }}
      onTouchEnd={(event) => {
        const strip = event.currentTarget.nextElementSibling;
        if (selected && strip instanceof HTMLElement) swiper.drop(event, strip);
      }}
      onClickCapture={(event) => {
        const link = event.target instanceof Element && event.target.closest("a");
        if (selected && link) {
          // Another mission can wait for its first chat page. Keep the current one at the edge
          // until Strip commits the destination. A tap on the current row still closes it here.
          const switching =
            title === "Missions" &&
            link.closest("[data-mission]") &&
            !link.hasAttribute("aria-current");
          if (!switching) swiper.shut(event.currentTarget.nextElementSibling);
          if (fold === "over") pick.run({ input: "open" });
        }
      }}
    >
      <div className="flex shrink-0 items-center text-sm max-sm:order-last max-sm:border-t sm:h-12 sm:border-b sm:pr-2 sm:pl-4 md:h-11">
        {back}
        <h2 className="hidden font-medium sm:block">{title}</h2>
        <span className="max-sm:w-full sm:ml-auto">{action}</span>
      </div>
      {children}
      <Splitter
        pane="menu"
        label={"Resize the " + title.toLowerCase()}
        className="-right-1 hidden lg:block"
      />
    </nav>
  );
}

function PlaceStrip({ children }: { children: ReactNode }) {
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
        // with the menu open, a tap on the detail at the edge brings it back, and does nothing else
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

export function PlacePanes({
  title,
  action,
  list,
  children,
  hint,
  overview,
}: {
  title: PaneTitle;
  action: ReactNode;
  list: ReactNode;
  children?: ReactNode;
  /** what the empty side says wide, when no item is picked */
  hint?: ReactNode;
  overview?: ReactNode;
}) {
  const noun = nouns[title];
  return (
    <PlaceFrame>
      <PlaceMenu title={title} action={action} selected={Boolean(children)}>
        {list}
      </PlaceMenu>
      {children ? (
        <PlaceStrip>{children}</PlaceStrip>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col max-sm:hidden">
          {overview ?? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{title}</EmptyTitle>
                <EmptyDescription>
                  {hint ?? `Pick ${noun} from the menu, or start a new one.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      )}
    </PlaceFrame>
  );
}
