import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";
import { bridge } from "@/paseo/bridge";

import { termsApi } from "./contract";

// Every live terminal of the daemon, in one flat list (the human, 12-16: "it is quite pointless to tie those to a
// project"): read through Mission's server, again while the list shows, as the tab comes back, and after each action.
// A new one goes where its owner works: a mission's workspace, a project's folder; then its owner's line is written.

/** A terminal as the daemon lists it. */
const term = z.object({
  id: z.string(),
  name: z.string(),
  title: z.optional(z.nullable(z.string())),
  workspaceId: z.optional(z.nullable(z.string())),
  cwd: z.optional(z.nullable(z.string())),
  createdAt: z.optional(z.nullable(z.string())),
});

/** A live terminal. */
export type LiveTerm = z.infer<typeof term>;

const listed = z.object({ terminals: z.array(term) });

/** Every live terminal as last read, whether a read came in, and the last error ("" for none). */
export const liveTerms = data<{ terms: readonly LiveTerm[]; read: boolean; error: string }>({
  label: "terms.list",
  initial: { terms: [], read: false, error: "" },
});

/** Reads every terminal of the daemon (no folder, no workspace: all of them) into `liveTerms`. */
export const loadAll = operation({
  label: "terms.load",
  input: z.object({}),
  depends: { call: bridge.api["daemon.call"], list: liveTerms.controller },
  run: async ({ call, list }) => {
    const answer = await call.run({ input: { method: "listTerminals", args: [] } });
    const read = listed.safeParse(answer.kind === "done" ? answer.value : null);
    if (!read.success) {
      const error = answer.kind === "failed" ? answer.error : "Paseo gave no terminals";
      list.set({ ...list.get(), error });
      return { kind: "failed", error } as const;
    }

    list.set({ terms: read.data.terminals, read: true, error: "" });
    return { kind: "read", count: read.data.terminals.length } as const;
  },
});

/** Ends a terminal: the daemon kills it, then its "end" line is written, and the list is read again. */
export const endTerm = operation({
  label: "terms.endOne",
  input: z.object({ id: z.string() }),
  depends: { call: bridge.api["daemon.call"], end: termsApi["terms.end"], loadAll },
  run: async ({ call, end, loadAll }, { input }) => {
    const killed = await call.run({ input: { method: "killTerminal", args: [input.id] } });
    if (killed.kind === "failed") return { kind: "failed", error: killed.error } as const;

    await end.run({ input: { id: input.id } });
    await loadAll.run({ input: {} });
    return { kind: "ended" } as const;
  },
});

/** A new terminal's id, or the daemon's words for why there is none. */
const made = z.catch(
  z.pipe(
    z.object({ terminal: z.nullable(term), error: z.nullable(z.string()) }),
    z.transform((one) => ({
      id: one.terminal?.id ?? "",
      error: one.error || "Paseo made no terminal",
    })),
  ),
  { id: "", error: "Paseo made no terminal" },
);

/** A project's folder, as the mission config file has it; "" for a mission, or a project it does not have. */
export const projectDir = operation({
  label: "terms.projectDir",
  input: z.object({ owner: z.string() }),
  depends: { projects: board.api["projects.read"] },
  run: async ({ projects }, { input }) => {
    if (input.owner.includes("/")) return "";

    const listed = await projects.run({ input: {} });
    return listed.projects.find((one) => one.name === input.owner)?.dir ?? "";
  },
});

/**
 * Where a new terminal of `owner` opens: a mission's workspace (the one its metadata names), a project's folder (the
 * mission config file's), with the workspace there when Paseo has one. Empty: no place.
 */
export const placeOf = operation({
  label: "terms.place",
  input: z.object({ owner: z.string() }),
  depends: { spaces: bridge.live.workspaces.where({}), projectDir },
  run: async ({ spaces, projectDir }, { input }) => {
    const dir = await projectDir.run({ input });
    const space = spaces
      .get()
      .find((one) => (dir === "" ? one.mission === input.owner : one.dir === dir));
    return { dir: dir || (space?.dir ?? ""), workspace: space?.id ?? "" };
  },
});

/** A terminal the daemon makes in a folder, in its workspace when there is one: its id, or "" and why. */
export const makeAt = operation({
  label: "terms.makeAt",
  input: z.object({ dir: z.string(), workspace: z.string(), name: z.string() }),
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input }) => {
    const options = input.workspace === "" ? {} : { workspaceId: input.workspace };
    const answer = await call.run({
      input: { method: "createTerminal", args: [input.dir, input.name, null, options] },
    });

    const read = made.parse(answer.kind === "done" ? answer.value : null);
    return { id: read.id, error: answer.kind === "failed" ? answer.error : read.error };
  },
});

/** A new terminal for its owner, where the owner works, with its "own" line; its id and workspace, or why not. */
export const newOwned = operation({
  label: "terms.new",
  input: z.object({ owner: z.string(), name: z.string() }),
  depends: { placeOf, makeAt, own: termsApi["terms.own"], loadAll },
  run: async ({ placeOf, makeAt, own, loadAll }, { input }) => {
    const place = await placeOf.run({ input: { owner: input.owner } });
    if (place.dir === "") {
      return {
        kind: "failed",
        error: `No folder for ${input.owner}: it has no workspace`,
      } as const;
    }

    const one = await makeAt.run({ input: { ...place, name: input.name } });
    if (one.id === "") return { kind: "failed", error: one.error } as const;

    const owned = await own.run({
      input: { id: one.id, owner: input.owner, name: input.name, made: true },
    });
    await loadAll.run({ input: {} });
    return { kind: "made", id: one.id, space: place.workspace, owned: owned.kind } as const;
  },
});

/** How often the list reads the terminals again while it shows, in ms. */
const every = 5000;

/**
 * The list's refs: `live` reads the terminals when the list shows, again every few seconds while the tab shows and at
 * once when it comes back, until the list goes; `once` reads them when a box shows (a mission's strip).
 */
export const termsKit = resource({
  label: "terms.kit",
  depends: { loadAll },
  factory: ({ loadAll }) => ({
    live: (box: HTMLElement | null) => {
      if (!box) return undefined;

      const read = () => {
        if (!document.hidden) void loadAll.run({ input: {} });
      };
      read();

      const timer = setInterval(read, every);
      document.addEventListener("visibilitychange", read);
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", read);
      };
    },
    once: (box: HTMLElement | null) => {
      if (box) void loadAll.run({ input: {} });
      return undefined;
    },
  }),
});
