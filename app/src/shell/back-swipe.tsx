import { Link, useCanGoBack, useLocation, useParams, useRouter } from "@tanstack/react-router";
import { useResource } from "@tinkered/react";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

import { swipe } from "@/chats/swipe";

export function BackLink({ home }: { home?: "missions" | "chats" }) {
  const router = useRouter();
  const canBack = useCanGoBack();
  const path = useLocation({ select: (location) => location.pathname });
  const { server } = useParams({ strict: false });
  const { name, ...target } = useResource(swipe).target(path, server, home);

  return (
    <Link
      {...target}
      replace
      aria-label={canBack ? "Back" : `Back to the ${name}`}
      className="-ml-1.5 grid size-10 shrink-0 self-center place-items-center rounded-md text-muted-foreground hover:text-foreground sm:hidden"
      onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
          return;
        }
        if (router.history.canGoBack()) {
          event.preventDefault();
          router.history.back();
        }
      }}
    >
      <ChevronLeft className="size-5" />
    </Link>
  );
}

/** A single surface for the current screen, outside the persistent dock. Mission and
 *  chat details already slide over their menus, so only the menu roots need this one. */
export function BackSwipe({ children }: { children: ReactNode }) {
  const swiper = useResource(swipe);
  const router = useRouter();
  const path = useLocation({ select: (location) => location.pathname });
  // a queue request's page is a detail in the address's search, not its path (PlacePanes slides it over its menu)
  const request = useLocation({
    select: (location) => location.pathname === "/queue" && location.searchStr.includes("request="),
  });
  const { server } = useParams({ strict: false });
  const { name: _name, ...target } = swiper.target(path, server);

  if (
    path === "/" ||
    path.startsWith("/m/") ||
    /^\/(chats|terminals|accounts|harnesses)\/[^/]/.test(path)
  ) {
    return children;
  }

  if (request) {
    // the same surface, still (no swipe, no touch): the page's own swipe opens the menu, and the queue stays mounted
    return (
      <div key={path} data-back-swipe className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {children}
      </div>
    );
  }
  return (
    <div
      key={path}
      data-swipe
      data-back-swipe
      className="flex min-h-0 min-w-0 flex-1 touch-pan-y flex-col bg-background"
      onTouchStart={(event) => {
        if (!matchMedia("(min-width: 48rem)").matches) swiper.begin(event);
      }}
      onTouchMove={swiper.move}
      onTouchCancel={swiper.cancel}
      onTouchEnd={(event) =>
        swiper.end(
          event,
          () =>
            router.history.canGoBack()
              ? router.history.back()
              : void router.navigate({ ...target, replace: true }),
          // to the left there is nothing: it gives a little and comes back
          () => undefined,
        )
      }
    >
      {children}
    </div>
  );
}
