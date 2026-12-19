import type { ReactNode } from "react";

import { BackLink } from "./back-swipe";

/** The shared header keeps a phone's way back visible before its scrolling tabs and actions. */
export function TopBar({
  children,
  actions,
  back = true,
  desktopOnly = false,
  home = "missions",
}: {
  children: ReactNode;
  actions?: ReactNode;
  back?: boolean;
  desktopOnly?: boolean;
  /** Where the way back goes on a phone: the missions, or the chats on no mission (src/chats/chats-screen.tsx). */
  home?: "missions" | "chats";
}) {
  return (
    <header
      className={`flex h-11 shrink-0 items-stretch gap-4 border-b bg-card px-6 max-sm:h-10 max-sm:gap-2 max-sm:px-3 ${desktopOnly ? "max-sm:hidden" : ""}`}
    >
      {back ? <BackLink home={home} /> : null}
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">{children}</div>
      {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
    </header>
  );
}

/** The dock navigates between places. Keep the phone title centered even when
 * only the right side has actions. A nested page can still use TopBar and Back. */
export function PlaceTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <header
      data-place-title
      className="flex h-11 shrink-0 items-center gap-2 px-6 sm:border-b sm:bg-card max-sm:grid max-sm:h-10 max-sm:grid-cols-[1fr_auto_1fr] max-sm:px-3"
    >
      <div
        className={`min-w-0 flex-1 [&>h1]:min-w-0 max-sm:[&>h1]:justify-center max-sm:[&>h1]:text-xs ${actions ? "max-sm:col-start-2 max-sm:max-w-[calc(100vw-12rem)]" : "max-sm:col-span-3"}`}
      >
        {children}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center justify-end gap-1 max-sm:col-start-3">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
