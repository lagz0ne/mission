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
  const { server } = useParams({ strict: false });
  const { name: _name, ...target } = swiper.target(path, server);

  if (
    path === "/" ||
    path.startsWith("/m/") ||
    /^\/(chats|terminals|accounts|harnesses)\/[^/]/.test(path)
  ) {
    return children;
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
      onTouchEnd={(event) => {
        const surface = event.currentTarget.closest("[data-frame]") ?? event.currentTarget;
        swiper.end(
          event,
          () => {
            surface.setAttribute("data-slid", "");
            if (router.history.canGoBack()) router.history.back();
            else void router.navigate({ ...target, replace: true });
          },
          // to the left there is nothing: it gives a little and comes back
          () => undefined,
        );
      }}
    >
      {children}
    </div>
  );
}
