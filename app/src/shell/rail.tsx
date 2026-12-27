import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import type { MouseEvent } from "react";

import { Logo } from "@/brand/logo";
import { swipe } from "@/chats/swipe";
import { chatsWaiting } from "@/chats/threads";
import { Tip } from "@/components/tip";

import { onePlace } from "./one-place";
import {
  places,
  missions,
  settings,
  dockItem,
  railItem,
  dockGrid,
  railBox,
  brand,
  dockBox,
} from "./places";
import { placeOf, setMenu } from "./state";

const visible = places.filter(({ to }) => !onePlace || to !== "/harnesses");
const destinations = [missions, ...visible, settings];

/**
 * The logo's red dot on a place's icon, while something there waits on the human (12-25: with Asks gone, a chat that
 * waits must show before Chats is open). Laid over the corner of the icon, so the icon stays where it is; the link's
 * name says the number.
 */
function WaitDot({ n }: { n: number }) {
  return n === 0 ? null : (
    <span
      aria-hidden="true"
      data-place-waits
      className="pointer-events-none absolute top-1/2 left-1/2 -mt-2.5 ml-1.5 size-1.5 rounded-full bg-signal"
    />
  );
}

/**
 * current: the item of the open page (owners), the same on the rail and the dock: one selected item at a time.
 * waits: how many wait on the human in this place.
 */
function RailLink({
  place,
  current,
  waits = 0,
}: {
  place: (typeof places)[number] | typeof settings;
  current?: string;
  waits?: number;
}) {
  const { to, label, Icon } = place;
  const fold = useRun(setMenu);
  const said = waits > 0 ? `${label}, ${waits} waiting` : label;
  return (
    <Tip label={said} keys={to === "/settings" ? "settings" : undefined} side="right">
      <Link
        to={to}
        aria-label={said}
        aria-current={current === to ? "page" : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const list = document.querySelector('[data-place-menu="' + label + '"]');
          if (!list) return;
          event.preventDefault();
          fold.run({ input: getComputedStyle(list).display === "none" ? "open" : "shut" });
        }}
        className={railItem}
      >
        <Icon className="size-4" />
        <WaitDot n={waits} />
      </Link>
    </Tip>
  );
}

/** The phone dock belongs to the frame and stays still when a screen slides.
 *  A second tap on a selected place opens or closes the drawer without adding another history entry. */
export function PhonePlaces() {
  const path = useLocation({ select: (location) => location.pathname });
  const swiper = useResource(swipe);
  const waiting = useData(chatsWaiting({}));
  const mission = path.startsWith("/m/");
  const owner = useResource(placeOf);
  const current = useLocation({ select: ({ pathname }) => owner(pathname) });
  const selected = mission ? "/" : visible.find(({ to }) => path.startsWith(to + "/"))?.to;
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
    <footer aria-label="Places" data-phone-dock className={dockBox}>
      <div className={dockGrid}>
        {destinations.map(({ to, label, Icon }) => (
          <Link
            key={to}
            to={to}
            aria-label={to === "/chats" && waiting > 0 ? `${label}, ${waiting} waiting` : label}
            hash={to === "/" ? "missions" : undefined}
            activeOptions={{ exact: to === "/", includeSearch: false }}
            aria-current={to === current ? "page" : undefined}
            onClick={to === selected ? toggle : undefined}
            className={dockItem}
          >
            <Icon aria-hidden="true" className="size-5" strokeWidth={1.5} />
            <WaitDot n={to === "/chats" ? waiting : 0} />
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
        className={railItem}
        onClick={() => {
          const list = document.querySelector("[aria-label='Missions menu']");
          const folded = !list || getComputedStyle(list).display === "none";
          // over the chat only below lg (state.ts, menu); from lg a column
          const shown = window.matchMedia("(min-width: 64rem)").matches ? "open" : "over";
          fold.run({ input: folded ? shown : "shut" });

          if (!list) void navigate({ to: "/" });
        }}
      >
        <missions.Icon className="size-4" />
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
  const waiting = useData(chatsWaiting({}));
  const owner = useResource(placeOf);
  const current = useLocation({ select: ({ pathname }) => owner(pathname) });
  return (
    <nav aria-label="Places" className={railBox}>
      <Link to="/" aria-label="Mission" activeOptions={{ exact: true }} className={brand}>
        <Logo word={false} />
      </Link>
      <MissionsToggle current={current} />
      {visible.map((place) => (
        <RailLink
          key={place.to}
          place={place}
          current={current}
          waits={place.to === "/chats" ? waiting : 0}
        />
      ))}
      <div className="mt-auto flex flex-col items-center gap-1 max-sm:contents">
        <RailLink place={settings} current={current} />
      </div>
    </nav>
  );
}
