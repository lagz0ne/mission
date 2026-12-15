import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The bar over a screen: its tabs on the left, its icon actions on the right, a hairline below. On a phone a screen is
 * a page over the missions, so the bar starts with the way back to them (the human, 12-13: "navigation from the
 * settings back to the normal is broken"); a mission's own bar has its menu button instead (back: false).
 */
export function TopBar({
  children,
  actions,
  back = true,
  home = "missions",
}: {
  children: ReactNode;
  actions?: ReactNode;
  back?: boolean;
  /** Where the way back goes on a phone: the missions, or the chats on no mission (src/chats/chats-screen.tsx). */
  home?: "missions" | "chats";
}) {
  return (
    <header className="flex h-11 shrink-0 items-stretch gap-4 border-b bg-card px-6 max-sm:h-10 max-sm:gap-2 max-sm:px-3">
      {back ? (
        <Link
          to={home === "chats" ? "/chats" : "/"}
          aria-label={`Back to the ${home}`}
          className="-ml-1.5 grid w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:text-foreground sm:hidden"
        >
          <ChevronLeft className="size-5" />
        </Link>
      ) : null}
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">{children}</div>
      {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
    </header>
  );
}
