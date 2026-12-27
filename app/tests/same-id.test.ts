import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { agents } from "@/paseo/chat";
import { chatBoxes } from "@/paseo/chat-box";
import { chatListed } from "@/paseo/chat-listed";
import type { Agent } from "@/paseo/contract";
import { farDoers, farLeads, farReach } from "@/paseo/far";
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

/** An agent of a mission, as its daemon lists it: its role, and when it last changed. */
const ofMission = (
  id: string,
  role: string,
  status = "idle",
  updatedAt = "2026-12-11T12:00:00Z",
) => {
  const one = agent(id, status);
  const labels = { role, project: "mission", mission: id };
  return { ...one, agent: { ...one.agent, updatedAt, labels } };
};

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

/** A linked host "srv-a" with these agents, as its daemon tells them; `beside`: the daemon the server runs beside home. */
type Linked = { entries: object[]; beside?: boolean };

const open = async (listed: object[], linked?: Linked) => {
  const calls: string[] = [];
  const host = { serverId: "srv-a", label: "a", targetDescription: "ssh://a", status: "online" };
  const fake = fakeLink(JSON.parse(JSON.stringify(listed)), false, {
    call: async (method, _args, server) => {
      calls.push(`${method} ${server ?? "home"}`);
      return `of ${server ?? "home"}`;
    },
    hosts: async () => ({
      self: { label: "home" },
      hosts: linked ? [{ ...host, enabled: true }] : [],
    }),
    besideId: () => (linked?.beside ? "srv-a" : undefined),
    watchHost: (_server, listener) => {
      const told = JSON.parse(JSON.stringify(linked?.entries ?? []));
      const first = setTimeout(() => listener({ kind: "all", entries: told }), 0);
      return () => clearTimeout(first);
    },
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

test("a closed agent here is its own, but for one that moved: its row on a host is open, or newer", async () => {
  const ids = ["sleeps", "moved", "both-sleep", "moved-sleeps"];
  const { live, at } = await open(
    ids.map((id) => agent(id, "closed")),
    {
      entries: [
        ofMission("sleeps", "lead", "closed"),
        ofMission("moved", "lead"),
        ofMission("both-sleep", "doer", "closed", "2026-12-11T11:00:00Z"),
        ofMission("moved-sleeps", "doer", "closed", "2026-12-12T12:00:00Z"),
      ],
    },
  );
  try {
    await expect.poll(at).toEqual({ moved: "srv-a", "moved-sleeps": "srv-a" });

    // its page comes and goes: its server stays the same, so nothing it sends or keeps is dropped
    const seen: unknown[] = [];
    const stop = live.controller(homes).watch(() => seen.push(at()));
    const leave = live.resolve(chatPlaces).of([{ agent: "sleeps", server: "" }])(
      Object.create(null),
    );
    leave();
    stop();
    expect(seen).toEqual([]);
  } finally {
    await live.close();
  }
});

test("the daemon beside home, linked as a host too: its agents are the ones here, open or closed", async () => {
  // the host tells of a change before the direct link does: asleep here, awake there, one agent all the same
  const { live, at } = await open([agent("both"), agent("sleeps", "closed")], {
    beside: true,
    entries: [ofMission("both", "lead"), ofMission("away", "lead"), ofMission("sleeps", "doer")],
  });
  try {
    await expect.poll(at).toEqual({ away: "srv-a" });

    // by its link too: one agent, one server
    const leave = live.resolve(chatPlaces).of([{ agent: "both", server: "srv-a" }])(
      Object.create(null),
    );
    expect(at()).toEqual({ away: "srv-a" });
    live.run(chatOnHost, { input: { agent: "both", server: "srv-a" } });
    expect(at()).toEqual({ away: "srv-a" });
    leave();
  } finally {
    await live.close();
  }
});

test("the proof comes late, after a server start: the route turns to home, and the words in the box stay", async () => {
  const { live, server, at } = await open([agent("sleeps", "closed")], {
    entries: [ofMission("sleeps", "lead")],
  });
  try {
    await expect.poll(at).toEqual({ sleeps: "srv-a" });
    await expect.poll(() => live.controller(agents).get().length).toBe(1);
    live.resolve(chatBoxes);
    const boxes = live.controller(drafts);
    boxes.set(new Map([["sleeps", () => ({ text: "half a thought" })]]));

    server.controller(farReach).set({
      a: { server: "srv-a", listed: true, reach: "on", beside: true },
    });
    await expect.poll(at).toEqual({});
    expect(boxes.get().get("sleeps")?.().text).toBe("half a thought");
  } finally {
    await live.close();
  }
});

test("a call that names its server goes there, whichever server the id goes to now", async () => {
  const { live, calls } = await open([agent("both")]);
  try {
    live.controller(homes).set({ both: "srv-a" });
    const call = { agent: "both", method: "cancelAgent", args: ["both"] };
    // each server's own answer comes back
    expect(await live.run(agentCall, { input: call })).toEqual({ kind: "done", value: "of srv-a" });
    expect(await live.run(agentCall, { input: { ...call, server: "" } })).toEqual({
      kind: "done",
      value: "of home",
    });
    expect(await live.run(agentCall, { input: { ...call, server: "srv-b" } })).toEqual({
      kind: "done",
      value: "of srv-b",
    });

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

test("a change of server leaves both listed and unlisted agents’ drafts behind", async () => {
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
    expect(words()).toEqual([undefined, undefined]);

    live.controller(homes).set({ moves: "srv-a" });
    expect(words()).toEqual([undefined, "to the one here"]);
    live.controller(homes).set({});
    expect(words()).toEqual(["to one that moves", "to the one here"]);
  } finally {
    await live.close();
  }
});
