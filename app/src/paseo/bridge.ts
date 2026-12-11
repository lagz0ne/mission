import { capsule } from "@tinkered/core";

import { paseoApi, paseoLive } from "./contract";

/** Paseo through Mission's server: its live agents and its calls. Each side installs its half. */
export const bridge = capsule({
  label: "paseo.bridge",
  exports: { api: paseoApi, live: paseoLive },
});
