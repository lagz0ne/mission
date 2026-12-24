import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { FileRead } from "./contract";

// A workspace's files, as Paseo's app has them (P2 files): a folder lists its folders and files (listDirectory), a file
// shows its text (file.read: the server reads it and sends text, or says what it is). Read when a page shows, never
// watched: a phone pays nothing for a folder it does not look at (Done when 9). A workspace on another host (`host`,
// its server id; "" is this daemon's) is read the same way, through Mission's daemon routed to it.

/** One entry of a folder, as Paseo lists it. */
export type Entry = { name: string; path: string; kind: string; size: number };

/** A folder of a workspace, as last read. `path` is from the workspace's folder; "" is the folder itself. */
export type Folder = {
  host: string;
  dir: string;
  path: string;
  state: "reading" | "read" | "failed";
  entries: readonly Entry[];
  error: string;
};

export const folders = data({
  label: "paseo.files.folders",
  mode: "keyed",
  key: (one: Folder) => ({ host: one.host, dir: one.dir, path: one.path }),
});

/** A file of a workspace, as last read; no member yet: it is being read. */
export type Shown = { host: string; dir: string; path: string; read: FileRead; stale?: string };

export const shownFiles = data({
  label: "paseo.files.shown",
  mode: "keyed",
  key: (one: Shown) => ({ host: one.host, dir: one.dir, path: one.path }),
});

/** What Paseo lists. */
const listed = z.object({
  entries: z.array(
    z.object({ name: z.string(), path: z.string(), kind: z.string(), size: z.number() }),
  ),
});

// A broken browser link rejects the RPC before the daemon can return a failed answer.
const readFault = resource({
  label: "paseo.files.fault",
  factory: () => (error: unknown) => {
    if (!bridge.api.fault.is(error)) throw error;
    return {
      kind: "failed",
      error: error.fault === "link" ? "Paseo is out of reach" : error.message,
    } as const;
  },
});

/** Reads a folder: its folders first, then its files, each by name. */
export const readFolder = operation({
  label: "paseo.files.folder",
  input: z.object({ host: z.string(), dir: z.string(), path: z.string() }),
  depends: { readFault, call: bridge.api["daemon.call"], folders: folders.controller },
  run: async ({ readFault, call, folders }, { input: { host, dir, path } }) => {
    // read before, its entries stay while it reads again: Back shows the list at once, nothing grows
    const kept = folders.of({ host, dir, path }).get()?.entries ?? [];
    folders.set({ host, dir, path, state: "reading", entries: kept, error: "" });

    const answer = await call
      .run({
        input: { method: "listDirectory", args: [dir, path || "."], server: host || undefined },
      })
      .catch(readFault);
    if (answer.kind === "failed") {
      folders.set({
        host,
        dir,
        path,
        state: "failed",
        entries: host ? kept : [],
        error: answer.error,
      });
      return answer;
    }

    const read = listed.safeParse(answer.value);
    if (!read.success) {
      const error = "Paseo's answer did not read";
      folders.set({ host, dir, path, state: "failed", entries: [], error });
      return { kind: "refused", error } as const;
    }

    const entries = [...read.data.entries].sort(
      (a, b) =>
        Number(b.kind === "directory") - Number(a.kind === "directory") ||
        a.name.localeCompare(b.name),
    );
    folders.set({ host, dir, path, state: "read", entries, error: "" });
    return { kind: "read", entries: entries.length } as const;
  },
});

/** Reads a file to show it. */
export const readShown = operation({
  label: "paseo.files.read",
  input: z.object({ host: z.string(), dir: z.string(), path: z.string() }),
  depends: { readFault, read: bridge.api["file.read"], shown: shownFiles.controller },
  run: async ({ readFault, read, shown }, { input: { host, dir, path } }) => {
    const previous = shown.of({ host, dir, path }).get();
    if (!host) shown.delete({ host, dir, path });

    const answer = await read
      .run({ input: { dir, path, server: host || undefined } })
      .catch(readFault);
    if (host && answer.kind === "failed" && previous?.read.kind === "text") {
      shown.set({ ...previous, stale: answer.error });
    } else {
      shown.set({ host, dir, path, read: answer });
    }
    return answer.kind;
  },
});

/**
 * The file the side panel over a chat shows, as Paseo's app opens a file an agent names in a pane beside its chat; or
 * the one it showed last while it closes; null before one opens. `line` is the line to mark, 0 for none.
 */
export type FileView = {
  agent: string;
  space: string;
  host: string;
  path: string;
  line: number;
  open: boolean;
};

export const filePanel = data<FileView | null>({ label: "paseo.files.panel", initial: null });

/** Opens the side panel over this agent's chat on a file of its workspace; the one it showed before goes. */
export const openFile = operation({
  label: "paseo.files.open",
  input: z.object({
    agent: z.string(),
    space: z.string(),
    host: z.string(),
    path: z.string(),
    line: z.number(),
  }),
  depends: { panel: filePanel.controller },
  run: ({ panel }, { input }) => {
    panel.set({ ...input, open: true });
    return { kind: "opened" } as const;
  },
});

/** Shuts this agent's file panel; the file it showed stays while the panel goes, and leaves when another opens. */
export const closeFile = operation({
  label: "paseo.files.close",
  input: z.object({ agent: z.string() }),
  depends: { panel: filePanel.controller },
  run: ({ panel }, { input: { agent } }) => {
    const shown = panel.get();
    if (!shown?.open || shown.agent !== agent) return { kind: "none" } as const;

    panel.set({ ...shown, open: false });
    return { kind: "closed" } as const;
  },
});

const chatAgent = tag<string>({ label: "paseo.files.agent" });

/** Held while a chat shows: as it goes, its file panel shuts, so it is not open again on the way back. */
export const fileHold = resource({
  label: "paseo.files.hold",
  config: { agent: chatAgent.required },
  depends: { close: closeFile },
  factory: ({ close }, { config: { agent }, defer }) => {
    defer(() => void close.run({ input: { agent } }));
    return agent;
  },
});

/** The refs of a folder's list and a file's box: each reads what it shows as it shows, and again at each visit. */
export const filesKit = resource({
  label: "paseo.files.kit",
  depends: { readFolder, readShown },
  factory: ({ readFolder, readShown }) => {
    // a box's ref is the same call for the same folder or file: a render does not read it again
    const refs = new Map<string, (box: HTMLElement | null) => undefined>();
    const self = {
      folder: (host: string, dir: string, path: string) =>
        self.ref(`folder ${host}\n${dir}\n${path}`, () =>
          readFolder.run({ input: { host, dir, path } }),
        ),
      file: (host: string, dir: string, path: string) =>
        self.ref(`file ${host}\n${dir}\n${path}`, () =>
          readShown.run({ input: { host, dir, path } }),
        ),
      /** A marked line: it scrolls to the middle of its box as it shows. */
      mark: (line: HTMLElement | null) => {
        line?.scrollIntoView({ block: "center" });
        return undefined;
      },
      ref: (key: string, read: () => Promise<unknown>) => {
        const known = refs.get(key);
        if (known) return known;

        const made = (box: HTMLElement | null) => {
          if (box) void read();
          return undefined;
        };
        refs.set(key, made);
        return made;
      },
    };
    return self;
  },
});
