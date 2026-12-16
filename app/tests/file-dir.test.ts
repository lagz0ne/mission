import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";

import { fakeLink, joined } from "./browser/paseo-side";

// A Fable review (12-16, b-file-dir): the server checked that a path stays inside its folder, but the tab names the
// folder too, so file.read {dir: "/etc", path: "passwd"} reached the daemon; and getDirectorySuggestions,
// getCheckoutDiff, listCheckoutCommits and getCommitFileDiff took any folder. A folder is read only when it is a
// workspace's folder of that daemon (a host's own, through its route), or one under it. A workspace made a moment ago
// reads at once: a folder not known reads the daemon's list again.

const notKnown = { kind: "failed", error: "not a folder of a workspace" };

/** A workspace as the daemon lists it, at this folder. */
const space = (id: string, dir: string) =>
  JSON.parse(
    JSON.stringify({
      id,
      projectDisplayName: id,
      name: id,
      workspaceKind: "directory",
      workspaceDirectory: dir,
      projectRootPath: dir,
      status: "idle",
      labels: [],
      metadata: {},
      createdAt: "2026-12-16T08:00:00Z",
    }),
  );

/**
 * A server whose daemon has one workspace, /srv/site; the host srv-h1 has /box/site. `made` is a workspace the daemon
 * lists only when it is asked again; `asked` gets each call and file read the daemon was given.
 */
async function server() {
  const asked: string[] = [];
  const made: object[] = [];

  const fake = fakeLink(
    [],
    false,
    {
      file: async (dir, path, _most, server) => {
        asked.push(`file ${dir} ${path}${server ? ` on ${server}` : ""}`);
        return { kind: "text", mime: "text/plain", size: 2, bytes: new TextEncoder().encode("ok") };
      },
      call: async (method, args, server) => {
        asked.push(`${method} ${JSON.stringify(args)}${server ? ` on ${server}` : ""}`);
        if (method === "fetchWorkspaces") {
          return { entries: [space("w1", "/srv/site"), ...made], pageInfo: { nextCursor: null } };
        }
        return { entries: [] };
      },
      host: async (server) => {
        asked.push(`host ${server}`);
        return { spaces: [space("rw1", "/box/site")], entries: [] };
      },
    },
    [space("w1", "/srv/site")],
  );
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });

  const read = (dir: string, path: string, server?: string) =>
    live.run(bridge.api["file.read"], { input: { dir, path, server } });
  const call = (method: string, args: unknown[], server?: string) =>
    live.run(bridge.api["daemon.call"], { input: { method, args, server } });
  return { asked, made, read, call, close: () => live.close() };
}

test("a folder that is no workspace's is refused for a file, a list, a search or git; the daemon reads nothing", async () => {
  const { asked, read, call, close } = await server();

  expect(await read("/etc", "passwd")).toEqual(notKnown);
  // above a workspace, or beside it with a name that starts the same, is not in it
  expect(await read("/srv", "site/a.ts")).toEqual(notKnown);
  expect(await read("/srv/site-b", "a.ts")).toEqual(notKnown);
  expect(await call("listDirectory", ["/etc", "."])).toEqual(notKnown);
  expect(await call("getDirectorySuggestions", [{ query: "pass", cwd: "/etc" }])).toEqual(notKnown);
  // a search with no folder is the daemon's home folder: refused too
  expect(await call("getDirectorySuggestions", [{ query: "pass" }])).toEqual(notKnown);
  expect(await call("getCheckoutDiff", ["/etc", { mode: "uncommitted" }])).toEqual(notKnown);
  expect(await call("listCheckoutCommits", ["/home"])).toEqual(notKnown);
  expect(await call("getCommitFileDiff", ["/etc", "abc", "passwd"])).toEqual(notKnown);
  expect(await call("listCheckoutCommits", ["srv/site"])).toEqual(notKnown);
  // only the daemon's list of workspaces was read, to look for a new one
  expect(asked.filter((one) => !one.startsWith("fetchWorkspaces "))).toEqual([]);

  await close();
});

test("a workspace's folder, or one under it, still reads: files, lists, searches and git", async () => {
  const { asked, read, call, close } = await server();

  const done = { kind: "done", value: { entries: [] } };
  expect(await read("/srv/site", "src/a.ts")).toEqual({ kind: "text", text: "ok", size: 2 });
  expect(await read("/srv/site/src", "a.ts")).toEqual({ kind: "text", text: "ok", size: 2 });
  expect(await call("listDirectory", ["/srv/site", "."])).toEqual(done);
  expect(await call("getDirectorySuggestions", [{ query: "a", cwd: "/srv/site/src" }])).toEqual(done);
  expect(await call("getCheckoutDiff", ["/srv/site", { mode: "base" }])).toEqual(done);
  expect(await call("listCheckoutCommits", ["/srv/site/"])).toEqual(done);
  expect(await call("getCommitFileDiff", ["/srv/site", "abc", "src/a.ts"])).toEqual(done);
  // a call that names no folder goes as it is
  expect(await call("listProjects", [])).toEqual(done);
  // the list of workspaces may be read first: the server may not have heard them yet
  expect(asked.filter((one) => !one.startsWith("fetchWorkspaces "))).toEqual([
    "file /srv/site src/a.ts",
    "file /srv/site/src a.ts",
    'listDirectory ["/srv/site","."]',
    'getDirectorySuggestions [{"query":"a","cwd":"/srv/site/src"}]',
    'getCheckoutDiff ["/srv/site",{"mode":"base"}]',
    'listCheckoutCommits ["/srv/site/"]',
    'getCommitFileDiff ["/srv/site","abc","src/a.ts"]',
    "listProjects []",
  ]);

  await close();
});

test("a workspace made after the server started reads at once", async () => {
  const { asked, made, read, close } = await server();

  made.push(space("w2", "/srv/new"));
  expect(await read("/srv/new", "a.ts")).toEqual({ kind: "text", text: "ok", size: 2 });
  expect(asked.at(-1)).toBe("file /srv/new a.ts");

  await close();
});

test("folders not known in a loop, or at once, read the daemon's list once, not once each", async () => {
  const { asked, read, call, close } = await server();

  await Promise.all([read("/gone", "a"), read("/gone", "b"), call("listDirectory", ["/gone", "."])]);
  for (const path of ["c", "d", "e"]) expect(await read("/gone", path)).toEqual(notKnown);
  expect(asked.filter((one) => one.startsWith("fetchWorkspaces ")).length).toBeLessThanOrEqual(2);
  expect(asked.filter((one) => !one.startsWith("fetchWorkspaces "))).toEqual([]);

  await close();
});

test("a host's folder is the host's workspace's; this daemon's folder is not one of the host's", async () => {
  const { asked, read, call, close } = await server();

  expect(await call("listDirectory", ["/box/site", "."], "srv-h1")).toEqual({
    kind: "done",
    value: { entries: [] },
  });
  expect(await read("/box/site", "a.ts", "srv-h1")).toEqual({ kind: "text", text: "ok", size: 2 });
  expect(await call("listDirectory", ["/srv/site", "."], "srv-h1")).toEqual(notKnown);
  expect(await read("/etc", "passwd", "srv-h1")).toEqual(notKnown);
  expect(asked.filter((one) => !one.startsWith("host "))).toEqual([
    'listDirectory ["/box/site","."] on srv-h1',
    "file /box/site a.ts on srv-h1",
  ]);

  await close();
});
