import { capsule } from "@tinkered/core";

import { dark, pick, project, toggleTheme } from "./state";

/** The app's frame in the tab: the project shown and the theme. Pages read the cells and run the ops. */
export const shell = capsule({ label: "shell", exports: { project, dark, pick, toggleTheme } });
