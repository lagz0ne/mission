import { useData } from "@tinkered/react";
import { lazy, Suspense, type ReactNode } from "react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { PluginToasts } from "@/paseo/slots";

import { Rail } from "./rail";
import { palette } from "./state";

// The palette (cmdk and its dialog) is not start code: its file loads on the first ⌘K (skill core/performance).
const Palette = lazy(() => import("./palette").then((m) => ({ default: m.Palette })));

/** The app frame: the Rail (the bottom bar on a phone), the screen, and the ⌘K palette while it is open. */
export function Frame({ children }: { children: ReactNode }) {
  const open = useData(palette);
  return (
    <TooltipProvider>
      <div className="flex h-dvh bg-background text-foreground">
        <Rail />
        <main className="flex min-w-0 flex-1 flex-col max-sm:pb-[69px]">{children}</main>
      </div>
      {open ? (
        <Suspense fallback={null}>
          <Palette />
        </Suspense>
      ) : null}
      <PluginToasts />
    </TooltipProvider>
  );
}
