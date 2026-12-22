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
    const keep = (kind: Kept["kind"], value: unknown) => {
      const told =
        value instanceof Error
          ? { message: value.message, stack: value.stack ?? "" }
          : {
              message: typeof value === "string" ? value : String(JSON.stringify(value) ?? value),
              stack: "",
            };
      kept.push({ at: new Date().toISOString(), kind, ...told });
      if (kept.length > most) kept.splice(0, kept.length - most);
    };

    const thrown = (event: ErrorEvent) => keep("error", event.error ?? event.message);
    const rejected = (event: PromiseRejectionEvent) => keep("rejection", event.reason);
    window.addEventListener("error", thrown);
    window.addEventListener("unhandledrejection", rejected);

    const { error, warn } = console;
    console.error = (...args: unknown[]) => {
      keep("console.error", args.length === 1 ? args[0] : args.map(String).join(" "));
      error(...args);
    };
    console.warn = (...args: unknown[]) => {
      keep("console.warn", args.length === 1 ? args[0] : args.map(String).join(" "));
      warn(...args);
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
