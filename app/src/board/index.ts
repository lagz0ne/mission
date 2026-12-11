import { capsule } from "@tinkered/core";

import { boardApi, boardLive } from "./contract";

/**
 * The board feature's capsule. `api`: `board.read`; `live`: the missions, as the ledgers change.
 * The server's work is in `@/board/ledgers.server`.
 */
export const board = capsule({ label: "board", exports: { api: boardApi, live: boardLive } });
