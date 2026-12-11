import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import type { Bundle, Host } from "@/paseo/host";

const genui = { id: "genui", clientBundle: "(function(require){})", clientBundleHash: "a1" };

/** A daemon with genui (client code) and a server-only plugin; `down` makes every call fail. */
function fakeDaemon(down = false): Daemon {
  const fail = () => Promise.reject(new Error("connect ECONNREFUSED"));
  return {
    catalog: async () =>
      down ? fail() : [genui, { id: "metrics", clientBundle: "", clientBundleHash: "" }],
    plugins: async () =>
      down
        ? fail()
        : [
            {
              id: "genui",
              name: "Generative UI",
              description: "Blocks in the chat.",
              path: "/p/genui",
              enabled: true,
              status: "running",
            },
            { id: "metrics", path: "/p/metrics", enabled: true, status: "running" },
          ],
    invoke: async () => undefined,
    agents: async () => [],
    timeline: () => Promise.reject(new Error("no timelines in this test")),
    follow: () => () => undefined,
    send: async () => undefined,
    subscribe: () => () => {
      throw new Error("no subscriptions in this test");
    },
    api: () => {
      throw new Error("no Paseo API in this test");
    },
  };
}

/** A host that starts every bundle but `bad`, and notes what it was asked. */
function fakeHost() {
  const started: string[] = [];
  const stopped: string[] = [];
  const host: Host = {
    start: async (bundle: Bundle) => {
      started.push(bundle.id);
      return bundle.id === "bad"
        ? { plugin: bundle.id, error: "Plugin bad must default export a function" }
        : { plugin: bundle.id };
    },
    stop: async (plugin: string) => {
      stopped.push(plugin);
    },
  };
  return { host, started, stopped };
}

function memoryStore(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

async function start(daemon: Daemon, host: Host, store = memoryStore()) {
  const backend = paseo({
    url: "ws://test/paseo/ws",
    clientId: "test",
    store,
    go: () => undefined,
  });
  const live = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), backend],
    presets: [preset(backend.daemon, async () => daemon), preset(backend.host, async () => host)],
  }).ready;
  return { backend, live, store };
}

test("sync lists the daemon's plugins and starts none without an approval", async () => {
  const fake = fakeHost();
  const { backend, live } = await start(fakeDaemon(), fake.host);

  expect(await live.run(backend.sync)).toEqual({ kind: "synced", plugins: 2, running: 0 });
  expect(live.resolve(backend.reach).get()).toBe("on");
  expect(live.resolve(backend.installed).get()).toEqual([
    {
      id: "genui",
      name: "Generative UI",
      description: "Blocks in the chat.",
      status: "running",
      client: true,
    },
    { id: "metrics", name: "metrics", description: "", status: "running", client: false },
  ]);
  expect(fake.started).toEqual([]);

  await live.close();
});

test("sync says when the daemon is out of reach", async () => {
  const { backend, live } = await start(fakeDaemon(true), fakeHost().host);

  const answer = await live.run(backend.sync);
  expect(answer.kind).toBe("unreachable");
  expect(answer.kind === "unreachable" && answer.error).toContain("ECONNREFUSED");
  expect(live.resolve(backend.reach).get()).toBe("out");

  // An approval made while Paseo is away is kept; the plugin starts on the next sync.
  const approved = await live.run(backend.approve, { input: "genui" });
  expect(approved.kind).toBe("unreachable");
  expect(live.resolve(backend.approved).get()).toEqual(["genui"]);

  await live.close();
});

test("an approval is kept on the device and starts the plugin; a revoke stops it", async () => {
  const fake = fakeHost();
  const { backend, live, store } = await start(fakeDaemon(), fake.host);

  expect(await live.run(backend.approve, { input: "genui" })).toEqual({
    kind: "synced",
    plugins: 2,
    running: 1,
  });
  expect(store.getItem("mission.plugins.approved")).toBe('["genui"]');
  expect(live.resolve(backend.approved).get()).toEqual(["genui"]);
  expect(fake.started).toEqual(["genui"]);

  expect(await live.run(backend.revoke, { input: "genui" })).toEqual({
    kind: "revoked",
    plugin: "genui",
  });
  expect(store.getItem("mission.plugins.approved")).toBe("[]");
  expect(live.resolve(backend.approved).get()).toEqual([]);
  expect(fake.stopped).toEqual(["genui"]);

  await live.close();
});

test("a plugin that fails to start is named with its error, and cleared when it starts", async () => {
  const fake = fakeHost();
  const { backend, live } = await start(fakeDaemon(), fake.host);

  expect(await live.run(backend.launch, { input: [genui, { ...genui, id: "bad" }] })).toEqual({
    kind: "launched",
    running: 1,
    failed: 1,
  });
  expect(live.resolve(backend.failures).get()).toEqual({
    bad: "Plugin bad must default export a function",
  });

  fake.host.start = async (bundle) => ({ plugin: bundle.id });
  expect(await live.run(backend.launch, { input: [{ ...genui, id: "bad" }] })).toEqual({
    kind: "launched",
    running: 1,
    failed: 0,
  });
  expect(live.resolve(backend.failures).get()).toEqual({});

  await live.close();
});
