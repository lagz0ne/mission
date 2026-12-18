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
