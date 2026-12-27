import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";
import { PRIVATE_LOGIN } from "@/paseo/account-contract";
import { bridge } from "@/paseo/bridge";
import { hostList, hostViews, loadHosts } from "@/paseo/hosts";
import { farTerms, killTerminal } from "@/paseo/terminals";

import { ownerWord, termsApi } from "./contract";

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

/** A live terminal; `server`: the linked host it is on (a far lead's host), none for this daemon. */
export type LiveTerm = z.infer<typeof term> & { server?: string };

const listed = z.object({ terminals: z.array(term) });

/** Every live terminal as last read, whether a read came in, and the last error ("" for none). */
export const liveTerms = data<{ terms: readonly LiveTerm[]; read: boolean; error: string }>({
  label: "terms.list",
  initial: { terms: [], read: false, error: "" },
});

/**
 * The daemon's terminals, or a host's (`server`): Paseo's answer, or a fault of the wire as a failed answer with why. An
 * offline tab's socket fails each call unsent ("link"): the list says Paseo is out of reach, and no read throws into the
 * page (mission/bugee b-offline-link).
 */
const listTerminals = operation({
  label: "terms.listTerminals",
  input: z.object({ server: z.optional(z.string()) }),
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input: { server } }) => {
    try {
      return await call.run({
        input: { method: "listTerminals", args: [], ...(server ? { server } : {}) },
      });
    } catch (error) {
      if (!bridge.api.fault.is(error)) throw error;
      return {
        kind: "failed",
        error: error.fault === "link" ? "Paseo is out of reach" : error.message,
      } as const;
    }
  },
});

/** One far lead's host's terminals, written into `liveTerms` as they come; why not, when that host cannot list them. */
const loadHost = operation({
  label: "terms.loadHost",
  input: z.object({ server: z.string() }),
  depends: {
    listTerminals,
    list: liveTerms.controller,
    hosts: farTerms.controller,
  },
  run: async ({ listTerminals, list, hosts }, { input: { server } }) => {
    const answer = await listTerminals.run({ input: { server } });
    const got = listed.safeParse(answer.kind === "done" ? answer.value : null);
    // a host that cannot list them cannot know: its last ones stay
    if (!got.success) {
      return answer.kind === "failed" ? answer.error : `Host ${server} gave no terminals`;
    }

    const fresh = got.data.terminals
      .filter((term) => term.name !== PRIVATE_LOGIN)
      .map((each) => ({ ...each, server }));
    const now = list.get();
    // Each host owns a contiguous group. Appending it again would move every later row on each reply.
    const start = now.terms.findIndex((each) => each.server === server);
    const terms = now.terms.filter((each) => each.server !== server);
    terms.splice(start < 0 ? terms.length : start, 0, ...fresh);
    list.set({ ...now, terms });
    hosts.set({ ...hosts.get(), ...Object.fromEntries(fresh.map((each) => [each.id, server])) });
    return "";
  },
});

/**
 * Reads every terminal (no folder, no workspace: all of them) into `liveTerms`: the daemon's, and each far lead's
 * host's (mission/bugee S7). Each is written as it comes, home's first: a slow host does not hold the list. A host that
 * cannot list them cannot know: its last ones stay, and the list says why once every host has answered.
 */
export const loadAll = operation({
  label: "terms.load",
  input: z.object({}),
  depends: {
    listTerminals,
    list: liveTerms.controller,
    far: bridge.live.farLeads.where({}),
    directory: hostList.controller,
    loadHost,
  },
  run: async ({ listTerminals, list, far, directory, loadHost }) => {
    const linked = directory
      .get()
      .hosts.flatMap((host) =>
        host.enabled && host.status === "online" && host.serverId ? [host.serverId] : [],
      );
    const servers = [...new Set([...linked, ...[...far.get()].map((one) => one.server)])];
    const away = Promise.all(servers.map((server) => loadHost.run({ input: { server } })));
    const answer = await listTerminals.run({ input: {} });
    const read = listed.safeParse(answer.kind === "done" ? answer.value : null);
    if (!read.success) {
      const error = answer.kind === "failed" ? answer.error : "Paseo gave no terminals";
      list.set({ ...list.get(), error });
      await away;
      return { kind: "failed", error } as const;
    }

    // home's now, beside the hosts' as they are (each host writes its own as it comes)
    // Keep hosts with no lead too, as long as the directory lists them.
    const there = () =>
      list.get().terms.filter((each) => each.server !== undefined && servers.includes(each.server));
    // Keep the last warning above the rows until all hosts have had a chance to clear it.
    list.set({
      ...list.get(),
      terms: [...read.data.terminals.filter((term) => term.name !== PRIVATE_LOGIN), ...there()],
      read: true,
    });

    const errors = (await away).filter((error) => error !== "");
    list.set({ ...list.get(), error: errors.join("; ") });
    return { kind: "read", count: list.get().terms.length } as const;
  },
});

/**
 * Ends a terminal: the daemon that has it (`termHost`) kills it, then its "end" line is written, and the list is read
 * again.
 */
export const endTerm = operation({
  label: "terms.endOne",
  input: z.object({ id: z.string(), server: z.optional(z.string()) }),
  depends: { killTerminal, loadAll },
  run: async ({ killTerminal, loadAll }, { input }) => {
    const killed = await killTerminal.run({
      input: { terminal: input.id, server: input.server, workspace: "", dir: "" },
    });
    if (killed.kind === "failed") return killed;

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

/** Only workspaces reported by this server may supply the remote path and id. */
export const terminalServer = data({
  label: "terms.server",
  initial: { server: "", workspace: "", scratch: false },
});

export const linkedPlace = operation({
  label: "terms.linkedPlace",
  input: z.object({ server: z.string(), workspace: z.string() }),
  depends: { views: hostViews.controller },
  run: ({ views }, { input }) => {
    const view = views.get()[input.server];
    if (view?.state !== "done") return null;
    const space = view.workspaces.find((one) => one.id === input.workspace);
    if (!space?.dir) return null;

    const lead = view.agents.find(
      (one) => one.workspaceId === space.id && one.labels.role === "lead",
    );
    const owner =
      space.mission ||
      (lead ? [lead.labels.project, lead.labels.mission].join("/") : space.project);
    return { owner: ownerWord.test(owner) ? owner : "", dir: space.dir, workspace: space.id };
  },
});

/** A terminal the daemon makes in a folder, in its workspace when there is one: its id, or "" and why. */
export const makeAt = operation({
  label: "terms.makeAt",
  input: z.object({
    dir: z.string(),
    workspace: z.string(),
    name: z.string(),
    server: z.optional(z.string()),
  }),
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input }) => {
    const options = input.workspace === "" ? {} : { workspaceId: input.workspace };
    const answer = await call.run({
      input: {
        method: "createTerminal",
        server: input.server,
        args: [input.dir, input.name, null, options],
      },
    });

    const read = made.parse(answer.kind === "done" ? answer.value : null);
    return { id: read.id, error: answer.kind === "failed" ? answer.error : read.error };
  },
});

// Paseo needs an active workspace even for an unowned terminal. Keep one background
// workspace per server in this tab. The selected daemon expands ~ and creates the
// directory exclusively. Never adopt an existing path, including a symlink.
const scratch = data<Record<string, { dir: string; workspace: string } | undefined>>({
  label: "terms.scratch",
  initial: {},
});

const createdDir = z.object({
  directoryPath: z.nullable(z.string()),
  error: z.nullable(z.string()),
});

const createdSpace = z.object({
  workspace: z.nullable(z.object({ id: z.string(), workspaceDirectory: z.string() })),
  error: z.nullable(z.string()),
});

const scratchHost = z.object({ server: z.optional(z.string()) });

const scratchFolder = operation({
  label: "terms.scratch.folder",
  input: scratchHost,
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input: { server } }) => {
    const nonce = crypto.getRandomValues(new Uint32Array(4));
    const name =
      ".mission-scratch-" + Array.from(nonce, (n) => n.toString(16).padStart(8, "0")).join("");
    const made = await call.run({
      input: { server, method: "createProjectDirectory", args: [{ parentPath: "~", name }] },
    });
    if (made.kind === "failed") return made.error;

    const folder = createdDir.safeParse(made.value).data;
    if (folder?.error) return folder.error;
    const dir = folder?.directoryPath;
    if (!dir?.startsWith("/") || !dir.endsWith("/" + name)) {
      return "Paseo did not create the scratch folder.";
    }
    return { dir, name };
  },
});

const openScratch = operation({
  label: "terms.scratch.open",
  input: z.object({ ...scratchHost.shape, dir: z.string(), name: z.string() }),
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input: { dir, name, server } }) => {
    const opened = await call.run({
      input: {
        server,
        method: "createWorkspace",
        args: [
          {
            source: { kind: "directory", path: dir },
            title: "Scratch terminals",
            background: true,
            idempotencyKey: name,
          },
        ],
      },
    });
    if (opened.kind === "failed") return opened.error;
    const result = createdSpace.safeParse(opened.value).data;
    if (result?.error) return result.error;
    const space = result?.workspace;
    if (!space?.id || space.workspaceDirectory !== dir) {
      return "Paseo did not open the scratch workspace.";
    }

    return { dir, workspace: space.id };
  },
});

const scratchPlace = operation({
  label: "terms.scratch.place",
  input: scratchHost,
  depends: { openScratch, scratchFolder, cache: scratch.controller },
  run: async ({ openScratch, scratchFolder, cache }, { input: { server } }) => {
    const key = "server:" + (server ?? "");
    const cached = cache.get()[key];
    if (cached) return { ...cached, owner: "" };

    const folder = await scratchFolder.run({ input: { server } });
    if (typeof folder === "string") return folder;
    const { dir, name } = folder;
    const ready = await openScratch.run({ input: { dir, name, server } });
    if (typeof ready === "string") return ready;
    cache.set({ ...cache.get(), [key]: ready });
    return { ...ready, owner: "" };
  },
});

const destination = z.object({
  owner: z.string(),
  server: z.optional(z.string()),
  workspace: z._default(z.string(), ""),
  scratch: z._default(z.boolean(), false),
});

const terminalPlace = operation({
  label: "terms.destination",
  input: destination,
  depends: { placeOf, linkedPlace, scratchPlace },
  run: async ({ placeOf, linkedPlace, scratchPlace }, { input }) => {
    const { owner, server, workspace } = input;
    if (input.scratch) return scratchPlace.run({ input: { server } });
    if (server) {
      return (
        linkedPlace.run({ input: { server, workspace } }) ??
        "Choose an available workspace on this server."
      );
    }

    const local = await placeOf.run({ input: { owner } });
    return local.dir ? { ...local, owner } : "No folder for " + owner + ": it has no workspace";
  },
});

/** Only a terminal for an owner gets an ownership record. */
export const newOwned = operation({
  label: "terms.new",
  input: z.object({ ...destination.shape, name: z.string() }),
  depends: {
    terminalPlace,
    makeAt,
    own: termsApi["terms.own"],
    hosts: farTerms.controller,
    cache: scratch.controller,
  },
  run: async ({ terminalPlace, makeAt, own, hosts, cache }, { input }) => {
    const { server, name } = input;
    const place = await terminalPlace.run({ input });
    if (typeof place === "string") return { kind: "failed", error: place } as const;

    const one = await makeAt.run({
      input: { dir: place.dir, workspace: place.workspace, name, server },
    });
    if (one.id === "") {
      if (input.scratch) cache.set({ ...cache.get(), ["server:" + (server ?? "")]: undefined });
      return { kind: "failed", error: one.error } as const;
    }

    if (server) hosts.set({ ...hosts.get(), [one.id]: server });
    if (place.owner) await own.run({ input: { id: one.id, owner: place.owner, name, made: true } });
    // The list reads afresh when it mounts. Opening must not wait for other servers.
    return { kind: "made", id: one.id, space: place.workspace, server } as const;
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
  depends: { loadAll, loadHosts },
  factory: ({ loadAll, loadHosts }) => ({
    live: (box: HTMLElement | null) => {
      if (!box) return undefined;

      const read = () => {
        if (!document.hidden) void loadAll.run({ input: {} });
      };
      read();
      // offline, the hosts' read is a fault of the wire: no hosts this time; the timer reads again
      void loadHosts
        .run({ input: {} })
        .then((answer) => {
          if (answer.kind === "listed" && answer.count && box.isConnected) read();
        })
        .catch((error: unknown) => {
          if (!bridge.api.fault.is(error)) throw error;
        });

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
