import { startTransition, useEffect, useState } from "react";

/**
 * False for a view's first paint, true after it: what `useDeferredValue(true, false)` gives on React. Preact's gives
 * true at once, so the cheap first draw never painted. The change after the paint is a transition: on React a wait in
 * it keeps the first draw on screen.
 */
export function usePainted(): boolean {
  const [painted, paint] = useState(false);

  useEffect(() => {
    if (painted) return;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => startTransition(() => paint(true)));
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [painted]);

  return painted;
}
