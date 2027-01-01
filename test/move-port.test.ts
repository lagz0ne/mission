// What a move reads of Paseo (server/daemon-port.ts): whether its message came, what stands in the timeline after the switch, and the models of
// a profile. "Not there" is a proof here, so a read that is not whole must never say it.
import { expect, test } from "bun:test";
import { portOn } from "../server/daemon-port.ts";
import { startGate } from "../shared/start-gate.ts";

const now = Date.UTC(2026, 2, 1, 12), t = (min: number) => new Date(now + min * 60_000).toISOString(), row = (min: number, item: object) => ({ timestamp: t(min), item });
const user = (id: string) => ({ type: "user_message", messageId: id }), page = (entries: object[], more: object = {}) => ({ epoch: "e", gap: false, reset: false, staleCursor: false, hasNewer: false, entries, hasOlder: false, startCursor: null, ...more });

test("a message is seen in the queue or the timeline; it is not there only when both were read to the end", async () => {
  let queue: any = { held: false, items: [] }, pages: any[] = [page([row(0, user("m1"))])];
  const read = (v: any) => { if (v instanceof Error) throw v; return v; };
  const p = portOn({ listAgentQueue: async () => read(queue), fetchAgentTimeline: async (_: string, o: any) => read(pages[o.direction === "tail" ? 0 : pages.findIndex((x) => x.startCursor?.seq === o.cursor.seq) + 1]) });
  const stands = (id: string, since?: string) => p.messageStands!("a", id, since);
  expect([await stands("m1"), await stands("m2")]).toEqual(["seen", "none"]);
  // one of the two did not read: what the other shows counts, what it does not show proves nothing
  for (const bad of [new Error("queue down"), {}, { items: null }]) { queue = bad; expect([await stands("m1"), await stands("m2")]).toEqual(["seen", "unread"]); }
  queue = { held: true, items: [{ id: "m2" }] }; pages = [new Error("timeline down")];
  expect([await stands("m2"), await stands("m1")]).toEqual(["seen", "unread"]);
  queue = new Error("queue down");
  expect(await stands("m1")).toBe("unread");
  // a page that is not whole proves nothing, on either side of what it does show
  queue = { held: false, items: [] };
  for (const bad of [page([], { reset: true }), page([], { staleCursor: true }), page([], { hasNewer: true }), {}, { entries: null, hasOlder: false }, { epoch: "e", entries: [] }]) { pages = [bad]; expect(await stands("m1")).toBe("unread"); }
  pages = [{ epoch: "e", entries: [row(0, user("m1"))] }]; expect(await stands("m1")).toBe("seen");
  // over pages, to the start or to before the move was asked for
  queue = { held: false, items: [] }; pages = [page([row(-1, user("x"))], { hasOlder: true, startCursor: { epoch: "e", seq: 9 } }), page([row(-2, user("m1"))])];
  expect([await stands("m1"), await stands("m2")]).toEqual(["seen", "none"]);
  pages = [page([row(-90, user("x"))], { hasOlder: true, startCursor: { epoch: "e", seq: 9 } }), new Error("not asked for")];
  expect([await stands("m2", t(0)), await stands("m2", t(-60))]).toEqual(["unread", "unread"]);
  // a history that was reset meanwhile, or a cursor that does not go back
  for (const next of [{ epoch: "f" }, { staleCursor: true }, { reset: true }, { hasOlder: true, startCursor: { epoch: "e", seq: 9 } }]) {
    pages = [page([row(-1, user("x"))], { hasOlder: true, startCursor: { epoch: "e", seq: 9 } }), page([row(-2, user("y"))], next)];
    expect([next, await stands("m2")]).toEqual([next, "unread"]);
  }
  // more is said to be there and no way to it
  pages = [page([row(-1, user("x"))], { hasOlder: true })];
  expect(await stands("m2")).toBe("unread");
});

test("the timeline names a switch by the account it went to, and a call of an MCP tool with how it ended", async () => {
  const call = (name: string, status: string, more: object = {}) => ({ type: "tool_call", callId: name, name, status, error: null, detail: { type: "unknown", input: "PRIVATE", output: "PRIVATE" }, ...more });
  const entries = [row(0, user("m")), row(1, { type: "provider_switch", fromProvider: "ink", toProvider: "sky", context: {} }), row(2, call("mcp__mission__road", "completed", { mcp: { server: "mission", tool: "road" } })),
    row(3, call("mcp__mission__note", "failed", { mcp: { server: "mission", tool: "note" } })), row(4, call("Bash", "running")), row(5, { type: "assistant_message", text: "[System Error] no login" }), row(6, { type: "assistant_message", text: "I go on" })];
  const got = await portOn({ fetchAgentTimeline: async () => page(entries) }).timeline!("a", 50);
  expect(got.whole).toBe(true);
  expect(got.entries).toEqual([{ type: "user_message", at: t(0), messageId: "m" }, { type: "provider_switch", at: t(1), to: "sky" }, { type: "tool_call", at: t(2), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "completed" } },
    { type: "tool_call", at: t(3), tool: { name: "mcp__mission__note", server: "mission", tool: "note", status: "failed" } }, { type: "tool_call", at: t(4), tool: { name: "Bash", server: "", tool: "", status: "running" } },
    { type: "assistant_message", at: t(5), error: true, said: "no login" }, { type: "assistant_message", at: t(6), proof: "reply" }]);
  expect(JSON.stringify(got)).not.toContain("PRIVATE");
});

test("the models of a profile come with their efforts and other names; one that cannot be asked fails", async () => {
  let r: any = { models: [{ id: "opus", label: "Opus", aliases: ["claude-opus-5-6"], thinkingOptions: [{ id: "low" }, { id: "high" }] }, { id: "old", label: "Old", isSelectable: false }] };
  const p = portOn({ listProviderModels: async (id: string, o: any) => { expect([id, o]).toEqual(["sky", { cwd: "/w" }]); return r; } });
  expect(await p.moveModels!("sky", "/w")).toEqual([{ id: "opus", names: ["claude-opus-5-6"], efforts: ["low", "high"] }]);
  for (const bad of [{ models: [], error: "no login" }, {}, { models: null }]) { r = bad; await expect(p.moveModels!("sky", "/w")).rejects.toThrow("Failed to list provider models"); }
});

test("probe, a model that may not be picked is in neither list, by no name, and no start takes it", async () => {
  const p = portOn({ listProviderModels: async () => ({ models: [{ id: "opus" }, { id: "old", aliases: ["latest"], isSelectable: false }] }) });
  expect(await p.providerModels!("sky", "/w")).toEqual([{ id: "opus", label: "" }]);
  expect(await p.moveModels!("sky", "/w")).toEqual([{ id: "opus", names: [], efforts: [] }]);
  // the plugin and its socket read by providerModels only
  expect(await startGate({ role: "lead", wanted: { provider: "sky/latest" }, run: { provider: "sky/latest" }, on: { providerModels: p.providerModels }, workspace: "w", dir: "/w" })).toContain("sky does not list the model latest");
});

test("a partial page can show our message, never absence or a last switch", async () => {
  const entries = [row(0, user("m"))];
  for (const more of [{ gap: true }, { reset: true }, { staleCursor: true }, { hasNewer: true }, { error: "cut" },
    ...["gap", "reset", "staleCursor", "hasNewer", "hasOlder", "epoch"].map(key => ({ [key]: undefined }))]) {
    const p = portOn({ listAgentQueue: async () => ({ items: [] }), fetchAgentTimeline: async () => page(entries, more) });
    expect([more, await p.messageStands!("a", "m"), await p.messageStands!("a", "x")]).toEqual([more, "seen", "unread"]);
    expect(await p.timeline!("a", 200)).toEqual({ whole: false, entries: [{ type: "user_message", at: t(0), messageId: "m" }] });
  }
});
