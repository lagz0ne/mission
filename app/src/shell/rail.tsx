import { Link, useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import {
  CircleUserRound,
  ListClock,
  ListOrdered,
  MessageCircleMore,
  MessagesSquare,
  PanelLeft,
  Rocket,
  Settings,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
  UsersRound,
} from "lucide-react";
import type { MouseEvent } from "react";

import { board } from "@/board";
import { Logo } from "@/brand/logo";
import { swipe } from "@/chats/swipe";
import { Tip } from "@/components/tip";

import { recents, setMenu, type MissionKey } from "./state";

/** Both menus use the same names and order. Settings stays at the foot of the desktop rail. */
const places = [
  { to: "/chats", label: "Chats", Icon: MessagesSquare, PhoneIcon: MessageCircleMore },
  { to: "/queue", label: "Queue", Icon: ListOrdered, PhoneIcon: ListClock },
  { to: "/terminals", label: "Terminals", Icon: SquareTerminal, PhoneIcon: Terminal },
  { to: "/accounts", label: "Accounts", Icon: CircleUserRound, PhoneIcon: UsersRound },
] as const;

const settings = {
  to: "/settings",
  label: "Settings",
  Icon: SlidersHorizontal,
  PhoneIcon: Settings,
} as const;

function RailLink({ place }: { place: (typeof places)[number] | typeof settings }) {
  const { to, label, Icon } = place;
  const fold = useRun(setMenu);
  return (
    <Tip label={label} keys={to === "/settings" ? "settings" : undefined} side="right">
      <Link
        to={to}
        aria-label={label}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const list = document.querySelector('[data-place-menu="' + label + '"]');
          if (!list) return;
          event.preventDefault();
          fold.run({ input: getComputedStyle(list).display === "none" ? "open" : "shut" });
        }}
        className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground"
      >
        <Icon className="size-4" />
      </Link>
    </Tip>
  );
}

const destinations = [
  { to: "/", label: "Missions", PhoneIcon: Rocket },
  ...places,
  settings,
] as const;

/** The phone dock belongs to the frame and stays still when a screen slides.
 *  A second tap on a selected place opens or closes the drawer without adding another history entry. */
export function PhonePlaces() {
  const path = useLocation({ select: (location) => location.pathname });
  const swiper = useResource(swipe);
  const mission = path.startsWith("/m/");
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
      <div className="grid h-14 grid-cols-6 border-t">
        {destinations.map(({ to, label, PhoneIcon }) => (
          <Link
            key={to}
            to={to}
            aria-label={label}
            hash={to === "/" ? "missions" : undefined}
            activeOptions={{ exact: to === "/", includeSearch: false }}
            aria-current={to === "/" && mission ? "page" : undefined}
            onClick={to === selected ? toggle : undefined}
            className={cn(
              "relative grid min-w-0 place-items-center text-muted-foreground transition-colors duration-100 hover:text-foreground focus-visible:bg-accent active:text-primary aria-[current=page]:text-primary motion-reduce:transition-none",
              "after:absolute after:bottom-2.5 after:h-[1.5px] after:w-3 after:rounded-full aria-[current=page]:after:bg-primary",
            )}
          >
            <PhoneIcon aria-hidden="true" className="size-5" strokeWidth={1.5} />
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
function MissionsToggle() {
  const navigate = useNavigate();
  const fold = useRun(setMenu);
  return (
    <Tip label="Show or fold the missions" keys="menu" side="right">
      <button
        type="button"
        aria-label="Missions"
        className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        onClick={() => {
          const list = document.querySelector("[aria-label='Missions menu']");
          const folded = !list || getComputedStyle(list).display === "none";
          // over the chat only below lg (state.ts, menu); from lg a column
          const shown = window.matchMedia("(min-width: 64rem)").matches ? "open" : "over";
          fold.run({ input: folded ? shown : "shut" });

          if (!list) void navigate({ to: "/" });
        }}
      >
        <PanelLeft className="size-4" />
      </button>
    </Tip>
  );
}

/** An upright key's look: the mission's name, turned to read along the Rail. */
const upright =
  "block max-h-48 overflow-hidden rounded-md px-1.5 py-2 text-xs text-ellipsis whitespace-nowrap [writing-mode:vertical-rl] hover:bg-accent";

/**
 * A mission's name: its project faded against its own key's colour (the human, 12-14: "make the project name to be in
 * primitive faded"), so it is quieter in the key on screen, in the recent ones and on hover; then its slug.
 */
function KeyName({ project, slug }: MissionKey) {
  return (
    <>
      <span className="font-normal opacity-75">{project}/</span>
      {slug}
    </>
  );
}

/** A recent mission, not the one on screen: its key, upright, a link to it. */
function RecentKey({ project, slug }: MissionKey) {
  return (
    <Tip label={`${project}/${slug}`} side="right">
      <Link
        to="/m/$project/$slug"
        params={{ project, slug }}
        data-recent={`${project}/${slug}`}
        aria-label={`${project}/${slug}`}
        className={cn(upright, "text-foreground/80 hover:text-foreground")}
      >
        <KeyName project={project} slug={slug} />
      </Link>
    </Tip>
  );
}

/**
 * The recent missions, while the menu is folded (the human, 12-14: the folded mission's title "turned to vertical and
 * taking a space on the sidebar, under the mission toggle icon with a splitter"; then "we actually should keep up to 3
 * recents"): the one on screen first, marked, a tap opens the menu; then the two others opened last (src/shell/state.ts,
 * recents) that the board has and that are not retired, each a link to its mission. The menu says when it is folded (`data-fold`, src/chats/mission-chat.tsx):
 * shut, or auto beside a lead's chat when wide; open below lg, where only over shows it.
 */
function RailMission() {
  const { project, slug } = useParams({ strict: false });
  const fold = useRun(setMenu);
  const kept = useData(recents);
  const live = useData(board.live.missions.where({}));
  if (!project || !slug) return null;

  const shown = new Set(
    live.filter((one) => !one.retired).map((one) => `${one.project}/${one.slug}`),
  );
  const others = kept
    .filter(
      (one) =>
        (one.project !== project || one.slug !== slug) && shown.has(`${one.project}/${one.slug}`),
    )
    .slice(0, 2);
  return (
    <div
      data-rail-mission
      className="hidden min-h-0 flex-col items-center gap-1 overflow-hidden pt-1 md:group-has-[[data-fold=shut]]/frame:flex md:group-has-[[data-fold=split]]/frame:flex md:max-lg:group-has-[[data-fold=narrow]]/frame:flex md:max-lg:group-has-[[data-fold=open]]/frame:flex"
    >
      <span aria-hidden="true" className="mb-1 h-px w-6 bg-border" />
      <Tip label={`${project}/${slug}`} side="right">
        <button
          type="button"
          data-recent={`${project}/${slug}`}
          aria-current="page"
          aria-label={`${project}/${slug}: show the missions`}
          onClick={() =>
            fold.run({ input: window.matchMedia("(min-width: 64rem)").matches ? "open" : "over" })
          }
          className={cn(upright, "bg-accent font-medium")}
        >
          <KeyName project={project} slug={slug} />
        </button>
      </Tip>
      {others.map((one) => (
        <RecentKey key={`${one.project}/${one.slug}`} project={one.project} slug={one.slug} />
      ))}
    </div>
  );
}

/**
 * The Rail: the mark, the missions' toggle and, folded, the mission on screen; the settings at the foot. No plugin
 * places and no theme (the human, 12-14: "the gallary icon and whatever else, remove those"): ⌘K and Settings have
 * them. On phones PhonePlaces takes its place below the screen.
 */
export function Rail() {
  return (
    <nav
      aria-label="Places"
      className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-card pt-2 pb-3 max-sm:hidden"
    >
      <Link to="/" aria-label="Mission" className="mb-3 grid h-7 place-items-center max-sm:hidden">
        <Logo word={false} />
      </Link>
      <MissionsToggle />
      {places.map((place) => (
        <RailLink key={place.to} place={place} />
      ))}
      <RailMission />
      <div className="mt-auto flex flex-col items-center gap-1 max-sm:contents">
        <RailLink place={settings} />
      </div>
    </nav>
  );
}
