import { useNavigate } from "@tanstack/react-router";
import { useData } from "@tinkered/react";
import { lazy, Suspense } from "react";

import { running } from "./state";

// The plugin slots in the frame, start code: small, and the plugin runtime loads only once a plugin runs.
const PluginFrame = lazy(() => import("./runtime").then((m) => ({ default: m.PluginFrame })));
const PluginLayer = lazy(() => import("./runtime").then((m) => ({ default: m.PluginLayer })));

/** Plugin places in the Rail, under Mission's own; a phone keeps to its four tabs. */
export function PluginRail() {
  const all = useData(running);
  const navigate = useNavigate();
  const rows = Object.values(all).flatMap((one) =>
    one.items.flatMap((item) => (item.slot === "sidebar" ? [{ one, item }] : [])),
  );
  if (!rows.length) return null;
  return (
    <div className="mt-2 flex flex-col items-center gap-1 border-t pt-2 max-sm:hidden">
      {rows.map(({ one, item }) => (
        <Suspense key={`${one.plugin}/${item.id}`} fallback={null}>
          <PluginFrame installation={one.installation}>
            {(host) => (
              <item.Component
                {...host}
                currentScreen={null}
                openScreen={({ screenId, params }) =>
                  void navigate({
                    to: "/plugins/$plugin/$screen",
                    params: { plugin: one.plugin, screen: screenId },
                    search: params ?? {},
                  })
                }
                openPopover={() => undefined}
              />
            )}
          </PluginFrame>
        </Suspense>
      ))}
    </div>
  );
}

/** The toasts layer, while a plugin runs. */
export function PluginToasts() {
  const any = useData(running, (all) => Object.keys(all).length > 0);
  return any ? (
    <Suspense fallback={null}>
      <PluginLayer />
    </Suspense>
  ) : null;
}
