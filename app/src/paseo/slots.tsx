import { useData } from "@tinkered/react";
import { lazy, Suspense } from "react";

import { fresh } from "@/shell/stale";

import { running } from "./state";

// The plugin slots in the frame, start code: small, and the plugin runtime loads only once a plugin runs. Each part
// draws in its plugin's own Frame, loaded with it, so it shows at once.
const PluginLayer = lazy(() =>
  fresh(() => import("./runtime")).then((m) => ({ default: m.PluginLayer })),
);

/** The toasts layer, while a plugin runs. */
export function PluginToasts() {
  const any = useData(running, (all) => Object.keys(all).length > 0);
  return any ? (
    <Suspense fallback={null}>
      <PluginLayer />
    </Suspense>
  ) : null;
}
