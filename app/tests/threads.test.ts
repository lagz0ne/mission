import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { chatGroups, chatsView, scratchChats } from "@/chats/threads";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";

const agent = (
  id: string,
  labels: Record<string, string>,
  project = "mission",
  createdAt = "2026-12-15T01:00:00Z",
): Agent => ({
  id,
  title: id,
  status: "idle",
  provider: "claude",
  project,
  workspaceId: "",
  cwd: "",
  model: null,
  createdAt,
  updatedAt: createdAt,
  attention: false,
  labels,
  asks: [],
});

const lead = agent("lead", { role: "lead", project: "mission", mission: "app" });
const sub = agent("sub", { role: "writer", "paseo.parent-agent-id": "lead" });
const plain = agent("plain", {}, "mission", "2026-12-15T02:00:00Z");
const research = agent("research", { purpose: " research " }, "mission", "2026-12-15T03:00:00Z");
const other = agent("other", {}, "create");
const loose = agent("loose", {}, "");

async function tab() {
  return createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
}

test("a chat is no lead and no sub-agent; its purpose is its label, trimmed", async () => {
  const scope = await tab();
  const view = scope.resolve(chatsView);

  expect([lead, sub, plain, research].map(view.isChat)).toEqual([false, false, true, true]);
  expect([plain, research].map(view.purposeOf)).toEqual(["", "research"]);
  await scope.close();
});

test("the chats by project: by name, no project last, the newest made first in each", async () => {
  const scope = await tab();
  const groups = scope.resolve(chatGroups({}));
  const stop = groups.watch(() => undefined);
  expect(groups.get()).toEqual([]);

  scope.controller(agents).set([loose, plain, lead, other, sub, research]);
  expect(groups.get().map((one) => [one.project, one.chats.map((chat) => chat.id)])).toEqual([
    ["create", ["other"]],
    ["mission", ["research", "plain"]],
    ["", ["loose"]],
  ]);

  scope.controller(agents).set([lead, sub]);
  expect(groups.get()).toEqual([]);
  stop();
  await scope.close();
});

test("a scratch chat (purpose scratch) leaves its project for the scratch list, the newest made first", async () => {
  const scope = await tab();
  const groups = scope.resolve(chatGroups({}));
  const scratch = scope.resolve(scratchChats({}));
  const stops = [groups.watch(() => undefined), scratch.watch(() => undefined)];
  const s1 = agent("s1", { purpose: "scratch" }, "", "2026-12-15T04:00:00Z");
  const s2 = agent("s2", { purpose: " scratch " }, "mission", "2026-12-15T05:00:00Z");

  scope.controller(agents).set([plain, s1, lead, s2]);
  expect(scratch.get().map((chat) => chat.id)).toEqual(["s2", "s1"]);
  expect(groups.get().map((one) => [one.project, one.chats.map((chat) => chat.id)])).toEqual([
    ["mission", ["plain"]],
  ]);

  for (const stop of stops) stop();
  await scope.close();
});
