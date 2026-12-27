import type { ErrorComponentProps } from "@tanstack/react-router";
import { useData } from "@tinkered/react";

import { TinkerError } from "~/base/fallbacks";

import { LoadingPlace, LoadingMissions, places } from "@/shell/loading";

import { reloading } from "./stale";

/**
 * The app's error page. While the tab reloads onto a new build (a file of the old one was gone, stale.ts), it says so
 * instead of the error; else the error, as the base shows it.
 */
export function AppError(props: ErrorComponentProps) {
  const updating = useData(reloading);
  if (!updating) return <TinkerError {...props} />;
  const place = location.pathname.split("/")[1] ?? "";
  const name = Object.hasOwn(places, place) && places[place];
  return name ? <LoadingPlace name={name} updating /> : <LoadingMissions updating />;
}
