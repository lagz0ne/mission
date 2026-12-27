import { Cpu, KeyRound, MessageCircleMore, Rocket, Settings, Terminal } from "lucide-react";
import type { ReactNode } from "react";

import { onePlace } from "./one-place";
import { selectedPlace } from "./selected";

export const missions = { to: "/", label: "Missions", Icon: Rocket } as const;

/** Both menus use the same names, order and icons (the human, 12-21: the icons on mobile and web were not the same).
 *  Settings stays at the foot of the desktop rail. */
export const places = [
  { to: "/chats", label: "Chats", Icon: MessageCircleMore },
  { to: "/terminals", label: "Terminals", Icon: Terminal },
  { to: "/accounts", label: "Accounts", Icon: KeyRound },
  ...(onePlace ? [] : ([{ to: "/harnesses", label: "Harnesses", Icon: Cpu }] as const)),
] as const;

export const settings = {
  to: "/settings",
  label: "Settings",
  Icon: Settings,
} as const;

export const dockBox = "shrink-0 overflow-clip bg-card sm:hidden";

export const railBox =
  "flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-card pt-2 pb-3 max-sm:hidden";

export const brand = "mb-3 grid h-7 place-items-center max-sm:hidden";

export const dockGrid = "grid h-14 grid-flow-col auto-cols-fr border-t";

export const railItem =
  "relative grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent/60 hover:text-foreground " +
  selectedPlace;

export const dockItem =
  "relative grid min-w-0 place-items-center text-muted-foreground transition-colors duration-100 hover:text-foreground focus-visible:bg-accent active:text-primary aria-[current=page]:text-primary motion-reduce:transition-none" +
  " after:absolute after:bottom-2.5 after:h-[1.5px] after:w-3 after:rounded-full aria-[current=page]:after:bg-primary";

// Build-time only. The serving process selects the five or six places when it serves the page.
export function StaticBars({ logo }: { logo: ReactNode }) {
  const items = [missions, ...places, settings];
  return (
    <>
      <div aria-hidden inert className={railBox}>
        <span className={brand}>{logo}</span>
        {items.map(({ to, Icon }) => (
          <span
            key={to}
            data-place={to}
            className={railItem + (to === settings.to ? " mt-auto" : "")}
          >
            <Icon className="size-4" />
          </span>
        ))}
      </div>
      <div aria-hidden inert className={dockBox}>
        <div className={dockGrid}>
          {items.map(({ to, Icon }) => (
            <span key={to} data-place={to} className={dockItem}>
              <Icon className="size-5" strokeWidth={1.5} />
            </span>
          ))}
        </div>
      </div>
    </>
  );
}
