import { capsule } from "@tinkered/core";

import {
  activeDays,
  chat,
  dark,
  flipPalette,
  keepChat,
  keptActiveDays,
  keptTheme,
  older,
  palette,
  panel,
  pick,
  project,
  setActiveDays,
  setOlder,
  setPalette,
  setChat,
  setPanel,
  store,
  toggleTheme,
} from "./state";

/**
 * The app's frame in the tab: the project shown, the theme, the ⌘K palette, the progress panel and the last chat.
 * Pages read the cells and run the ops.
 */
export const shell = capsule({
  label: "shell",
  config: { store: store.optional },
  exports: {
    project,
    dark,
    palette,
    pick,
    toggleTheme,
    keptTheme,
    setPalette,
    flipPalette,
    panel,
    setPanel,
    chat,
    setChat,
    keepChat,
    activeDays,
    setActiveDays,
    keptActiveDays,
    older,
    setOlder,
  },
  hooks: {
    async start({ next, run, closing }) {
      await next();
      // the look the tab kept: the page has its class already (cmds/index.html), the cell follows
      await run(keptTheme, {}, { role: "handler", explain: "The kept theme" });
      await run(keptActiveDays, {}, { role: "handler", explain: "The kept active days" });
      // ⌘K (Ctrl+K off a Mac) anywhere in the tab. The listener goes when the scope closes.
      globalThis.document?.addEventListener(
        "keydown",
        (event) => {
          if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
          event.preventDefault();
          void run(flipPalette, {}, { role: "handler", explain: "The palette key" });
        },
        { signal: closing },
      );
    },
  },
});
