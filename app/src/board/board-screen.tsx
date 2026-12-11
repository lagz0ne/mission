import { useData, useRun } from "@tinkered/react";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sidebar } from "@/shell/sidebar";
import { pick, project } from "@/shell/state";

import { AsksStrip } from "./asks-strip";
import type { Board } from "./contract";
import { MissionStrip } from "./mission-strip";

/** The Board screen: the sidebar, then the header with its project switcher, the asks, one strip per mission. */
export function BoardScreen({ board }: { board: Board }) {
  const shown = useData(project);
  const choose = useRun(pick);
  const projects = shown === "all" ? board.projects : board.projects.filter((p) => p.name === shown);
  const asks = shown === "all" ? board.asks : board.asks.filter((a) => a.project === shown);
  return (
    <div className="flex h-dvh bg-background text-foreground">
      <Sidebar projects={board.projects.map((p) => ({ name: p.name, missions: p.missions.length }))} asks={board.asks.length} />
      <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
          <h1 className="font-display text-2xl font-semibold tracking-[-0.015em]">Board</h1>
          <Tabs
            value={shown}
            onValueChange={(value) => {
              if (typeof value === "string") choose.run({ input: value });
            }}
          >
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger>
              {board.projects.map((p) => (
                <TabsTrigger key={p.name} value={p.name} className="font-mono">
                  {p.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </header>
        <div className="flex flex-col gap-6 px-6 py-5">
          <AsksStrip asks={asks} />
          {projects.length === 0 ? <p className="text-sm text-muted-foreground">No ledgers in this folder.</p> : null}
          {projects.map((p) => (
            <section key={p.name} aria-label={p.name} className="flex flex-col gap-2">
              <h2 className="font-mono text-xs tracking-wide text-muted-foreground uppercase">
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
      </main>
    </div>
  );
}
