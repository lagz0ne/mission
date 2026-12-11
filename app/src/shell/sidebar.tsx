import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { Flag, Hand, LayoutGrid } from "lucide-react";

import { Logo } from "@/brand/logo";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";

import { pick, project } from "./state";
import { ThemeToggle } from "./theme-toggle";

/** The slim left column: the logo, the screens, the projects, the theme. */
export function Sidebar({ projects, asks }: { projects: readonly { name: string; missions: number }[]; asks: number }) {
  const shown = useData(project);
  const choose = useRun(pick);
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r bg-card/40">
      <div className="px-4 py-4">
        <Logo />
      </div>
      <nav aria-label="Screens" className="flex flex-col gap-0.5 px-2">
        <Link
          to="/"
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium hover:bg-accent data-[status=active]:bg-accent"
        >
          <LayoutGrid className="size-4" /> Board
        </Link>
        <Tooltip>
          <TooltipTrigger
            render={<span />}
            className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground"
          >
            <Hand className="size-4" /> Asks
            {asks > 0 ? <span className="ml-auto font-mono text-xs text-signal">{asks}</span> : null}
          </TooltipTrigger>
          <TooltipContent side="right">Not built yet: the asks are on the board for now</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={<span />}
            className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground"
          >
            <Flag className="size-4" /> Missions
          </TooltipTrigger>
          <TooltipContent side="right">Not built yet</TooltipContent>
        </Tooltip>
      </nav>
      <Separator className="my-3" />
      <p className="px-4 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Projects</p>
      <ScrollArea className="min-h-0 flex-1 px-2">
        <ul className="flex flex-col gap-0.5">
          {[{ name: "all", missions: projects.reduce((n, p) => n + p.missions, 0) }, ...projects].map((p) => (
            <li key={p.name}>
              <button
                type="button"
                aria-current={shown === p.name}
                onClick={() => choose.run({ input: p.name })}
                className={cn(
                  "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                  shown === p.name && "bg-accent font-medium",
                )}
              >
                <span className="font-mono">{p.name}</span>
                <span className="font-mono text-xs text-muted-foreground">{p.missions}</span>
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
      <div className="flex items-center justify-between border-t px-3 py-2">
        <span className="font-mono text-xs text-muted-foreground">fixtures</span>
        <ThemeToggle />
      </div>
    </aside>
  );
}
