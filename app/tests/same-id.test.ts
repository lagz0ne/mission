import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { agents } from "@/paseo/chat";
import { chatBoxes } from "@/paseo/chat-box";
import { chatListed } from "@/paseo/chat-listed";
import type { Agent } from "@/paseo/contract";
import { farDoers, farLeads } from "@/paseo/far";
import { chatOnHost, chatPlaces } from "@/paseo/far-homes";
import { say } from "@/paseo/feed";
import { agentCall, homes } from "@/paseo/homes";
import { drafts } from "@/paseo/outbox";
import { running } from "@/paseo/state";

import { fakeLink, joining } from "./browser/paseo-side";

// Where an agent's id goes (homes) when two servers have an agent of it: far-homes.ts.

const agent = (id: string, status = "idle") => ({
  agent: {
    id,
    title: id,
    status,
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: {},
    pendingPermissions: [],
  },
  project: { projectName: "mission" },
});

const row = (id: string): Agent => ({
  id,
  title: id,
  status: "idle",
  provider: "claude",
  project: "mission",
  workspaceId: "w1",
  cwd: "/repo",
  model: null,
  mode: "plan",
  modes: [],
  thinking: null,
  features: [],
  createdAt: "2026-12-11T10:00:00Z",
  updatedAt: "2026-12-11T12:00:00Z",
  attention: false,
  labels: {},
  asks: [],
  terminal: null,
});

const far = (id: string, server = "srv-a") => ({
  agent: row(id),
  server,
  host: server,
  stale: false,
});

const open = async (listed: object[]) => {
  const calls: string[] = [];
  const fake = fakeLink(JSON.parse(JSON.stringify(listed)), false, {
    call: async (method, _args, server) => void calls.push(`${method} ${server ?? "home"}`),
  });
  const { live, server } = await joining(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [
      paseo({ store: { getItem: () => "[]", setItem: () => undefined }, go: () => undefined }),
    ],
  });
  return { live, server, tell: fake.tell, calls, at: () => ({ ...live.controller(homes).get() }) };
};

test("an id goes to the page on screen, else to this daemon when it has it open, else to its host", async () => {
  const { live, server, at } = await open([agent("both"), agent("old", "closed")]);
  try {
    server.controller(farLeads).set(far("both"));
    server.controller(farLeads).set(far("old"));
    server.controller(farDoers).set(far("away"));
    await expect.poll(at).toEqual({ old: "srv-a", away: "srv-a" });

    // the far one's page shows, over a change of its row, then goes
    const places = live.resolve(chatPlaces);
    const node = Object.create(null);
    const leave = places.of([{ agent: "both", server: "srv-a" }])(node);
    expect(at().both).toBe("srv-a");
    server.controller(farLeads).set({ ...far("both"), stale: true });
    await new Promise((done) => setTimeout(done, 50));
    expect(at().both).toBe("srv-a");
    leave();
    expect(at().both).toBeUndefined();

    // this daemon's one shows: a link pointed at does not move it, nor does the row of the other
    const stay = places.of([{ agent: "old", server: "" }])(node);
    live.run(chatOnHost, { input: { agent: "old", server: "srv-a" } });
    expect(at().old).toBeUndefined();
    server.controller(farLeads).set({ ...far("old"), stale: true });
    await new Promise((done) => setTimeout(done, 50));
    expect(at().old).toBeUndefined();
    stay();
    expect(at().old).toBe("srv-a");
  } finally {
    await live.close();
  }
});

test("a call that names its server goes there, whichever server the id goes to now", async () => {
  const { live, calls } = await open([agent("both")]);
  try {
    live.controller(homes).set({ both: "srv-a" });
    const call = { agent: "both", method: "cancelAgent", args: ["both"] };
    await live.run(agentCall, { input: call });
    await live.run(agentCall, { input: { ...call, server: "" } });
    await live.run(agentCall, { input: { ...call, server: "srv-b" } });

    expect(calls).toEqual(["cancelAgent srv-a", "cancelAgent home", "cancelAgent srv-b"]);
  } finally {
    await live.close();
  }
});

test("a server lists an agent as the tab last heard it: here, or by its live rows", async () => {
  const { live, server } = await open([agent("here")]);
  try {
    const listed = live.resolve(chatListed);
    await expect.poll(() => listed({ agent: "here", server: "" })).toBe(true);
    expect(listed({ agent: "here", server: "srv-a" })).toBe(false);

    server.controller(farLeads).set(far("away"));
    await expect.poll(() => listed({ agent: "away", server: "srv-a" })).toBe(true);
    expect(listed({ agent: "away", server: "srv-b" })).toBe(false);
    expect(listed({ agent: "away", server: "" })).toBe(false);
  } finally {
    await live.close();
  }
});

test("a plugin's command in a linked host's chat goes to its agent, not to the plugin for the agent here", async () => {
  const { live, calls } = await open([agent("both")]);
  const told: string[] = [];
  try {
    await expect.poll(() => live.controller(agents).get().length).toBe(1);
    live.controller(running).set({
      hello: {
        plugin: "hello",
        installation: JSON.parse("{}"),
        Frame: () => null,
        capabilities: {},
        items: [
          {
            slot: "slash",
            name: "hello",
            description: "hello",
            argumentHint: "",
            context: "agent",
            onSubmit: () => void told.push("hello"),
          },
        ],
      },
    });

    const input = { agent: "both", text: "/hello there" };
    expect(await live.run(say, { input })).toMatchObject({ kind: "command" });
    live.controller(homes).set({ both: "srv-a" });
    expect(await live.run(say, { input })).toEqual({ kind: "sent" });
    expect(told).toEqual(["hello"]);
    expect(calls).toEqual(["sendAgentMessage srv-a"]);
  } finally {
    await live.close();
  }
});

test("words in the box go with an agent that moved, and stay with one that is still on its server", async () => {
  const { live } = await open([agent("stays")]);
  try {
    await expect.poll(() => live.controller(agents).get().length).toBe(1);
    live.resolve(chatBoxes);
    const boxes = live.controller(drafts);
    const words = () => ["moves", "stays"].map((id) => boxes.get().get(id)?.().text);
    boxes.set(
      new Map([
        ["moves", () => ({ text: "to one that moves" })],
        ["stays", () => ({ text: "to the one here" })],
      ]),
    );

    live.controller(homes).set({ moves: "srv-a", stays: "srv-a" });
    expect(words()).toEqual(["to one that moves", undefined]);

    live.controller(homes).set({ moves: "srv-a" });
    expect(words()).toEqual(["to one that moves", "to the one here"]);
  } finally {
    await live.close();
  }
});
