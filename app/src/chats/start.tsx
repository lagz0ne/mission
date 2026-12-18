import { Navigate, useLocation } from "@tanstack/react-router";
import { useData } from "@tinkered/react";

import { NewMission } from "@/board/life";
import { order } from "@/board/list";
import { lastChatKey } from "@/shell/state";

import { pagesOf } from "./pages";

// "/" is no screen of its own (the human, 12-13: "I also don't need the home screen, the current menu is fine, do
// remove the home and all mission screen"): it goes to the mission the tab showed last, else the first of the menu,
// where the menu is. With no mission at all, one line and a new one.

/** Goes to the last mission shown, or the first one; none yet: a new mission. */
export function Start() {
  const menu = useLocation({ select: (location) => location.hash === "missions" });
  const pages = useData(pagesOf({}));
  const lines = useData(order({ project: "all" }));
  const kept = /^\/m\/([^/]+)\/([^/]+)$/.exec(
    String(globalThis.localStorage?.getItem(lastChatKey)),
  );
  const to = kept ? { project: String(kept[1]), slug: String(kept[2]) } : pages[0];

  if (to) {
    return (
      <Navigate to="/m/$project/$slug" params={to} hash={menu ? "missions" : undefined} replace />
    );
  }
  if (lines === "loading") return null;

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      {lines === "fault" ? "The ledgers did not load." : "No active missions."}
      <NewMission />
    </div>
  );
}
