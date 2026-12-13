import { Link } from "@tanstack/react-router";
import { MessagesSquare, SlidersHorizontal, type LucideIcon } from "lucide-react";

import { Logo } from "@/brand/logo";
import { PluginRail } from "@/paseo/slots";

import { ThemeToggle } from "./theme-toggle";

type Place = { to: "/" | "/settings"; label: string; icon: LucideIcon };

// One place, the missions (the human, 12-13: no home; the missions menu is the list): "/" goes to the last one shown.
// Asks, Agents and Workspaces are in ⌘K.
const places: readonly Place[] = [{ to: "/", label: "Missions", icon: MessagesSquare }];

const settings: Place = { to: "/settings", label: "Settings", icon: SlidersHorizontal };

/**
 * One place: an icon, its name beside it on hover or focus (plain CSS: no tooltip code at start). On a phone it is a tab
 * of the bottom bar, its line on top when active.
 */
function RailLink({ place }: { place: Place }) {
  const Icon = place.icon;
  return (
    <Link
      to={place.to}
      aria-label={place.label}
      activeOptions={{ exact: place.to === "/" }}
      className="group relative grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground max-sm:h-10 max-sm:w-full max-sm:rounded-none max-sm:data-[status=active]:bg-transparent max-sm:data-[status=active]:shadow-[inset_0_1px_0_var(--foreground)]"
    >
      <Icon className="size-4" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-full z-50 ml-2 hidden rounded-md bg-foreground px-3 py-1.5 text-xs whitespace-nowrap text-background group-hover:block group-focus-visible:block max-sm:group-hover:hidden max-sm:group-focus-visible:hidden"
      >
        {place.label}
      </span>
    </Link>
  );
}

/**
 * The Rail: the mark, the chats, then dark and settings at the foot. Under 640 px it is the bottom bar with
 * two tabs (45 px), hidden in a chat; dark moves into Settings there. Plugin places sit under Mission's own, on a desktop only.
 */
export function Rail({ chat }: { chat: boolean }) {
  return (
    <nav
      aria-label="Places"
      className={`flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-card pt-2 pb-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-10 max-sm:w-auto max-sm:flex-row max-sm:gap-0 max-sm:border-t max-sm:border-r-0 max-sm:pt-0 max-sm:pb-1 ${chat ? "max-sm:hidden" : ""}`}
    >
      <Link to="/" aria-label="Mission" className="mb-3 grid h-7 place-items-center max-sm:hidden">
        <Logo word={false} />
      </Link>
      {places.map((place) => (
        <RailLink key={place.to} place={place} />
      ))}
      <PluginRail />
      <div className="mt-auto flex flex-col items-center gap-1 max-sm:contents">
        <span className="max-sm:hidden">
          <ThemeToggle />
        </span>
        <RailLink place={settings} />
      </div>
    </nav>
  );
}
