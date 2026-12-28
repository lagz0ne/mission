// mission doer answer over the daemon (roles-build.4b): the doer's open prompts come from Paseo's pendingPermissions (with
// the files each names), and an answer goes to respondToPermissionAndWait: allow, or deny with the why as its message.
// A prompt the daemon resolved another way (the human answered first) is no answer of the lead's: it fails.
import { expect, test } from "bun:test";

import { manyPort } from "../server/many-port.ts";
import { leadReviewsTool } from "../shared/provider-mode.ts";
import { diffFiles, portOn } from "../server/daemon-port.ts";

test("the port reads a doer's open prompts and answers one, and fails when the daemon resolved it another way", async () => {
  const sent: unknown[] = [];
  const perm = { id: "perm-1", provider: "claude", name: "Bash", kind: "tool", title: "bun test", input: { command: "bun test" } };
  const edit = { id: "perm-3", name: "Edit", kind: "tool", detail: { type: "edit", filePath: "/p/a.ts" }, input: { file_path: "/p/a.ts" } };
  // Codex: a patch names its first file only; its diff names them all; a shell names its folder in input.cwd
  const patch = { id: "perm-4", name: "CodexFileChange", kind: "tool", detail: { type: "edit", filePath: "x.ts", unifiedDiff: "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n--- /other/y.ts\n+++ /other/y.ts\n--- /dev/null\n+++ b/new.ts\nrename from old.ts\nrename to moved.ts" } };
  const shell = { id: "perm-5", name: "Bash", kind: "tool", input: { command: "bun test", cwd: "/other" }, detail: { type: "shell", command: "bun test", cwd: "/other" } };
  const agent = (id: string, pending: unknown[]) => ({ id, title: null, status: "idle", labels: {}, cwd: "/p", createdAt: "2026-12-22T00:00:00Z", pendingPermissions: pending });
  let human = "";
  const c = {
    fetchAgents: async () => ({ entries: [{ agent: agent("d1", [perm, { id: "perm-2", name: "ExitPlanMode", kind: "plan" }, edit, patch, shell]) }, { agent: agent("d2", []) }] }),
    respondToPermissionAndWait: async (id: string, rid: string, r: { behavior: string }) => { sent.push([id, rid, r]); return { agentId: id, requestId: rid, resolution: human !== "" ? { behavior: human } : r }; },
  };
  const p = portOn(c);
  const [one, two] = await p.agents("all");
  expect(one?.asks).toEqual([{ id: "perm-1", provider: "claude", name: "Bash", kind: "tool", title: "bun test" }, { id: "perm-2", name: "ExitPlanMode", kind: "plan" }, { id: "perm-3", name: "Edit", kind: "tool", paths: ["/p/a.ts"] },
    { id: "perm-4", name: "CodexFileChange", kind: "tool", paths: ["x.ts", "/other/y.ts", "new.ts", "old.ts", "moved.ts"] }, { id: "perm-5", name: "Bash", kind: "tool", paths: ["/other"] }]);
  expect(one?.busy).toBe(true);
  expect(two?.asks).toBeUndefined();
  await p.answerAgent?.("d1", "perm-1", { allow: true, why: "a test run" });
  await p.answerAgent?.("d1", "perm-2", { allow: false, why: "stay in plan mode" });
  expect(sent).toEqual([["d1", "perm-1", { behavior: "allow" }], ["d1", "perm-2", { behavior: "deny", message: "stay in plan mode" }]]);
  human = "deny";
  await expect(p.answerAgent?.("d1", "perm-3", { allow: true, why: "x" })).rejects.toThrow("Failed to answer agent: prompt perm-3 was resolved as deny, not by this answer");
  // a deny whose message is not this why, or that has none: another answer won
  human = "";
  const bare = portOn({ ...c, respondToPermissionAndWait: async (id: string, rid: string) => ({ agentId: id, requestId: rid, resolution: { behavior: "deny" } }) });
  await expect(bare.answerAgent?.("d1", "perm-3", { allow: false, why: "a why" })).rejects.toThrow("prompt perm-3 was resolved as deny, not by this answer");
  const other = portOn({ ...c, respondToPermissionAndWait: async (id: string, rid: string) => ({ agentId: id, requestId: rid, resolution: { behavior: "deny", message: "the first why" } }) });
  await expect(other.answerAgent?.("d1", "perm-3", { allow: false, why: "a second why" })).rejects.toThrow("prompt perm-3 was resolved as deny, not by this answer");
  // two answers to one prompt at once on one client: the second is refused before it is sent
  let let1 = (): void => {};
  const slow = portOn({ ...c, respondToPermissionAndWait: (id: string, rid: string, r: { behavior: string }) => new Promise((ok) => { let1 = () => ok({ agentId: id, requestId: rid, resolution: r }); }) });
  const first = slow.answerAgent?.("d1", "perm-1", { allow: true, why: "one" });
  await expect(slow.answerAgent?.("d1", "perm-1", { allow: false, why: "two" })).rejects.toThrow("Failed to answer agent: an answer to prompt perm-1 runs already");
  let1();
  await first;
  const gone = portOn({ ...c, respondToPermissionAndWait: async () => { throw new Error("Timeout waiting for message"); } });
  await expect(gone.answerAgent?.("d1", "perm-9", { allow: true, why: "x" })).rejects.toThrow("Failed to answer agent: Timeout waiting for message");
});

test("a yes/no question has its options, and an allow names the one it takes; the models of a provider in a folder, or why it cannot say", async () => {
  const ask = (questions: unknown) => ({ id: "q", provider: "pi", name: "confirm", kind: "question", title: "Run this outside the box?", input: { questions } }), sent: unknown[] = [];
  const agent = (id: string, pending: unknown) => ({ agent: { id, status: "running", labels: {}, cwd: "/p", createdAt: "", pendingPermissions: [pending] } });
  const c = {
    fetchAgents: async () => ({ entries: [agent("d1", ask([{ options: [{ label: "Yes" }, { label: "No" }] }])), agent("d2", ask([{}, {}])), agent("d3", { ...ask(undefined), kind: "tool" })] }),
    respondToPermissionAndWait: async (_: string, __: string, r: unknown) => { sent.push(r); return { resolution: r }; },
    listProviderModels: async (provider: string, o: { cwd: string }) => (provider === "pi" ? { models: [{ id: "a/b", label: "one in " + o.cwd }, {}] } : { error: "no such provider" }),
  }, p = portOn(c);
  // two questions in one prompt are no yes or no
  expect((await p.agents("all")).map((a) => a.asks?.[0]?.options)).toEqual([["Yes", "No"], undefined, undefined]);
  await p.answerAgent?.("d1", "q", { allow: true, why: "x", option: "Yes" });
  expect(sent).toEqual([{ behavior: "allow", selectedActionId: "Yes" }]);
  expect(await p.providerModels?.("pi", "/p")).toEqual([{ id: "a/b", label: "one in /p" }, { id: "", label: "" }]);
  await expect(p.providerModels?.("ink", "/p")).rejects.toThrow("Failed to list provider models: no such provider");
});

test("the files of a diff: its headers only, never a hunk's lines; a quoted name is unsure; a Codex move names where it goes", async () => {
  // a removed line "-- /other/example" is "--- /other/example" in the hunk: no file
  const one = "diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n@@ -1,3 +1,3 @@\n a\n--- /other/example\n++++ /other/added\n\\ No newline at end of file\n";
  expect(diffFiles(one)).toEqual({ files: ["file.ts", "file.ts", "file.ts", "file.ts"], unsure: false });
  // a hunk with no counts is one line; the next header is read
  expect(diffFiles("--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n--- /other/y.ts\n+++ /other/y.ts\n").files).toEqual(["x.ts", "x.ts", "/other/y.ts", "/other/y.ts"]);
  // Git quotes a name with an escape or a space: not read, so unsure
  expect(diffFiles('diff --git "a/\\303\\251.ts" "b/\\303\\251.ts"\n--- "a/\\303\\251.ts"\n+++ "b//other/\\303\\251.ts"\n')).toEqual({ files: [], unsure: true });
  expect(diffFiles("rename from old.ts\nrename to /other/new.ts\ncopy from a.ts\ncopy to b.ts\n--- /dev/null\n+++ b/n.ts\n").files).toEqual(["old.ts", "/other/new.ts", "a.ts", "b.ts", "n.ts"]);
  const move = { id: "m1", name: "CodexFileChange", kind: "tool", detail: { type: "edit", filePath: "file.ts", newString: "\n\nMoved to: /other/dest.ts" } };
  const quoted = { id: "m2", name: "CodexFileChange", kind: "tool", detail: { type: "edit", filePath: "a.ts", unifiedDiff: '--- "a/a b.ts"\n+++ "b/a b.ts"\n' } };
  const c = { fetchAgents: async () => ({ entries: [{ agent: { id: "d1", status: "idle", labels: {}, cwd: "/p", createdAt: "", pendingPermissions: [move, quoted] } }] }) };
  const [a] = await portOn(c).agents("all");
  expect(a?.asks).toEqual([{ id: "m1", name: "CodexFileChange", kind: "tool", paths: ["file.ts", "/other/dest.ts"] }, { id: "m2", name: "CodexFileChange", kind: "tool", paths: ["a.ts"], unsure: true }]);
});

test("a diff with CRLF lines is read the same; the words Moved to: in an edit are no move", async () => {
  expect(diffFiles("--- a/file.ts\r\n+++ b/file.ts\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n--- /other/y.ts\r\n+++ /other/y.ts\r\n")).toEqual({ files: ["file.ts", "file.ts", "/other/y.ts", "/other/y.ts"], unsure: false });
  expect(diffFiles('--- a/f.ts\r\n+++ "b/x y.ts"\r\n').unsure).toBe(true);
  const edit = { id: "e1", name: "CodexFileChange", kind: "tool", detail: { type: "edit", filePath: "file.ts", newString: "Moved to: /other/archive\nmore text", unifiedDiff: "--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-a\n+Moved to: /other/archive\n" } };
  const c = { fetchAgents: async () => ({ entries: [{ agent: { id: "d1", status: "idle", labels: {}, cwd: "/p", createdAt: "", pendingPermissions: [edit] } }] }) };
  const [a] = await portOn(c).agents("all");
  expect(a?.asks?.[0]?.paths).toEqual(["file.ts"]);
});

test("Paseo reports the active approval mode independently of the provider name", async () => {
  const agents = [
    { id: "a", provider: "claude", currentModeId: "auto" },
    { id: "b", provider: "codex", currentModeId: "auto-review" },
    { id: "c", currentModeId: "auto" },
  ];
  const port = portOn({ fetchAgents: async () => ({ entries: agents.map(agent => ({ agent })) }) });
  expect((await port.agents("all")).map(agent => agent.mode)).toEqual(["auto", "auto-review", "auto"]);
});

test("review mode uses the exact owner, including nested aliases and identical workspace IDs", async () => {
  const daemon = (base: string, ids: string[]) => portOn({
    getDaemonConfig: async () => ({ config: { providers: { account: { extends: "team" }, team: { extends: base } } } }),
    fetchAgents: async () => ({ entries: ids.map(id => ({ agent: { id, workspaceId: "shared", provider: "account", currentModeId: "auto" } })) }),
  });
  const home = daemon("claude", ["home", "duplicate"]);
  const beside = daemon("codex", ["beside", "duplicate"]);
  const inner = manyPort(home, [{ name: "beside", port: beside, strict: true }]).port;
  const port = manyPort(inner, []).port;
  const rows = await port.agents("all");
  const tool = { kind: "tool" };
  const can = (id: string) => leadReviewsTool(port, rows.find(a => a.id === id)!, tool);
  expect(await can("home")).toBe(true);
  expect(await can("beside")).toBe(false);
  expect(await can("duplicate")).toBe(false);
  expect(await leadReviewsTool(port, rows[0]!, { ...tool, provider: "codex" })).toBe(false);
  expect(await leadReviewsTool(port, { ...rows[0]!, mode: "auto-review" }, { kind: "plan" })).toBe(false);
  expect(await leadReviewsTool({ providerBases: home.providerBases, workspacePort: async () => { throw Error("unavailable"); } }, rows[0]!, tool)).toBe(false);
});
