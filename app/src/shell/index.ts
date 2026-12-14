import { capsule } from "@tinkered/core";

import { codeFace, keptFaces, setCodeFace, setTextFace, textFace } from "./fonts";
import {
  activeDays,
  briefOpen,
  chat,
  dark,
  flipPalette,
  keepChat,
  keepRecent,
  keptActiveDays,
  keptBrief,
  keptMenu,
  keptPanes,
  keptRecents,
  keptTheme,
  keySheet,
  menu,
  older,
  palette,
  panel,
  panes,
  pick,
  project,
  recents,
  setActiveDays,
  setOlder,
  setPalette,
  setBrief,
  setChat,
  setKeySheet,
  setMenu,
  setTip,
  setPane,
  showMission,
  setPanel,
  store,
  switchTypes,
  tip,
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
    recents,
    keepRecent,
    showMission,
    switchTypes,
    keptRecents,
    activeDays,
    setActiveDays,
    keptActiveDays,
    older,
    setOlder,
    menu,
    setMenu,
    keptMenu,
    briefOpen,
    setBrief,
    keptBrief,
    panes,
    setPane,
    keptPanes,
    keySheet,
    setKeySheet,
    tip,
    setTip,
    textFace,
    codeFace,
    setTextFace,
    setCodeFace,
    keptFaces,
  },
  hooks: {
    async start({ next, run, closing }) {
      await next();

      // the look the tab kept: the page has its class already (cmds/index.html), the cell follows
      await run(keptTheme, {}, { role: "handler", explain: "The kept theme" });
      await run(keptActiveDays, {}, { role: "handler", explain: "The kept active days" });
      await run(keptMenu, {}, { role: "handler", explain: "The kept missions menu" });
      await run(keptBrief, {}, { role: "handler", explain: "The kept brief" });
      await run(keptPanes, {}, { role: "handler", explain: "The kept widths of the panes" });
      await run(keptRecents, {}, { role: "handler", explain: "The kept recent missions" });

      // the faces the tab kept: the page names them already (cmds/index.html), the cells follow
      await run(keptFaces, {}, { role: "handler", explain: "The kept faces" });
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
