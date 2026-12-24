import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "./index";

// The projects a new mission may go in: each one of the mission config file (a project with no mission yet too),
// read when the New mission dialog opens; a project made there joins them at once (src/board/projects.ts).

/** The projects of the config file as last read, the folder a new one goes in, and the one just made. */
export type Projects = {
  state: "idle" | "loading" | "done" | "failed";
  least?: boolean;
  farDoer?: boolean;
  names: readonly string[];
  parent: string;
  /** a project made in this dialog: the mission's project picks it */
  made: string;
  error: string;
};

export const projectList = data<Projects>({
  label: "board.projects",
  initial: { state: "idle", names: [], parent: "", made: "", error: "" },
});

/** Reads the config file's projects into `projectList`. */
export const readProjects = operation({
  label: "board.projects.read",
  input: z.object({}),
  depends: { read: board.api["projects.read"], list: projectList.controller },
  run: async ({ read, list }) => {
    list.set({ ...list.get(), state: "loading", error: "" });
    try {
      const got = await read.run({ input: {} });
      list.set({
        ...list.get(),
        state: "done",
        names: got.projects.map((one) => one.name),
        parent: got.parent,
        least: got.least,
        farDoer: got.farDoer,
      });
      return { kind: "read", count: got.projects.length } as const;
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      list.set({ ...list.get(), state: "failed", error: why });
      return { kind: "failed", why } as const;
    }
  },
});
