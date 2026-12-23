import { useData, useRun } from "@tinkered/react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { builds } from "./build";
import { forceUpdate, selfUpdate } from "./update";

/**
 * A line on top of the app while the server has another build than this tab runs (src/shell/build.ts). In the first
 * seconds of a fresh page it updates by itself and says so (update.ts, selfUpdate). Later, its stamp and Update, the
 * same as Settings' Update now (the device drops its copy of the app, then the page loads the new one): the way
 * Workbox's guide offers a reload when a new service worker waits. Nothing while the builds are the same.
 */
export function UpdateBanner() {
  const served = useData(builds.live.build);
  const chosen = useData(selfUpdate({ served }));
  const update = useRun(forceUpdate);

  switch (chosen.kind) {
    case "same":
      return null;
    case "go":
      return (
        <div
          role="status"
          data-update={chosen.stamp}
          data-updating
          className="flex shrink-0 items-center gap-3 border-b bg-card px-4 py-1.5 text-sm max-sm:px-3"
        >
          <Spinner className="text-primary" aria-hidden />
          <span className="min-w-0 flex-1 truncate leading-6">
            Updating to <span className="font-mono text-xs text-muted-foreground">{chosen.stamp}</span>…
          </span>
        </div>
      );
    case "late":
    case "tried":
    case "unkept":
      return (
        <div
          role="status"
          data-update={chosen.stamp}
          className="flex shrink-0 items-center gap-3 border-b bg-card px-4 py-1.5 text-sm max-sm:px-3"
        >
          <RefreshCw className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            A new version is ready <span className="font-mono text-xs text-muted-foreground">{chosen.stamp}</span>
          </span>
          <Button
            size="sm"
            disabled={update.status === "pending"}
            onClick={() => void update.runAsync().then(() => location.reload())}
          >
            Update
          </Button>
        </div>
      );
  }
}
