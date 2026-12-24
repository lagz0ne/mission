import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";

import { board } from "./index";
import { editDraft, newDraft } from "./new-draft";
import { projectList } from "./project-list";

// A new project from Mission (the human, 12-13: "We'll need to be able to create new project ... Make use of what's
// provided by paseo already"). Paseo makes or finds its folder, as its own app's Add project does: a new folder in a
// parent (createProjectDirectory), a clone of a GitHub repo into a parent (cloneGithubProject, as `paseo clone --dir`),
// or a folder already here (addProject); each is then a Paseo project too. Then Mission's server puts it in the
// mission config file by its name, so `mission new <name>/<slug>` takes it (src/board/page.server.ts addProjectOf).

/** How the folder comes: made new, cloned from GitHub, or one already on the machine. */
export const ways = ["folder", "clone", "existing"] as const;

const input = z.object({
  name: z.string().check(z.regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)),
  how: z.enum(ways),
  /** the parent folder (folder, clone), or the folder itself (existing) */
  where: z.string().check(z.regex(/\S/)),
  /** owner/repo or a git URL, for a clone */
  repo: z.string(),
});

/** What Paseo says of a project it made or found: its folder, or why not. */
const placed = z.custom<{
  project?: { projectRootPath: string } | null;
  directoryPath?: string | null;
  checkoutPath?: string | null;
  error?: string | null;
}>((value) => typeof value === "object" && value !== null);

/** Asks Paseo for the folder, the way `how` says; says where it is, or why not. */
export const placeProject = operation({
  label: "board.project.place",
  input,
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input: { name, how, where, repo } }) => {
    const parent = where.trim();
    const asks = {
      folder: { method: "createProjectDirectory", args: [{ parentPath: parent, name }] },
      clone: {
        method: "cloneGithubProject",
        args: [{ repo: repo.trim(), targetDirectory: parent }],
      },
      existing: { method: "addProject", args: [parent] },
    };
    const answer = await call.run({ input: asks[how] });
    if (answer.kind === "failed") return answer;

    const said = placed.parse(answer.value);
    if (said.error) return { kind: "failed", error: said.error } as const;

    const dir = [said.project?.projectRootPath, said.directoryPath, said.checkoutPath].find(
      Boolean,
    );
    if (!dir) return { kind: "failed", error: "Paseo gave no folder" } as const;
    return { kind: "placed", dir } as const;
  },
});

/** Makes a project: Paseo's folder first, then Mission's config; the dialog's project picks it, over a + pick. */
export const makeProject = operation({
  label: "board.project.make",
  input,
  depends: {
    place: placeProject,
    add: board.api["project.add"],
    list: projectList.controller,
    draft: newDraft.controller,
    editDraft,
  },
  run: async ({ place, add, list, draft, editDraft }, { input }) => {
    const original = draft.get().projectRevision;
    const placedAt = await place.run({ input });
    if (placedAt.kind === "failed") return placedAt;

    const added = await add.run({ input: { name: input.name, dir: placedAt.dir } });
    if (added.kind === "failed") {
      return { kind: "refused", dir: placedAt.dir, why: added.why } as const;
    }

    const now = list.get();
    list.set({
      ...now,
      names: [...now.names.filter((one) => one !== added.name), added.name].sort(),
    });
    // A newer choice or a fresh dialog wins over this late reply.
    if (draft.get().projectRevision === original) editDraft.run({ input: { project: added.name } });
    return { kind: "made", name: added.name, dir: added.dir } as const;
  },
});
