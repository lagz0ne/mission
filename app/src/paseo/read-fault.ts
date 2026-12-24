import { resource } from "@tinkered/core";

import { bridge } from "./bridge";

/** A broken browser link rejects the RPC before the daemon can return a failed answer: a read says so, and ends. */
export const readFault = resource({
  label: "paseo.fault",
  factory: () => (error: unknown) => {
    if (!bridge.api.fault.is(error)) throw error;
    return {
      kind: "failed",
      error: error.fault === "link" ? "Paseo is out of reach" : error.message,
    } as const;
  },
});
