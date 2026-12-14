import type { ErrorComponentProps } from "@tanstack/react-router";
import { useData } from "@tinkered/react";

import { TinkerError } from "~/base/fallbacks";

import { reloading } from "./stale";

/**
 * The app's error page. While the tab reloads onto a new build (a file of the old one was gone, stale.ts), it says so
 * instead of the error; else the error, as the base shows it.
 */
export function AppError(props: ErrorComponentProps) {
  const updating = useData(reloading);
  return updating ? (
    <main
      role="status"
      data-updating
      className="grid min-h-dvh place-items-center p-6 text-sm text-muted-foreground"
    >
      Loading the new version…
    </main>
  ) : (
    <TinkerError {...props} />
  );
}
