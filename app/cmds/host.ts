import { run } from "@tinkered/bun";

import main from "./server";

/**
 * Built: `vp build` made the client in dist/client, `bun build` made this the bundle dist/host.js that the installed
 * Bun runs (dist/server is its launcher). `run` owns signals and the exit code; `serve` in the root listens.
 */
await run(main);
