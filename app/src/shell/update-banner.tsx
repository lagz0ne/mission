import { useData, useResource, useRun } from "@tinkered/react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";

import { builds, ownBuild } from "./build";
import { forceUpdate } from "./update";

/**
 * A line over the screen while the server has another build than this tab runs (src/shell/build.ts): its stamp and
 * Update, the same as Settings' Update now (the device drops its copy of the app, then the page loads the new one).
 * The way Workbox's guide offers a reload when a new service worker waits. Nothing while the builds are the same.
 */
export function UpdateBanner() {
  const served = useData(builds.live.build);
  const update = useRun(forceUpdate);
  const mine = useResource(ownBuild);
  if (!served || !mine || served === mine) return null;

  return (
    <div
      role="status"
      data-update={served}
      className="flex shrink-0 items-center gap-3 border-b bg-card px-4 py-1.5 text-sm max-sm:px-3"
    >
      <RefreshCw className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        A new version is ready <span className="font-mono text-xs text-muted-foreground">{served}</span>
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
