import { useData, useResource } from "@tinkered/react";
import { cn } from "cn";

import { bridge } from "./bridge";
import { offSaid } from "./far";

// A linked server that was switched off for good (far.ts, FarHost.off): one sentence, wherever the app has it.

/** Says the server is off, and since when; nothing for one that is on. `host`: its name in a ledger, or its server id. */
export function SwitchedOff({
  host,
  className,
}: {
  host: string | null | undefined;
  className?: string;
}) {
  const said = useResource(offSaid);
  const off = useData(bridge.live.farReach, (hosts) => said(hosts, host));
  return off ? (
    <p role="status" data-switched-off className={cn("text-sm text-muted-foreground", className)}>
      {off}
    </p>
  ) : null;
}
