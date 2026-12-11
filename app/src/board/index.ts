import { capsule } from "@tinkered/core";

import { boardApi } from "./contract";

/** The board feature's capsule. `api`: `board.read`. The server's work is in `@/board/ledgers.server`. */
export const board = capsule({ label: "board", exports: { api: boardApi } });
