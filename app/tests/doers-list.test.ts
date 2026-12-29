import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { type ChatDoer, mixChats } from "@/chats/doers";
import type { Agent } from "@/paseo/contract";

const agent = (id: string, project: string, at: string): Agent => ({
  id,
  title: id,
  status: "idle",
  provider: "claude",
  project,
  workspaceId: "",
  cwd: "",
  model: null,
  createdAt: at,
  updatedAt: at,
  attention: false,
  labels: {},
  asks: [],
});

const doer = (
  id: string,
  key: string,
  at: string,
  state: ChatDoer["state"],
  server = "",
  host = "",
): ChatDoer => {
  const [project = "", mission = ""] = key.split("/");
  return {
    agent: {
      ...agent(id, "mission", at),
      labels: { role: "doer", project, mission },
    },
    server,
    host,
    key,
    project,
    title: "Short work title",
    state,
    label:
      state === "waiting-lead"
        ? "Waiting for the lead"
        : state === "waiting-you"
          ? "Waiting for you"
          : state,
    at,
  };
};

test("mixChats groups by project, mixes doers and chats newest first, and folds only several idle doers of one mission", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const mix = scope.resolve(mixChats);
  const groups = [
    { project: "create", chats: [agent("c1", "create", "2026-12-29T20:00:00Z")] },
    {
      project: "mission",
      chats: [
        agent("chat-new", "mission", "2026-12-29T22:00:00Z"),
        agent("chat-old", "mission", "2026-12-29T19:00:00Z"),
      ],
    },
  ];
  const doers: ChatDoer[] = [
    doer("run", "mission/app", "2026-12-29T23:00:00Z", "working"),
    doer("solo", "mission/other", "2026-12-29T21:00:00Z", "waiting-you", "srv-a", "far"),
    doer("idle-a", "mission/idle", "2026-12-29T20:30:00Z", "waiting-lead", "srv-a", "far"),
    doer("idle-b", "mission/idle", "2026-12-29T20:45:00Z", "waiting-lead", "srv-a", "far"),
  ];
  const mixed = mix(groups, doers);

  expect(mixed.map((group) => group.project)).toEqual(["create", "mission"]);
  expect(
    mixed[1]?.entries.map((entry) =>
      entry.kind === "chat"
        ? `chat:${entry.chat.id}`
        : entry.kind === "doer"
          ? `doer:${entry.doer.agent.id}`
          : `idle:${entry.doers.map((one) => one.agent.id).join(",")}`,
    ),
  ).toEqual([
    "doer:run",
    "chat:chat-new",
    "doer:solo",
    "idle:idle-b,idle-a",
    "chat:chat-old",
  ]);

  const folded = mixed[1]?.entries[3];
  expect(folded?.kind).toBe("idle");
  if (folded?.kind !== "idle") throw new Error("missing folded idle group");
  expect(folded.key).toBe("mission/idle");
  expect(folded.title).toBe("Short work title");
  expect(folded.host).toBe("far");
  expect(folded.at).toBe("2026-12-29T20:45:00Z");
  expect(folded.doers.map((one) => one.agent.id)).toEqual(["idle-b", "idle-a"]);
  await scope.close();
});

test("mixChats keeps a single idle doer direct and leaves a mixed-host idle group without one misleading host", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const mix = scope.resolve(mixChats);
  const groups = [{ project: "mission", chats: [] }];

  const mixed = mix(groups, [
    doer("solo", "mission/one", "2026-12-29T20:00:00Z", "waiting-lead"),
    doer("a", "mission/two", "2026-12-29T20:01:00Z", "waiting-lead"),
    doer("b", "mission/two", "2026-12-29T20:02:00Z", "waiting-lead", "srv-a", "far"),
  ]);
  expect(mixed[0]?.entries.map((entry) => entry.kind)).toEqual(["idle", "doer"]);
  const folded = mixed[0]?.entries[0];
  if (folded?.kind !== "idle") throw new Error("missing mixed-host idle group");
  expect(folded.host).toBe("");
  expect(folded.doers.map((one) => one.server)).toEqual(["srv-a", ""]);
  await scope.close();
});
