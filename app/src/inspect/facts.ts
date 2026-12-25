import { operation } from "@tinkered/core";

import { ownBuild } from "@/shell/build";

import { errorKeeper } from "./errors";

/**
 * What a picture does not show, in short: when, where, the build, the view's size, and the last errors, five at most,
 * each cut. An error's text can hold an address or a name: a person sees it before it goes to a chat.
 */
export const factsOf = operation({
  label: "inspect.facts",
  depends: { errorKeeper, ownBuild },
  run: ({ errorKeeper, ownBuild }) => ({
    at: new Date().toISOString(),
    path: location.pathname + location.search,
    build: ownBuild,
    size: `${innerWidth}x${innerHeight}@${Math.round(devicePixelRatio * 100) / 100}`,
    errors: errorKeeper.kept.slice(-5).map(({ at, kind, message }) => ({
      at,
      kind,
      message: message.length > 300 ? message.slice(0, 300) + "…" : message,
    })),
  }),
});
