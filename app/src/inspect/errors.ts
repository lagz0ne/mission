import { capsule, resource } from "@tinkered/core";

// A tab's errors since it loaded, for the server's `errors` ask (tab.ts). Kept from the start (cmds/browser.tsx loads
// the capsule right after the book), so an error before the inspection loads is kept too. Small: listeners and a list
// of 50 at most.

/** One error: when, of what kind, its message, and its stack when it has one. */
export type Kept = {
  at: string;
  kind: "error" | "rejection" | "console.error" | "console.warn";
  message: string;
  stack: string;
};

/** How many it keeps. */
const most = 50;

/** The tab's last errors, the oldest first, and the hand that keeps one (thrown, rejected, console.error or warn). */
export const errorKeeper = resource({
  label: "inspect.errors.keeper",
  factory: (_, { defer }) => {
    const kept: Kept[] = [];
    // one value or a console line's values; a value that cannot be written as text (a loop, a BigInt) is kept as its
    // type, so the app's own logging never throws here
    const keep = (kind: Kept["kind"], values: unknown[]) => {
      const [first] = values;
      const message = values
        .map((one) => {
          try {
            if (one instanceof Error) return one.message;
            return typeof one === "string" ? one : (JSON.stringify(one) ?? String(one));
          } catch {
            return Object.prototype.toString.call(one);
          }
        })
        .join(" ");
      const stack = values.length === 1 && first instanceof Error ? (first.stack ?? "") : "";
      kept.push({ at: new Date().toISOString(), kind, message, stack });
      if (kept.length > most) kept.splice(0, kept.length - most);
    };

    const thrown = (event: ErrorEvent) => keep("error", [event.error ?? event.message]);
    const rejected = (event: PromiseRejectionEvent) => keep("rejection", [event.reason]);
    window.addEventListener("error", thrown);
    window.addEventListener("unhandledrejection", rejected);

    // the app's own line first, then the kept one
    const { error, warn } = console;
    console.error = (...args: unknown[]) => {
      error(...args);
      keep("console.error", args);
    };
    console.warn = (...args: unknown[]) => {
      warn(...args);
      keep("console.warn", args);
    };

    defer(() => {
      window.removeEventListener("error", thrown);
      window.removeEventListener("unhandledrejection", rejected);
      console.error = error;
      console.warn = warn;
    });

    return { kept, keep };
  },
});

/** Keeps the tab's errors from the start: install it right after the book. */
export const inspectErrors = capsule({
  label: "inspect.errors",
  exports: { errorKeeper },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(errorKeeper, { role: "worker", explain: "The tab's errors, for an inspection" });
      return done;
    },
  },
});
