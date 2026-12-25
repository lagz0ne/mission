import { capsule } from "@tinkered/core";

import { boardApi, boardLive, pinsApi } from "./contract";

/**
 * The board feature's capsule. `api`: `board.read`; `live`: the missions and the pins, as the ledgers change; `pins`: the
 * human takes one off.
 * The server's work is in `@/board/ledgers.server`.
 */
export const board = capsule({
  label: "board",
  exports: { api: boardApi, live: boardLive, pins: pinsApi },
});
