import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { Cpu, Hand, KeyRound, MessageCircleMore, Rocket, Settings, Terminal } from "lucide-react";
import type { MouseEvent } from "react";

import { Logo } from "@/brand/logo";
import { swipe } from "@/chats/swipe";
import { Tip } from "@/components/tip";

import { onePlace } from "./one-place";
import { selectedPlace } from "./selected";
import { setMenu } from "./state";

/** Both menus use the same names, order and icons (the human, 12-21: the icons on mobile and web were not the same).
 *  Settings stays at the foot of the desktop rail. */
const places = [
  { to: "/chats", label: "Chats", Icon: MessageCircleMore },
  { to: "/asks", label: "Asks", Icon: Hand },
  { to: "/terminals", label: "Terminals", Icon: Terminal },
  { to: "/accounts", label: "Accounts", Icon: KeyRound },
  ...(onePlace ? [] : ([{ to: "/harnesses", label: "Harnesses", Icon: Cpu }] as const)),
] as const;

const settings = {
  to: "/settings",
  label: "Settings",
  Icon: Settings,
} as const;

/**
 * The item of each page, the first that matches: each item owns its own path and the paths under it. Pages with no item
 * of their own show the item they belong to: a mission (with any panel open) is Missions; an agent's chat,
 * here or on a host, is Chats; a workspace's terminals are Terminals, its files Missions (a file opens full from a
 * mission's chat); a host and a plugin's screen are Settings.
 */
const owners = [
  [/^\/$/, "/"],
  [/^\/m(\/|$)/, "/"],
  [/^\/asks(\/|$)/, "/asks"],
  [/^\/(chats|agents)(\/|$)/, "/chats"],
  [/^\/hosts\/[^/]+\/a(\/|$)/, "/chats"],
  [/^\/workspaces\/[^/]+\/terminals(\/|$)/, "/terminals"],
  [/^\/workspaces(\/|$)/, "/"],
  [/^\/terminals(\/|$)/, "/terminals"],
  [/^\/(accounts|engines)(\/|$)/, "/accounts"],
  [/^\/harnesses(\/|$)/, "/harnesses"],
  [/^\/(settings|hosts|plugins)(\/|$)/, "/settings"],
] as const;

/** current: the item of the open page (owners), the same on the rail and the dock: one selected item at a time. */
function RailLink({
  place,
  current,
}: {
  place: (typeof places)[number] | typeof settings;
  current?: string;
}) {
  const { to, label, Icon } = place;
  const fold = useRun(setMenu);
  return (
    <Tip label={label} keys={to === "/settings" ? "settings" : undefined} side="right">
      <Link
        to={to}
        aria-label={label}
        aria-current={current === to ? "page" : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const list = document.querySelector('[data-place-menu="' + label + '"]');
          if (!list) return;
          event.preventDefault();
          fold.run({ input: getComputedStyle(list).display === "none" ? "open" : "shut" });
        }}
        className={cn(
          "grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          selectedPlace,
        )}
      >
        <Icon className="size-4" />
      </Link>
    </Tip>
  );
}

const destinations = [{ to: "/", label: "Missions", Icon: Rocket }, ...places, settings] as const;

/** The phone dock belongs to the frame and stays still when a screen slides.
 *  A second tap on a selected place opens or closes the drawer without adding another history entry. */
export function PhonePlaces() {
  const path = useLocation({ select: (location) => location.pathname });
  const swiper = useResource(swipe);
  const mission = path.startsWith("/m/");
  const current = useLocation({
    select: ({ pathname }) => owners.find(([at]) => at.test(pathname))?.[1],
  });
  const selected = mission ? "/" : places.find(({ to }) => path.startsWith(to + "/"))?.to;
  const toggle = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const strip = event.currentTarget
      .closest("[data-frame]")
      ?.querySelector("[data-panes] > [data-swipe]");
    if (!strip) return;
    event.preventDefault();

    if (strip.hasAttribute("data-menu")) swiper.shut(strip);
    else swiper.open(strip);
  };

  return (
    <footer
      aria-label="Places"
      data-phone-dock
      className="shrink-0 overflow-clip bg-card sm:hidden"
    >
      <div className={cn("grid h-14 border-t", onePlace ? "grid-cols-6" : "grid-cols-7")}>
        {destinations.map(({ to, label, Icon }) => (
          <Link
            key={to}
            to={to}
            aria-label={label}
            hash={to === "/" ? "missions" : undefined}
            activeOptions={{ exact: to === "/", includeSearch: false }}
            aria-current={to === current ? "page" : undefined}
            onClick={to === selected ? toggle : undefined}
            className={cn(
              "relative grid min-w-0 place-items-center text-muted-foreground transition-colors duration-100 hover:text-foreground focus-visible:bg-accent active:text-primary aria-[current=page]:text-primary motion-reduce:transition-none",
              "after:absolute after:bottom-2.5 after:h-[1.5px] after:w-3 after:rounded-full aria-[current=page]:after:bg-primary",
            )}
          >
            <Icon aria-hidden="true" className="size-5" strokeWidth={1.5} />
          </Link>
        ))}
      </div>
    </footer>
  );
}

/**
 * The missions menu's toggle (the human, 12-14: the missions "should be collapsable"; a chat icon "doesn't make sense
 * giving those are missions"): on a mission's screen it opens the menu when it is folded, and folds it when it shows;
 * elsewhere it goes to the missions, the menu open.
 */
function MissionsToggle({ current }: { current?: string }) {
  const navigate = useNavigate();
  const fold = useRun(setMenu);
  return (
    <Tip label="Show or fold the missions" keys="menu" side="right">
      <button
        type="button"
        aria-label="Missions"
        aria-current={current === "/" ? "page" : undefined}
        className={cn(
          "grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          selectedPlace,
        )}
        onClick={() => {
          const list = document.querySelector("[aria-label='Missions menu']");
          const folded = !list || getComputedStyle(list).display === "none";
          // over the chat only below lg (state.ts, menu); from lg a column
          const shown = window.matchMedia("(min-width: 64rem)").matches ? "open" : "over";
          fold.run({ input: folded ? shown : "shut" });

          if (!list) void navigate({ to: "/" });
        }}
      >
        <Rocket className="size-4" />
      </button>
    </Tip>
  );
}

/**
 * The Rail: the mark, the missions' toggle and the places; the settings at the foot (no mission keys: the human, 12-21,
 * took them off; the toggle opens the missions). No plugin
 * places and no theme (the human, 12-14: "the gallary icon and whatever else, remove those"): ⌘K and Settings have
 * them. On phones PhonePlaces takes its place below the screen.
 */
export function Rail() {
  const current = useLocation({
    select: ({ pathname }) => owners.find(([at]) => at.test(pathname))?.[1],
  });
  return (
    <nav
      aria-label="Places"
      className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-card pt-2 pb-3 max-sm:hidden"
    >
      <Link
        to="/"
        aria-label="Mission"
        activeOptions={{ exact: true }}
        className="mb-3 grid h-7 place-items-center max-sm:hidden"
      >
        <Logo word={false} />
      </Link>
      <MissionsToggle current={current} />
      {places.map((place) => (
        <RailLink key={place.to} place={place} current={current} />
      ))}
      <div className="mt-auto flex flex-col items-center gap-1 max-sm:contents">
        <RailLink place={settings} current={current} />
      </div>
    </nav>
  );
}
