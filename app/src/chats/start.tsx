import { Navigate, useLocation } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource } from "@tinkered/react";

import { NewMission } from "@/board/life";
import { listed } from "@/board/list";
import { LoadingMissions } from "@/shell/loading";
import { lastChatKey } from "@/shell/state";

import { pagesOf } from "./pages";

// "/" is no screen of its own (the human, 12-13: "I also don't need the home screen, the current menu is fine, do
// remove the home and all mission screen"): it goes to the mission the tab showed last, else the first of the menu,
// where the menu is. With no mission at all, one line and a new one.

export const homeMission = resource({
  label: "chats.homeMission",
  factory: () => (first?: { project: string; slug: string }) => {
    const kept = /^\/m\/([^/]+)\/([^/]+)$/.exec(
      String(globalThis.localStorage?.getItem(lastChatKey)),
    );
    return kept ? { project: String(kept[1]), slug: String(kept[2]) } : first;
  },
});

/** A first visit can reach the page before any missions have arrived. */
export function Start() {
  const menu = useLocation({ select: (location) => location.hash === "missions" });
  const to = useResource(homeMission)(useData(pagesOf({}))[0]);
  const lines = useData(listed({}));

  if (to) {
    return (
      <Navigate to="/m/$project/$slug" params={to} hash={menu ? "missions" : undefined} replace />
    );
  }
  if (lines === "loading") {
    return <LoadingMissions pending={false} />;
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      {lines === "fault" ? "The ledgers did not load." : "No active missions."}
      <NewMission />
    </div>
  );
}
