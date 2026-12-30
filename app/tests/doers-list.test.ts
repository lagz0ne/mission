import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { type ChatDoer, doerFormat, mixChats } from "@/chats/doers";
import { chatsView } from "@/chats/threads";
import type { Mission } from "@/board/contract";
import type { Agent } from "@/paseo/contract";

const agent = (
  id: string,
  project: string,
  at: string,
  labels: Record<string, string> = {},
  updatedAt = at,
): Agent => ({
  id,
  title: id,
  status: "idle",
  provider: "claude",
  project,
  workspaceId: "",
  cwd: "",
  model: null,
  createdAt: at,
  updatedAt,
  attention: false,
  labels,
  asks: [],
});

type DoerOptions = {
  updatedAt?: string;
  slot?: number;
  title?: string;
  missionTitle?: string;
  labels?: Record<string, string>;
};

const stateLabels = {
  "waiting-lead": "Waiting for the lead",
  "waiting-you": "Waiting for you",
  working: "Working",
  error: "Error",
  other: "Other",
} as const;

const doer = (
  id: string,
  key: string,
  at: string,
  state: ChatDoer["state"],
  server = "",
  host = "",
  options: DoerOptions = {},
): ChatDoer => {
  const parts = key.split("/");
  const project = String(parts[0]);
  const mission = String(parts[1]);
  const created = at;
  const updated = options.updatedAt ?? at;
  const title = options.title ?? "Short work title";

  return {
    agent: {
      ...agent(id, "mission", created, {
        role: "doer",
        project,
        mission,
        ...options.labels,
      }, updated),
      title: `doer: ${key}`,
    },
    server,
    host,
    key,
    project,
    title,
    missionTitle: options.missionTitle ?? title,
    slot: options.slot ?? 1,
    state,
    label: stateLabels[state],
    at: updated,
  };
};

const mission = (
  legs: Mission["legs"],
  more: Partial<Mission> = {},
): Mission => ({
  project: "mission",
  slug: "app",
  legs,
  state: "now",
  last: "2026-12-29T20:00:00Z",
  focus: { leg: "", text: "", more: 0 },
  ...more,
});

const leg = (
  name: string,
  state: Mission["legs"][number]["state"],
  text: string,
): Mission["legs"][number] => ({ leg: name, state, text, since: "2026-12-29T10:00:00Z" });

test("a parentless local doer is not an ordinary chat or scratch; ordinary chats stay and children remain folded", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const view = scope.resolve(chatsView);
  const localDoer = agent(
    "doer-local",
    "mission",
    "2026-12-29T20:00:00Z",
    { role: "doer", project: "mission", mission: "app" },
  );
  const plain = agent("plain", "mission", "2026-12-29T19:00:00Z");
  const scratch = agent("scratch", "mission", "2026-12-29T21:00:00Z", {
    purpose: "scratch",
  });
  const child = agent("child", "mission", "2026-12-29T22:00:00Z", {
    role: "writer",
    "paseo.parent-agent-id": "plain",
  });

  expect(view.isChat(localDoer)).toBe(false);
  expect(view.scratch([localDoer, scratch]).map((one) => one.id)).toEqual(["scratch"]);
  expect(view.groups([localDoer, plain, child, scratch]).map((one) => [
    one.project,
    one.chats.map((chat) => chat.id),
  ])).toEqual([["mission", ["plain"]]]);
  await scope.close();
});

test("mixChats groups by project, mixes newest-created first, folds by newest member creation, and keeps activity age", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const mix = scope.resolve(mixChats);
  const groups = [
    { project: "create", chats: [agent("c1", "create", "2026-12-29T20:00:00Z")] },
    {
      project: "mission",
      chats: [
        agent("chat-new", "mission", "2026-12-29T21:00:00Z", {}, "2026-12-29T21:05:00Z"),
        agent("chat-old", "mission", "2026-12-29T18:00:00Z", {}, "2026-12-29T23:30:00Z"),
      ],
    },
  ];
  const doers: ChatDoer[] = [
    // Created newest among the doers, but its activity is older than chat-old's.
    doer("run", "mission/app", "2026-12-29T20:00:00Z", "working", "", "", {
      updatedAt: "2026-12-29T20:30:00Z",
    }),
    // Fold at newest member creation (idle-b 20:45), not newest activity (idle-a 23:00).
    doer("idle-a", "mission/idle", "2026-12-29T20:30:00Z", "waiting-lead", "srv-a", "far", {
      updatedAt: "2026-12-29T23:00:00Z",
      slot: 1,
    }),
    doer("idle-b", "mission/idle", "2026-12-29T20:45:00Z", "waiting-lead", "srv-a", "far", {
      updatedAt: "2026-12-29T20:45:00Z",
      slot: 2,
    }),
    doer("solo", "mission/other", "2026-12-29T19:00:00Z", "waiting-you", "srv-a", "far", {
      updatedAt: "2026-12-29T23:40:00Z",
    }),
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
    "chat:chat-new",
    "idle:idle-b,idle-a",
    "doer:run",
    "doer:solo",
    "chat:chat-old",
  ]);

  const folded = mixed[1]?.entries[1];
  expect(folded?.kind).toBe("idle");
  if (folded?.kind !== "idle") throw new Error("missing folded idle group");
  expect(folded.key).toBe("mission/idle");
  expect(folded.doers.map((one) => one.agent.id)).toEqual(["idle-b", "idle-a"]);
  expect(folded.doers.map((one) => one.slot)).toEqual([2, 1]);
  expect(folded.at).toBe("2026-12-29T23:00:00Z");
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

test("a doer's title prefers its own held or labelled work and never takes another doer's current work", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const format = scope.resolve(doerFormat);
  const road = mission(
    [
      leg("active", "now", "Active current work"),
      leg("own", "done", "Own older task"),
    ],
    {
      focus: { leg: "active", text: "", more: 0 },
      open: [
        {
          stream: "active.1",
          leg: "active",
          by: "paseo-holder-",
          at: "2026-12-29T20:00:00Z",
        },
      ],
    },
  );
  const holder: Agent = {
    ...agent("holder-0001", "mission", "2026-12-29T19:00:00Z", {
      role: "doer",
      project: "mission",
      mission: "app",
    }),
    title: "doer: mission/app",
  };
  const ownLabelled: Agent = {
    ...agent("idle-own-01", "mission", "2026-12-29T20:00:00Z", {
      role: "doer",
      project: "mission",
      mission: "app",
      leg: "own",
    }),
    title: "doer: mission/app",
  };
  const noOwn: Agent = {
    ...agent("idle-none-1", "mission", "2026-12-29T21:00:00Z", {
      role: "doer",
      project: "mission",
      mission: "app",
    }),
    title: "doer: mission/app",
  };

  expect(format.titleOf(road, holder)).toBe("Active current work");
  expect(format.titleOf(road, ownLabelled)).toBe("Own older task");
  expect(format.titleOf(road, noOwn)).not.toContain("Active current work");
  await scope.close();
});

test("a folded idle group uses the mission work title, not one child's own task", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const mix = scope.resolve(mixChats);

  const mixed = mix([{ project: "mission", chats: [] }], [
    doer("a", "mission/gamma", "2026-12-29T20:00:00Z", "waiting-lead", "", "", {
      title: "Child task A",
      missionTitle: "Shared mission work",
      slot: 1,
    }),
    doer("b", "mission/gamma", "2026-12-29T20:01:00Z", "waiting-lead", "", "", {
      title: "Child task B",
      missionTitle: "Shared mission work",
      slot: 2,
    }),
  ]);
  const folded = mixed[0]?.entries[0];
  if (folded?.kind !== "idle") throw new Error("missing folded idle group");
  expect(folded.title).toBe("Shared mission work");
  expect(folded.title).not.toBe("Child task A");
  expect(folded.title).not.toBe("Child task B");
  expect(folded.doers.map((one) => one.title)).toEqual(["Child task B", "Child task A"]);
  await scope.close();
});
