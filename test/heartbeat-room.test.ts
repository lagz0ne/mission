// The heartbeat's workspace (server/daemon-port.ts heartbeat) on a made-up Paseo: its key gives back a workspace that is gone.
import { expect, test } from "bun:test";
import { portOn } from "../server/daemon-port.ts";

const DIR = "/made/up", BEAT = { account: "claude-b", dir: DIR, model: "small", thinking: "", prompt: "hi", owner: "me" };
type Room = { id: string; name: string; background: boolean; workspaceDirectory: string };
/** Paseo keeps each key's first answer, also when its workspace is gone; the list has only those that are there */
function daemon(o: { refuse?: (id: string) => string; lists?: () => boolean } = {}) {
  const keys = new Map<string, Room>(), gone = new Set<string>(), made: string[] = [], starts: string[] = [];
  const port = portOn({
    createWorkspace: async (q: any) => {
      let w = keys.get(q.idempotencyKey);
      if (!w) { w = { id: "wks_" + (keys.size + 1), name: q.title, background: q.background, workspaceDirectory: q.source.path }; keys.set(q.idempotencyKey, w); made.push(w.id); }
      return { workspace: w };
    },
    fetchWorkspaces: async () => { if (o.lists?.() === false) throw new Error("no list"); return { entries: [...keys.values()].filter((w) => !gone.has(w.id)) }; },
    createAgent: async (q: any) => {
      starts.push(q.workspaceId);
      const no = o.refuse?.(q.workspaceId) ?? (gone.has(q.workspaceId) ? "Workspace " + q.workspaceId + " not found" : "");
      if (no) throw new Error(no);
      return { id: "in-" + q.workspaceId };
    },
  });
  return { gone, made, starts, beat: () => port.heartbeat!(BEAT as any).catch((e: Error) => e.message) };
}

test("a workspace that was deleted: a fresh one, once, and the next beats find it", async () => {
  const d = daemon();
  expect(await d.beat()).toBe("in-wks_1");
  d.gone.add("wks_1");
  for (let i = 0; i < 3; i++) expect(await d.beat()).toBe("in-wks_2");
  expect([d.made, d.starts]).toEqual([["wks_1", "wks_2"], ["wks_1", "wks_1", "wks_2", "wks_2", "wks_2"]]);
});

test("Paseo's other words for it, and one more try at most", async () => {
  const d = daemon({ refuse: (id) => "Workspace not found: " + id });
  expect(await d.beat()).toBe("Failed to create agent: Workspace not found: wks_2");
  expect([d.made, d.starts]).toEqual([["wks_1", "wks_2"], ["wks_1", "wks_2"]]);
});

test("another thing that is not found makes no workspace", async () => {
  for (const why of ["Model small not found", "Agent in workspace wks_1: provider not found", "folder of the workspace wks_1 was not found"]) {
    const d = daemon({ refuse: () => why });
    for (let i = 0; i < 2; i++) expect(await d.beat()).toBe("Failed to create agent: " + why);
    expect(d.made).toEqual(["wks_1"]);
  }
});

test("with no list a fresh one would not be found again: none is made until the list is there", async () => {
  let lists = false;
  const d = daemon({ lists: () => lists });
  await d.beat(); d.gone.add("wks_1");
  for (let i = 0; i < 3; i++) expect(await d.beat()).toBe("Failed to create agent: Workspace wks_1 not found");
  expect(d.made).toEqual(["wks_1"]);
  lists = true;
  expect([await d.beat(), await d.beat(), d.made]).toEqual(["in-wks_2", "in-wks_2", ["wks_1", "wks_2"]]);
});
