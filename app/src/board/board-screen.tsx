import { useData, useRun } from "@tinkered/react";
import { RotateCcw, Search } from "lucide-react";
import { lazy, Suspense } from "react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { pick, project, setPalette } from "@/shell/state";
import { TopBar } from "@/shell/top-bar";

import { order } from "./list";
import { MissionRow } from "./mission-row";

const MissionSheet = lazy(() =>
  import("./mission-sheet").then((m) => ({ default: m.MissionSheet })),
);

/** Missions: one list in three bands (asks, moving, quiet), a hairline of ink where a band starts. */
export function BoardScreen({ open }: { open?: string }) {
  const shown = useData(project);
  const lines = useData(order({ project: shown }));
  const choose = useRun(pick);
  const find = useRun(setPalette);

  const [state = "loading", names = "", ...rows] = lines.split("\n");
  const all = rows.map((line) => {
    const [band = "", name = "", slug = ""] = line.split(" ");
    return { band, project: name, slug };
  });
  const projects = names.split(" ").filter(Boolean);

  return (
    <>
      <TopBar
        actions={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Find"
            title="Find (⌘K)"
            onClick={() => find.run({ input: true })}
          >
            <Search />
          </Button>
        }
      >
        <Tabs
          className="h-full"
          value={shown}
          onValueChange={(value) => {
            if (typeof value === "string") choose.run({ input: value });
          }}
        >
          <TabsList variant="line" className="group-data-horizontal/tabs:h-full">
            <TabsTrigger value="all">All</TabsTrigger>
            {projects.map((name) => (
              <TabsTrigger key={name} value={name}>
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state === "fault" ? (
          <p className="flex items-center gap-2 px-6 py-3 text-sm text-destructive max-sm:px-4">
            The ledgers did not load.
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Load again"
              onClick={() => location.reload()}
            >
              <RotateCcw />
            </Button>
          </p>
        ) : state === "loading" ? (
          <ul aria-busy="true" aria-label="Missions">
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="h-10 border-b px-6 py-3 max-sm:px-4">
                <span className="block h-full w-1/3 rounded-sm bg-muted" />
              </li>
            ))}
          </ul>
        ) : all.length === 0 ? (
          <p className="px-6 py-3 text-sm text-muted-foreground max-sm:px-4">
            {shown === "all" ? "No missions yet." : `No missions in ${shown}.`}
          </p>
        ) : (
          <ul aria-label="Missions">
            {all.map((row, i) => (
              <MissionRow
                key={`${row.project}/${row.slug}`}
                project={row.project}
                slug={row.slug}
                rule={i > 0 && all[i - 1]?.band !== row.band}
              />
            ))}
          </ul>
        )}
      </div>
      {open ? (
        <Suspense fallback={null}>
          <MissionSheet open={open} />
        </Suspense>
      ) : null}
    </>
  );
}
