import { data, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The tab's own state: which project the board shows, and the theme. No server: a reload starts over.

/** The project the board shows; "all" for every project. */
export const project = data({ label: "shell.project", initial: "all" });

/** Dark is the default look: `cmds/index.html` starts with `class="dark"` on html. */
export const dark = data({ label: "shell.dark", initial: true });

/** Shows one project (its name) or every project ("all"). */
export const pick = operation({
  label: "shell.pick",
  input: z.string().check(z.minLength(1)),
  depends: { project: project.controller },
  run: ({ project }, { input }) => {
    project.set(input);
    return input;
  },
});

/** Light to dark and back: the cell, then the class on html that the theme's `.dark` block reads. */
export const toggleTheme = operation({
  label: "shell.toggleTheme",
  depends: { dark: dark.controller },
  run: ({ dark }) => {
    const next = !dark.get();
    dark.set(next);
    globalThis.document?.documentElement.classList.toggle("dark", next);
    return next;
  },
});

/** The ⌘K palette: open or shut. */
export const palette = data({ label: "shell.palette", initial: false });

/** Opens or shuts the palette, as the dialog asks. */
export const setPalette = operation({
  label: "shell.setPalette",
  input: z.boolean(),
  depends: { palette: palette.controller },
  run: ({ palette }, { input }) => {
    palette.set(input);
    return input;
  },
});

/** Where the tab keeps the last chat it showed: the app opens on it (Duke, 2026-12-12). */
export const lastChatKey = "mission.chat.last";

/** The tab's local storage in the page; none in a test that does not give it. */
export const store = tag<Pick<Storage, "getItem" | "setItem">>({ label: "shell.store" });

/** A chat's path: a mission's (`/m/<project>/<slug>`) or an agent's (`/agents/<id>`). */
const chatPath = /^\/(m\/[^/]+\/[^/]+|agents\/[^/]+)$/;

/** Keeps a chat's path as the last one shown; any other path is not a chat, and is not kept. */
export const keepChat = operation({
  label: "shell.keepChat",
  input: z.string(),
  depends: { store: store.optional },
  run: ({ store }, { input }) => {
    if (!chatPath.test(input)) {
      return { kind: "other" } as const;
    }
    if (store.present) {
      store.value.setItem(lastChatKey, input);
    }
    return { kind: "kept", path: input } as const;
  },
});

/** A mission's progress panel: open or shut. */
export const panel = data({ label: "shell.panel", initial: false });

/** Opens or shuts the progress panel. */
export const setPanel = operation({
  label: "shell.setPanel",
  input: z.boolean(),
  depends: { panel: panel.controller },
  run: ({ panel }, { input }) => {
    panel.set(input);
    return input;
  },
});

/** ⌘K or Ctrl+K: the palette opens, or shuts when it is open. */
export const flipPalette = operation({
  label: "shell.flipPalette",
  depends: { palette: palette.controller },
  run: ({ palette }) => {
    const next = !palette.get();
    palette.set(next);
    return next;
  },
});
