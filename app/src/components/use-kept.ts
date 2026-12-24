import { useEffect, useState } from "react";

/**
 * A read that keeps its last answer while the next one is on its way: `use(useKept(now))`. React's
 * `useDeferredValue(now)` does this; Preact's gives `now` at once, so `use` waits and the nearest Suspense shows its
 * fallback (a blink). The first read waits as before. A settled read is marked as `use` reads it (status, value), so
 * the swap draws at once on both.
 */
export function useKept<T>(now: Promise<T>): Promise<T> {
  const [kept, keep] = useState(now);

  useEffect(() => {
    if (kept === now) return;
    let live = true;
    now.then(
      (value) => {
        void Object.assign(now, { status: "fulfilled", value });
        if (live) keep(now);
      },
      (reason: unknown) => {
        void Object.assign(now, { status: "rejected", reason });
        if (live) keep(now);
      },
    );
    return () => {
      live = false;
    };
  }, [now, kept]);

  return kept;
}
