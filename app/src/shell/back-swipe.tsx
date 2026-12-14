import { useRouter } from "@tanstack/react-router";
import { useResource } from "@tinkered/react";
import type { ReactNode } from "react";

import { swipe } from "@/chats/swipe";

/**
 * A screen a swipe from the left takes back to the one before it (the human, 12-13: "The setting page should also be
 * able to swipe to go back to previous"), as a phone's own back swipe: the screen follows the finger to the right,
 * and past the line (or quick) it goes on off the edge and the screen before shows; short, it comes back. With no
 * screen before it in the tab (opened on it), back is the missions. Wide, the Rail is beside it: a finger moves
 * nothing. The swipe is the missions' (src/chats/swipe.ts move, end): scrolls, code and dialogs keep their moves.
 */
export function BackSwipe({ children }: { children: ReactNode }) {
  const swiper = useResource(swipe);
  const router = useRouter();
  return (
    <div
      data-swipe
      data-back-swipe
      className="flex min-h-0 flex-1 touch-pan-y flex-col bg-background"
      onTouchStart={(event) => {
        if (!matchMedia("(min-width: 48rem)").matches) swiper.begin(event);
      }}
      onTouchMove={swiper.move}
      onTouchEnd={(event) =>
        swiper.end(
          event,
          () => (router.history.canGoBack() ? router.history.back() : void router.navigate({ to: "/" })),
          // to the left there is nothing: it gives a little and comes back
          () => undefined,
        )
      }
    >
      {children}
    </div>
  );
}
