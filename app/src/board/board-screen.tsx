import { useData, useRun } from "@tinkered/react";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { pick, project } from "@/shell/state";
import { TopBar } from "@/shell/top-bar";

import { AsksStrip } from "./asks-strip";
import type { Board } from "./contract";
import { MissionStrip } from "./mission-strip";

/** Missions: the project tabs in the bar, then the asks, one strip per mission. board-live redraws it as one list. */
export function BoardScreen({ board }: { board: Board }) {
  const shown = useData(project);
  const choose = useRun(pick);
  const projects =
    shown === "all" ? board.projects : board.projects.filter((p) => p.name === shown);
  const asks = shown === "all" ? board.asks : board.asks.filter((a) => a.project === shown);
  return (
    <>
      <TopBar>
        <Tabs
          className="h-full"
          value={shown}
          onValueChange={(value) => {
            if (typeof value === "string") choose.run({ input: value });
          }}
        >
          <TabsList variant="line" className="group-data-horizontal/tabs:h-full">
            <TabsTrigger value="all">All</TabsTrigger>
            {board.projects.map((p) => (
              <TabsTrigger key={p.name} value={p.name}>
                {p.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </TopBar>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5 max-sm:px-4">
        <AsksStrip asks={asks} />
        {projects.length === 0 ? (
          <p className="text-sm text-muted-foreground">No ledgers in this folder.</p>
        ) : null}
        {projects.map((p) => (
          <section key={p.name} aria-label={p.name} className="flex flex-col gap-2">
            <h2 className="font-mono text-xs text-muted-foreground">
              {p.name} · {p.missions.length} missions
            </h2>
            <div className="grid gap-2 xl:grid-cols-2">
              {p.missions.map((m) => (
                <MissionStrip key={m.slug} mission={m} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
