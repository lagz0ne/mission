import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import type { Bundle, Host } from "@/paseo/host";
import { approvalsKey } from "@/paseo/plugins";
import { linkRounds } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { fakeLink, joined } from "./browser/paseo-side";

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
  const backend = paseo({ store, go: () => undefined });
  const live = await joined(fakeLink([]).link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon), preset(backend.host, async () => host)],
  });
  return { backend, live, store };
}

test("only Generative UI starts by default on a fresh device, and turning it off survives a reload", async () => {
  const fake = fakeHost();
  const daemon = fakeDaemon();
  daemon.catalog = async () => [genui, { ...genui, id: "other" }];
  const { backend, live, store } = await start(daemon, fake.host);

  await expect.poll(() => fake.started).toEqual(["genui"]);
  expect(live.resolve(backend.approved).get()).toEqual(["genui"]);
  expect(await live.run(backend.revoke, { input: "genui" })).toEqual({
    kind: "revoked",
    plugin: "genui",
  });
  await live.close();

  const next = await start(daemon, fake.host, store);
  expect(await next.live.run(next.backend.sync)).toEqual({
    kind: "synced",
    plugins: 2,
    running: 0,
  });
  expect(next.live.resolve(next.backend.approved).get()).toEqual([]);
  expect(fake.started).toEqual(["genui"]);
  await next.live.close();
});

test("a slow catalog cannot start a plugin after its approval was revoked", async () => {
  const fake = fakeHost();
  const daemon = fakeDaemon();
  const catalog = Promise.withResolvers<Bundle[]>();
  daemon.catalog = () => catalog.promise;
  const { backend, live } = await start(daemon, fake.host, memoryStore({ [approvalsKey]: "[]" }));

  const pending = live.run(backend.approve, { input: "genui" });
  await expect.poll(() => live.resolve(backend.approved).get()).toEqual(["genui"]);
  expect(await live.run(backend.revoke, { input: "genui" })).toEqual({
    kind: "revoked",
    plugin: "genui",
  });

  catalog.resolve([genui]);
  expect(await pending).toEqual({ kind: "synced", plugins: 2, running: 0 });
  expect(fake.started).toEqual([]);
  await live.close();
});

test("sync lists the daemon's plugins and respects an explicit opt-out", async () => {
  const fake = fakeHost();
  const { backend, live } = await start(
    fakeDaemon(),
    fake.host,
    memoryStore({ [approvalsKey]: "[]" }),
  );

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
  const { backend, live, store } = await start(
    fakeDaemon(),
    fake.host,
    memoryStore({ [approvalsKey]: "[]" }),
  );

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

test("a failed plugin read retries on return, only for existing approvals, and stops after success", async () => {
  const fake = fakeHost();
  const daemon = fakeDaemon();
  let calls = 0;

  daemon.catalog = async () => {
    if (++calls === 1) throw new Error("offline");
    return [genui, { ...genui, id: "other" }];
  };

  const { backend, live, store } = await start(
    daemon,
    fake.host,
    memoryStore({ [approvalsKey]: '["other"]' }),
  );
  try {
    await expect.poll(() => live.resolve(backend.reach).get()).toBe("out");
    live.controller(linkRounds).set(1);
    await expect.poll(() => fake.started).toEqual(["other"]);

    live.controller(pongRounds).set(1);
    live.controller(linkRounds).set(2);
    await new Promise((done) => setTimeout(done, 0));
    expect(calls).toBe(2);
    expect(store.getItem(approvalsKey)).toBe('["other"]');
  } finally {
    await live.close();
  }
});

test("a return while the first plugin read is pending is remembered if it fails", async () => {
  const fake = fakeHost();
  const daemon = fakeDaemon();
  const first = Promise.withResolvers<Bundle[]>();
  let calls = 0;

  daemon.catalog = async () => (++calls === 1 ? first.promise : [genui]);
  const { live } = await start(daemon, fake.host);
  try {
    await expect.poll(() => calls).toBe(1);
    live.controller(pongRounds).set(1);
    live.controller(linkRounds).set(1);
    expect(calls).toBe(1);

    first.reject(new Error("lost link"));
    await expect.poll(() => fake.started).toEqual(["genui"]);
    expect(calls).toBe(2);
  } finally {
    await live.close();
  }
});

test("a reconnect shares the plugin read already running in Settings", async () => {
  const fake = fakeHost();
  const daemon = fakeDaemon();
  const catalog = Promise.withResolvers<Bundle[]>();
  let calls = 0;

  daemon.catalog = async () => {
    if (++calls === 1) throw new Error("offline");
    return catalog.promise;
  };

  const { backend, live } = await start(daemon, fake.host);

  try {
    await expect.poll(() => live.resolve(backend.reach).get()).toBe("out");
    const settings = live.run(backend.sync);
    await expect.poll(() => calls).toBe(2);

    live.controller(linkRounds).set(1);
    await new Promise((done) => setTimeout(done, 0));

    catalog.resolve([genui]);
    expect(await settings).toEqual({ kind: "synced", plugins: 2, running: 1 });
    expect(calls).toBe(2);
    expect(fake.started).toEqual(["genui"]);
  } finally {
    catalog.resolve([]);
    await live.close();
  }
});

test("a reconnect skips a plugin turned off in another tab during the read", async () => {
  const fake = fakeHost();
  const daemon = fakeDaemon();
  const catalog = Promise.withResolvers<Bundle[]>();
  let calls = 0;

  daemon.catalog = async () => {
    if (++calls === 1) throw new Error("offline");
    return catalog.promise;
  };
  const store = memoryStore({ [approvalsKey]: '["other"]' });

  const { backend, live } = await start(daemon, fake.host, store);

  try {
    await expect.poll(() => live.resolve(backend.reach).get()).toBe("out");

    live.controller(linkRounds).set(1);
    await expect.poll(() => calls).toBe(2);
    store.setItem(approvalsKey, "[]");

    catalog.resolve([{ ...genui, id: "other" }]);
    await expect.poll(() => live.resolve(backend.reach).get()).toBe("on");
    expect(fake.started).toEqual([]);
    expect(live.resolve(backend.approved).get()).toEqual([]);
  } finally {
    catalog.resolve([]);
    await live.close();
  }
});
