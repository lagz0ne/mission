import { afterAll, beforeEach } from "vite-plus/test";
import { commands } from "vite-plus/test/browser/context";

/**
 * Each test starts from a tab with no kept state: the files a worker runs one after another share one localStorage, so
 * a key one test left (keys-typing left the menu kept shut, which folds every later menu on a desktop) would start the
 * next one. Every key the app keeps is `mission.*` (src/shell/state.ts, fonts.ts, paseo/plugins.ts). A test that wants
 * a key sets it in its own body, after this.
 */
beforeEach(() => {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("mission.")) localStorage.removeItem(key);
  }
});

/** Leaves the page's exits where `tinker check` reads them: one file a test file. */
afterAll(async () => {
  const exits = localStorage.getItem("tinker.exits");
  if (exits) await commands.writeFile(`.tinker/exits/${crypto.randomUUID()}.json`, exits);
});
