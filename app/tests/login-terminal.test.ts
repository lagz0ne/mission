import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test, vi } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { loginTerminal } from "@/paseo/login-terminal.server";
import { daemonEnv } from "@/paseo/own.server";

import { fakeLink } from "./browser/paseo-side";

// The one folder and workspace that sign-ins and checks use on each server: found again after a restart of the app,
// and never one that Mission did not make. The daemon here keeps its folders, its workspaces and the keys of what it
// made, as Paseo 0.21 and 0.22 do.

type Space = { id: string; workspaceDirectory: string; title: string; background: boolean };

function daemon(home: string) {
  const folders = new Set<string>();
  const spaces = new Map<string, Space>();
  const made = new Map<string, string>();
  const state = { refuse: "", drop: "", calls: [] as string[], ids: 0 };
  const terminals: { dir: string; space: string }[] = [];

  const answers: Record<string, (asked: any, name: any, _: any, more: any) => unknown> = {
    createProjectDirectory: ({ name }) => {
      const directoryPath = home + "/" + name;
      if (folders.has(directoryPath)) {
        return { directoryPath, error: "Directory already exists", errorCode: "directory_exists" };
      }
      folders.add(directoryPath);
      return { directoryPath, error: null, errorCode: null };
    },
    createWorkspace: ({ source, title, background, idempotencyKey }) => {
      const known = made.get(idempotencyKey);
      if (known === "unknown") {
        return { workspace: null, error: "workspace_request_outcome_unknown" };
      }

      // a key that was used gives the workspace it made, also when a person archived that since
      const id = known ?? "w" + state.ids++;
      const space = { id, workspaceDirectory: source.path, title, background };
      if (!known) spaces.set(id, space);
      made.set(idempotencyKey, id);
      return { workspace: space, error: null };
    },
    createTerminal: (dir, _name, _id, { workspaceId }) => {
      if (state.refuse) return { terminal: null, error: state.refuse };
      if (!spaces.has(workspaceId)) {
        return { terminal: null, error: "Workspace " + workspaceId + " is not active" };
      }
      terminals.push({ dir, space: workspaceId });
      return { terminal: { id: "t" + terminals.length }, error: null };
    },
    fetchWorkspaces: ({ filter }) => ({
      entries: [...spaces.values()].filter(
        (one) =>
          one.workspaceDirectory === filter.cwd && (filter.includeBackground || !one.background),
      ),
      pageInfo: { nextCursor: null },
    }),
  };

  const call = async (method: string, args: readonly unknown[]) => {
    state.calls.push(method);
    const said = answers[method]?.(args[0], args[1], args[2], args[3]);
    // the daemon did it, and the link broke before its answer came
    if (state.drop === method) throw new Error("The link is down");
    return said;
  };
  return { folders, spaces, made, state, terminals, call };
}

/** The app's own folder, and the daemons of this server and of one linked server. */
function world() {
  const root = mkdtempSync(tmpdir() + "/login-place-");
  const [home, box] = [daemon("/home/me"), daemon("/home/box")];

  /** One start of the app: what it opens, and its end. */
  const start = async () => {
    const fake = fakeLink([], false, {
      call: (method, args = [], server) => (server ? box : home).call(method, args),
    });
    const scope = await createScope({
      tags: [daemonEnv({ APP_STATE_DIR: root })],
      capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
      presets: [preset(link, async () => fake.link)],
    }).ready;
    const open = await scope.resolve(loginTerminal);
    return {
      open: (server?: string) => open(server, "Check", ["-c", "true"]),
      close: () => scope.close(),
    };
  };
  return { root, home, box, start, file: root + "/login-places.json" };
}

test("each server has one folder and one workspace, also after the app starts again", async () => {
  const { root, home, box, start, file } = world();
  for (let round = 0; round < 3; round++) {
    const app = await start();
    // both servers at once, and two checks at once on each
    await Promise.all([app.open(), app.open("box"), app.open(), app.open("box")]);
    await app.open("box");
    await app.close();
  }

  for (const one of [home, box]) {
    expect(one.folders.size).toBe(1);
    expect(one.spaces.size).toBe(1);
    expect(new Set(one.terminals.map(({ dir }) => dir))).toEqual(one.folders);
  }
  expect([home.terminals.length, box.terminals.length]).toEqual([6, 9]);
  expect([...home.folders][0]).toMatch(/^\/home\/me\/\.mission-login-[a-f0-9-]{36}$/);
  expect([...box.folders][0]?.slice(9)).not.toBe([...home.folders][0]?.slice(8));
  expect(statSync(file).mode & 0o777).toBe(0o600);
  rmSync(root, { recursive: true });
});

test("a folder or a workspace that Mission did not make is never used", async () => {
  const { root, box, start, file } = world();
  const old = "/home/box/.mission-login-0f0e0d0c-0000-4000-8000-000000000001";
  const theirs = {
    id: "theirs",
    workspaceDirectory: old,
    title: "Account sign-in",
    background: true,
  };
  box.folders.add(old);
  box.spaces.set("theirs", theirs);

  // the name Mission would take is there already: it is not Mission's, and stays so at the next try
  const named = vi.spyOn(crypto, "randomUUID");
  named.mockReturnValueOnce("0f0e0d0c-0000-4000-8000-000000000001");
  const app = await start();
  await expect(app.open("box")).rejects.toThrow("Directory already exists");
  expect(box.terminals).toEqual([]);
  expect(readFileSync(file, "utf8")).not.toContain("0f0e0d0c");
  named.mockRestore();

  await app.open("box");
  expect(box.terminals).toHaveLength(1);
  expect(box.terminals[0]?.dir).not.toBe(old);
  expect(box.terminals[0]?.space).not.toBe("theirs");
  await app.close();

  // a person's own workspace in Mission's folder is not Mission's either
  const mine = box.terminals[0]!;
  box.spaces.delete(mine.space);
  box.spaces.set("person", {
    ...theirs,
    id: "person",
    workspaceDirectory: mine.dir,
    title: "Mine",
  });
  const again = await start();
  await again.open("box");
  expect(box.terminals[1]?.dir).toBe(mine.dir);
  expect(["person", "theirs"]).not.toContain(box.terminals[1]?.space);
  await again.close();

  // nothing was taken away
  expect(box.folders).toContain(old);
  expect(box.spaces.get("theirs")).toEqual(theirs);
  expect(new Set(box.state.calls)).toEqual(
    new Set(["createProjectDirectory", "createWorkspace", "createTerminal", "fetchWorkspaces"]),
  );
  rmSync(root, { recursive: true });
});

test("a place that a person took away is made again, once", async () => {
  const { root, box, start } = world();
  const app = await start();
  await app.open("box");

  // the workspace was archived while the app runs, then again while it is off
  const [dir] = [...box.folders];
  box.spaces.clear();
  await Promise.all([app.open("box"), app.open("box")]);
  expect([box.folders.size, box.spaces.size]).toEqual([1, 1]);
  await app.close();

  box.spaces.clear();
  const next = await start();
  await next.open("box");
  expect([box.folders.size, box.spaces.size]).toEqual([1, 1]);
  await next.close();

  // the folder too: it comes back under its own name
  box.spaces.clear();
  box.folders.clear();
  const last = await start();
  await last.open("box");
  await last.close();
  expect([...box.folders]).toEqual([dir]);
  expect(box.spaces.size).toBe(1);
  rmSync(root, { recursive: true });
});

test("a server that refuses, or a link that breaks, leaves no second place", async () => {
  const { root, box, start, file } = world();
  for (const drop of ["createProjectDirectory", "createWorkspace", "createTerminal"]) {
    const app = await start();
    box.state.drop = drop;
    await expect(app.open("box")).rejects.toThrow("The link is down");

    box.state.drop = "";
    await app.open("box");
    await app.close();
  }

  const app = await start();
  box.state.refuse = "no pty";
  for (let tries = 0; tries < 3; tries++) await expect(app.open("box")).rejects.toThrow("no pty");
  box.state.refuse = "";
  expect([box.folders.size, box.spaces.size]).toEqual([1, 1]);
  await app.close();

  // Paseo stopped while it made the workspace: it does not know, and the workspace is there
  for (const key of box.made.keys()) box.made.set(key, "unknown");
  const next = await start();
  await next.open("box");
  expect([box.folders.size, box.spaces.size]).toEqual([1, 1]);
  await next.close();

  // a file that does not read counts as none
  writeFileSync(file, "{");
  const last = await start();
  await last.open("box");
  expect([box.folders.size, box.spaces.size]).toEqual([2, 2]);
  await last.close();
  rmSync(root, { recursive: true });
});
