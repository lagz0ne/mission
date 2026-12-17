import { realpathSync } from "node:fs";
import type { BunPlugin } from "bun";

/**
 * One Core in the process. The board reuses the mission tools in `../src/mission`, which import
 * `@tinkered/core` from the repo root's node_modules (another version). Two Cores do not know each
 * other's units (InvalidDependency), so a load of the root's Core module becomes a re-export of
 * the app's. Used by the runtime (`bunfig.toml` preload) and by the server build.
 */
const app = new URL("..", import.meta.url).pathname;
const rootCore = new URL("../../node_modules/@tinkered/core/dist/", import.meta.url).pathname;

export const oneCore: BunPlugin = {
  name: "one-core",
  setup(build) {
    const at = [rootCore, realpathSync(rootCore) + "/"].map(path => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    build.onLoad({ filter: new RegExp(`^(?:${at})(index|testing)\\.mjs$`) }, (args) => {
      const sub = args.path.endsWith("/testing.mjs") ? "/testing" : "";
      const target = Bun.resolveSync(`@tinkered/core${sub}`, app);
      return { contents: `export * from ${JSON.stringify(target)};`, loader: "js" };
    });
  },
};
