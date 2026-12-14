import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useRun } from "@tinkered/react";
import { PanelLeft, SlidersHorizontal } from "lucide-react";

import { Logo } from "@/brand/logo";

import { setMenu } from "./state";

/**
 * The settings: an icon, its name beside it on hover or focus (plain CSS: no tooltip code at start). On a phone it is
 * a tab of the bottom bar, its line on top when active.
 */
function SettingsLink() {
  return (
    <Link
      to="/settings"
      aria-label="Settings"
      className="group relative grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground max-sm:h-10 max-sm:w-full max-sm:rounded-none max-sm:data-[status=active]:bg-transparent max-sm:data-[status=active]:shadow-[inset_0_1px_0_var(--foreground)]"
    >
      <SlidersHorizontal className="size-4" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-full z-50 ml-2 hidden rounded-md bg-foreground px-3 py-1.5 text-xs whitespace-nowrap text-background group-hover:block group-focus-visible:block max-sm:group-hover:hidden max-sm:group-focus-visible:hidden"
      >
        Settings
      </span>
    </Link>
  );
}

/**
 * The missions menu's toggle (the human, 12-14: the missions "should be collapsable"; a chat icon "doesn't make sense
 * giving those are missions"): on a mission's screen it opens the menu when it is folded, and folds it when it shows;
 * elsewhere it goes to the missions, the menu open.
 */
function MissionsToggle() {
  const navigate = useNavigate();
  const fold = useRun(setMenu);
  return (
    <button
      type="button"
      aria-label="Missions"
      title="Show or fold the missions"
      className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      onClick={() => {
        const list = document.querySelector("[aria-label='Missions menu']");
        const folded = !list || getComputedStyle(list).display === "none";
        fold.run({ input: folded ? "open" : "shut" });

        if (!list) void navigate({ to: "/" });
      }}
    >
      <PanelLeft className="size-4" />
    </button>
  );
}

/**
 * The mission on screen, while its menu is folded (the human, 12-14: "its title will be turned to vertical and taking
 * a space on the sidebar, under the mission toggle icon with a splitter"): its key, upright; a tap opens the menu. The
 * menu says when it is folded (`data-fold`, src/chats/mission-chat.tsx): shut, or auto beside a lead's chat when wide.
 */
function RailMission() {
  const { project, slug } = useParams({ strict: false });
  const fold = useRun(setMenu);
  if (!project || !slug) return null;

  return (
    <div
      data-rail-mission
      className="hidden min-h-0 flex-col items-center gap-2 pt-1 md:group-has-[[data-fold=shut]]/frame:flex md:group-has-[[data-fold=split]]/frame:flex md:max-lg:group-has-[[data-fold=narrow]]/frame:flex"
    >
      <span aria-hidden="true" className="h-px w-6 bg-border" />
      <button
        type="button"
        aria-label={`${project}/${slug}: show the missions`}
        title={`${project}/${slug}`}
        onClick={() => fold.run({ input: "open" })}
        className="max-h-72 overflow-hidden rounded-md px-1.5 py-2 text-xs font-medium text-ellipsis whitespace-nowrap [writing-mode:vertical-rl] hover:bg-accent"
      >
        <span className="font-normal text-muted-foreground">{project}/</span>
        {slug}
      </button>
    </div>
  );
}

/**
 * The Rail: the mark, the missions' toggle and, folded, the mission on screen; the settings at the foot. No plugin
 * places and no theme (the human, 12-14: "the gallary icon and whatever else, remove those"): ⌘K and Settings have
 * them. A phone has none: the missions menu is its way round, and each other screen's bar has the way back (TopBar).
 */
export function Rail() {
  return (
    <nav
      aria-label="Places"
      className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-card pt-2 pb-3 max-sm:hidden"
    >
      <Link to="/" aria-label="Mission" className="mb-3 grid h-7 place-items-center max-sm:hidden">
        <Logo word={false} />
      </Link>
      <MissionsToggle />
      <RailMission />
      <div className="mt-auto flex flex-col items-center gap-1 max-sm:contents">
        <SettingsLink />
      </div>
    </nav>
  );
}
