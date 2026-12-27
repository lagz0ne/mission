import { exits } from "@tinkered/cli/test";
import { operation } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import type { Link } from "@/paseo/bridge.server";
import type { Observed } from "@/paseo/contract";
import { daemon } from "@/paseo/daemon";
import { homes } from "@/paseo/homes";
import { relay } from "@/paseo/relay";

import { fakeLink, joined } from "./browser/paseo-side";

// A plugin's Paseo, as the page gives it: Paseo's own API on the relay, each call and watch made by
// the server on its daemon link. Only the link is fake.

const genui = { id: "genui", clientBundle: "(function(require){})", clientBundleHash: "a1" };

/** The page's daemon and its relay, as the plugin host gets them. */
const opened = operation({
  label: "test.paseo.opened",
  depends: { daemon, relay },
  run: async ({ daemon, relay }) => ({ daemon, client: relay.client }),
});

async function start(more: Partial<Pick<Link, "call" | "observe">>) {
  const fake = fakeLink([], false, more);
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  return { live, ...(await live.run(opened)) };
}

async function until(seen: () => boolean) {
  for (let tries = 0; tries < 100 && !seen(); tries++) {
    await new Promise((done) => setTimeout(done, 10));
  }
  expect(seen()).toBe(true);
}

test("a plugin's Paseo calls go through Mission's server, and come back with the daemon's answer", async () => {
  const asked: string[] = [];
  const { live, daemon, client } = await start({
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      if (method === "invokePluginRpc") throw new Error("genui has no method x");
      return method === "getPluginCatalog" ? [genui] : null;
    },
  });

  // the server's id, read once when the relay opens
  expect(asked).toEqual(["getLastServerInfoMessage []"]);
  expect(await daemon.catalog()).toEqual([genui]);
  await expect(daemon.invoke("genui", "x", { a: 1 })).rejects.toThrow("genui has no method x");

  // Paseo's own API, as genui calls it: `paseo.agents.ref(id).send(text)`
  await daemon.api(new AbortController().signal).agents.ref("a1").send("hi");
  // no options: none goes on the wire (JSON would make it null, which Paseo's client does not default)
  expect(asked).toContain('sendAgentMessage ["a1","hi"]');

  // the connection is the server's: a tab may not close it
  await expect(client.close()).rejects.toThrow("Mission does not pass close to Paseo");
  expect(asked.some((line) => line.startsWith("close"))).toBe(false);

  await live.close();
}, 20_000);

test("plugin sends use the linked server at call time and never retry at home", async () => {
  const sent: unknown[] = [];
  const { live, daemon } = await start({
    call: async (method, args, server) => {
      if (method !== "sendAgentMessage") return null;
      sent.push({ server, args });
      if (args[1] === "offline") throw new Error("linked server offline");
      return null;
    },
  });
  try {
    const api = daemon.api(new AbortController().signal);
    const agent = api.agents.ref("a1");
    live.controller(homes).set({ a1: "server-one" });
    await agent.send("first");

    live.controller(homes).set({ a1: "server-two", a2: "server-one" });
    await agent.send("images", { images: [], sourceAgentId: "other" });
    await agent.send("later", { activeTurnBehavior: "queue" });
    await agent.send("now", { activeTurnBehavior: "interrupt", messageId: "m1" });

    await api.agents.ref("local").send("here");
    await expect(agent.send("offline")).rejects.toThrow("linked server offline");

    expect(sent).toEqual([
      { server: "server-one", args: ["a1", "first", { activeTurnBehavior: "steer" }] },
      {
        server: "server-two",
        args: ["a1", "images", { images: [], sourceAgentId: "other", activeTurnBehavior: "steer" }],
      },
      { server: "server-two", args: ["a1", "later", { activeTurnBehavior: "queue" }] },
      {
        server: "server-two",
        args: ["a1", "now", { activeTurnBehavior: "interrupt", messageId: "m1" }],
      },
      { server: undefined, args: ["local", "here"] },
      { server: "server-two", args: ["a1", "offline", { activeTurnBehavior: "steer" }] },
    ]);
  } finally {
    await live.close();
  }
}, 20_000);

test("a plugin's watch streams through Mission's server until the plugin lets it go", async () => {
  const told: { listener: ((seen: Observed) => void) | null; method: string; stopped: number } = {
    listener: null,
    method: "",
    stopped: 0,
  };
  const { live, daemon } = await start({
    call: async () => null,
    observe: (method, _, listener) => {
      told.listener = listener;
      told.method = method;
      return () => void told.stopped++;
    },
  });

  const lifetime = new AbortController();
  const events: unknown[] = [];
  const closed: unknown[] = [];
  daemon.subscribe("genui", lifetime.signal)(
    "board",
    { project: "mission" },
    { event: (event) => void events.push(event), closed: (error) => void closed.push(error) },
  );
  await until(() => told.listener !== null);
  expect(told.method).toBe("observePluginRpc");

  told.listener?.({ kind: "snapshot", value: { subscriptionId: "s1" } });
  told.listener?.({
    kind: "update",
    message: { type: "plugin.rpc.event", payload: { subscriptionId: "s1", event: { n: 1 } } },
  });
  told.listener?.({ kind: "binary", data: btoa("hi") });
  await until(() => events.length === 2);
  expect(events[0]).toEqual({ n: 1 });
  expect(new TextDecoder().decode(events[1] instanceof Uint8Array ? events[1] : undefined)).toBe(
    "hi",
  );

  told.listener?.({ kind: "error", error: "genui stopped" });
  await until(() => closed.length === 1);
  expect(String(closed[0])).toContain("genui stopped");

  // the plugin's lifetime ends: the server lets the daemon's watch go
  lifetime.abort();
  await until(() => told.stopped === 1);

  await live.close();
});

test("a watch Mission does not pass ends with why, and the daemon is not asked", async () => {
  const asked: string[] = [];
  const { live } = await start({
    call: async () => null,
    observe: (method) => {
      asked.push(method);
      return () => undefined;
    },
  });

  const told = await live.run(bridge.api["daemon.observe"], {
    input: { method: "connect", args: [] },
  });
  const seen: Observed[] = [];
  for await (const one of told) seen.push(one);
  expect(seen).toEqual([{ kind: "error", error: "Mission does not pass connect to Paseo" }]);
  expect(asked).toEqual([]);

  await live.close();
});

test.each([undefined, "far"])(
  "only the sub-agent event reaches Paseo through observeEvents on %s",
  async (server) => {
    const allowed = "agent.provider_subagents.update";
    const other = "status.daemon_config_changed";
    const asked: unknown[] = [];
    const { live } = await start({
      call: async () => null,
      observe: (method, args, listener, at) => {
        asked.push({ method, args, server: at });
        listener({ kind: "snapshot", value: {} });
        return () => undefined;
      },
    });

    const watch = async (args: unknown[]) => {
      const stream = await live.run(bridge.api["daemon.observe"], {
        input: { method: "observeEvents", args, server },
      });
      for await (const seen of stream) return seen.kind;
      throw new Error("The watch ended without an answer");
    };
    try {
      for (const args of [
        [[other]],
        [[allowed, other]],
        [[]],
        [],
        [null],
        [allowed],
        [[allowed, 1]],
      ]) {
        expect.soft(await watch(args)).toBe("error");
      }
      expect(asked).toEqual([]);

      expect(await watch([[allowed]])).toBe("snapshot");
      expect(asked).toEqual([{ method: "observeEvents", args: [[allowed]], server }]);
    } finally {
      await live.close();
    }
  },
);
