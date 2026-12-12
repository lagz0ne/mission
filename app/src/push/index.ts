import { capsule } from "@tinkered/core";

import { pushApi } from "./contract";

/** Push: the calls a tab makes to get the server's key and keep or drop this device. The server's side is `@/push/push.server`. */
export const push = capsule({ label: "push", exports: { api: pushApi } });
