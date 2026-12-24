import * as compat from "preact/compat";
import { act } from "preact/test-utils";

/**
 * What the browser tests import as `react` when the page runs on Preact (vite.config.ts `onPreact`): the page's own
 * preact/compat, plus `act` from Preact's test utils. Preact has no `Profiler`. Plain JS: preact/compat's types use
 * `export =`, which a TS re-export cannot pass on.
 */
export * from "preact/compat";
export { act };
export default { ...compat, act };
