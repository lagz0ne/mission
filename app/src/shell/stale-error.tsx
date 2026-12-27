import type { ErrorComponentProps } from "@tanstack/react-router";
import { isModuleNotFoundError } from "@tanstack/router-core";
import { useData, useRun } from "@tinkered/react";

import { TinkerError } from "~/base/fallbacks";

import { drafts } from "@/paseo/outbox";
import { LoadingPlace, LoadingMissions, PageMissing, places } from "@/shell/loading";

import { check, reloading } from "./stale";

/**
 * The app's error page. While the tab reloads onto a new build (a file of the old one was gone, stale.ts), it says so
 * instead of the error; else the error, as the base shows it.
 */
export function AppError(props: ErrorComponentProps) {
  const updating = useData(reloading);
  const reload = useRun(check);
  // Drafts survive Back, but live only in this tab's scope. Leave Reload to the person.
  const hasDraft = useData(drafts, (all) => all.size > 0);

  if (!updating) {
    if (!(props.error instanceof PageMissing) && !isModuleNotFoundError(props.error)) {
      return <TinkerError {...props} />;
    }
    return (
      <div
        ref={(node) => {
          if (node && !hasDraft && reload.isIdle) reload.run();
        }}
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
