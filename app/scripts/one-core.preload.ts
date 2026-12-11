import { plugin } from "bun";

import { oneCore } from "./one-core";

// The runtime half of `one-core.ts`: `bunfig.toml` preloads it for every `bun` run in the app.
await plugin(oneCore);
