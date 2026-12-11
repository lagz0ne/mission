import { data, operation } from "@tinkered/core";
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
