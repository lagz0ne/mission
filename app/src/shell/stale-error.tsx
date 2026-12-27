import type { ErrorComponentProps } from "@tanstack/react-router";
import { isModuleNotFoundError } from "@tanstack/router-core";
import { useData } from "@tinkered/react";

import { TinkerError } from "~/base/fallbacks";

import { LoadingPlace, LoadingMissions, PageMissing, places } from "@/shell/loading";

import { reloading } from "./stale";

/**
 * The app's error page. While the tab reloads onto a new build (a file of the old one was gone, stale.ts), it says so
 * instead of the error; else the error, as the base shows it.
 */
export function AppError(props: ErrorComponentProps) {
  const updating = useData(reloading);
  if (!updating) {
    if (!(props.error instanceof PageMissing) && !isModuleNotFoundError(props.error)) {
      return <TinkerError {...props} />;
    }
    return (
      <div
        role="alert"
        className="m-auto flex flex-col items-center gap-3 text-sm text-muted-foreground"
      >
        This page could not open.
        <button
          className="rounded-md border bg-card px-4 py-2 font-medium text-foreground"
          onClick={() => location.reload()}
        >
          Reload
        </button>
      </div>
    );
  }
  const name = Object.entries(places).find(([path]) =>
    new RegExp("^/" + path + "(/|$)").test(location.pathname),
  )?.[1];
  return name ? <LoadingPlace name={name} updating /> : <LoadingMissions updating />;
}
