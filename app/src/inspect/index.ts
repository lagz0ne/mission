import { capsule } from "@tinkered/core";

import { inspectApi, inspectLive } from "./contract";

/** Inspection of a live tab: the asks it reads, the call it answers with. The server's side is inspect.server.ts. */
export const inspect = capsule({ label: "inspect", exports: { api: inspectApi, live: inspectLive } });
