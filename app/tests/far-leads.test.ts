import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { farMirror, type Told } from "@/paseo/bridge.server";
import { farLeads, farReach } from "@/paseo/far";
import { daemonEnv } from "@/paseo/own.server";

import { fakeLink, joined, serverSide } from "./browser/paseo-side";

// A lead on a host the daemon links to (`mission start --host`): the home daemon does not list it, so the server
// watches each online host's agents through its route and keeps their leads for the board (far.ts).

/** An agent as a host's daemon lists it, with these labels. */
const entry = (id: string, labels: Record<string, string>) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title: `agent ${id}`,
        status: "running",
        provider: "claude",
        workspaceId: "rw1",
        cwd: "/srv/repo",
        createdAt: "2026-12-16T08:00:00Z",
        updatedAt: "2026-12-16T08:00:00Z",
        requiresAttention: false,
        labels,
        pendingPermissions: [],
      },
      project: { projectName: "repo" },
    }),
  );

const lead = { role: "lead", project: "create", mission: "zero-issues" };

/** The hosts as the daemon lists them: one online, one offline, one with no server id yet. */
const hosts = {
  self: { label: "home" },
  hosts: [
    { serverId: "srv-far", label: "far", targetDescription: "ssh://far", status: "online", enabled: true },
    { serverId: "srv-off", label: null, targetDescription: "ssh://off", status: "offline", enabled: true },
    { serverId: null, label: null, targetDescription: "ssh://new", status: "connecting", enabled: true },
  ],
};

test("each online host's leads come to the board's far leads; its other agents do not; out of reach they go stale", async () => {
  const watching: string[] = [];
  // the first read fails, as at the start while the daemon's link connects: the next one comes in 2 s, not 30
  const reads = { count: 0 };
  const tell: { far: (told: Told) => void } = { far: () => undefined };
  const fake = fakeLink([], false, {
    hosts: async () => {
      reads.count += 1;
      if (reads.count === 1) throw new Error("Not connected");

      return hosts;
    },
    watchHost: (server, listener) => {
      watching.push(server);
      tell.far = listener;
      return () => undefined;
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  // reading a live cell holds its stream open, as a screen does
  const far = live.resolve(bridge.live.farLeads.where({}));
  const held = far.watch(() => undefined);
  const rows = () => [...far.get()];
  await expect.poll(() => watching.length, { timeout: 5_000 }).toBe(1);

  // only the online host is watched: the offline one and the one with no server id are not
  expect(watching).toEqual(["srv-far"]);

  tell.far({ kind: "all", entries: [entry("fa1", lead), entry("fa2", {})] });
  await expect.poll(() => rows().map((one) => [one.agent.id, one.server, one.host, one.stale])).toEqual([
    ["fa1", "srv-far", "far", false],
  ]);

  // a lead that starts there comes; an agent that loses its lead label goes
  tell.far({ kind: "upsert", entry: entry("fa3", { ...lead, mission: "throughput" }) });
  tell.far({ kind: "upsert", entry: entry("fa1", {}) });
  await expect.poll(() => rows().map((one) => one.agent.id)).toEqual(["fa3"]);

  // one gone from the host leaves
  tell.far({ kind: "upsert", entry: entry("fa4", { ...lead, mission: "speed" }) });
  tell.far({ kind: "remove", id: "fa3" });
  await expect.poll(() => rows().map((one) => one.agent.id)).toEqual(["fa4"]);

  // the host out of reach: its lead stays, stale; its watch is let go, so what it says after counts no more
  tell.far({ kind: "reach", reach: "out" });
  await expect.poll(() => rows().map((one) => [one.agent.id, one.stale])).toEqual([["fa4", true]]);
  tell.far({ kind: "remove", id: "fa4" });
  expect(rows().map((one) => one.agent.id)).toEqual(["fa4"]);
  held();
  await live.close();
});

test("each linked host's reach, by its server id, with every name mission start --host takes for it", async () => {
  // bugee xr2 item 8: a far mission whose host is not read has a lead not known, never none; the ledger keeps the name
  // the human gave (server/host-list.ts: a config entry's key, a label, a server id)
  const dir = await mkdtemp(`${tmpdir()}/far-reach-`);
  await writeFile(`${dir}/config.json`, JSON.stringify({ hosts: { far: { serverId: "srv-off" }, odd: null, gone: { serverId: "srv-gone" } } }));
  const listed: { now: unknown } = { now: hosts };
  const watching: string[] = [];
  const stopped: string[] = [];
  const tell = new Map<string, (told: Told) => void>();
  const fake = fakeLink([], false, {
    hosts: async () => listed.now,
    watchHost: (server, listener) => {
      watching.push(server);
      tell.set(server, listener);
      return () => void stopped.push(server);
    },
  });
  const side = serverSide(fake.link);
  const server = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...side.capsules],
    presets: side.presets,
    tags: [daemonEnv({ MISSION_CONFIG: `${dir}/config.json` })],
  }).ready;
  // what the cell holds now
  const reach = { get: () => server.resolve(farReach) };
  const mirror = await server.resolve(farMirror);

  // the online host: not read until its leads are told; the offline one: out; the one with no server id: not there.
  // The config names the offline one "far", so the online one labelled far goes by its server id, as the CLI has it.
  await expect
    .poll(() => reach.get(), { timeout: 5_000 })
    .toEqual({
      "srv-far": { server: "srv-far", listed: true, reach: "unread" },
      "far": { server: "srv-off", listed: true, reach: "out" },
      // a host the config names and Paseo does not list: out, its name kept
      "gone": { server: "srv-gone", listed: false, reach: "out" },
    });
  tell.get("srv-far")?.({ kind: "all", entries: [entry("fa1", lead)] });
  expect(reach.get()["srv-far"]?.reach).toBe("on");
  const stale = () => [...server.resolve(farLeads.where({})).get()].map((one) => [one.agent.id, one.stale]);
  expect(stale()).toEqual([["fa1", false]]);
  tell.get("srv-far")?.({ kind: "reach", reach: "out" });
  expect(reach.get()["srv-far"]?.reach).toBe("out");

  // back online under a new label: watched again, so its leads come with the new name; not read until they are told
  const renamed = (serverId: string | null, label: string) => ({
    ...hosts,
    hosts: [{ ...hosts.hosts[0], serverId, label }],
  });
  const before = tell.get("srv-far");
  listed.now = renamed("srv-far", "far-b");
  await mirror.read();
  // the watch let go says it lost its route late: the new watch stays
  before?.({ kind: "reach", reach: "out" });
  expect(reach.get()["far-b"]?.reach).toBe("unread");
  tell.get("srv-far")?.({ kind: "all", entries: [entry("fa1", lead)] });
  await mirror.read();
  expect(watching).toEqual(["srv-far", "srv-far"]);
  expect(stale()).toEqual([["fa1", false]]);
  // the offline host is not listed now: the config keeps its name, out
  expect(reach.get()).toEqual({
    "far-b": { server: "srv-far", listed: true, reach: "on" },
    "far": { server: "srv-off", listed: false, reach: "out" },
    "gone": { server: "srv-gone", listed: false, reach: "out" },
  });
  listed.now = renamed("srv-far", "far-c");
  await mirror.read();
  expect([watching.length, stopped]).toEqual([3, ["srv-far", "srv-far"]]);
  // renamed while on: its lead is not known until the new watch tells it
  expect(stale()).toEqual([["fa1", true]]);

  // listed with no server id now: its watch stops and its reach goes, so a mission that names it is not known
  listed.now = renamed(null, "far-c");
  await mirror.read();
  expect(stopped).toEqual(["srv-far", "srv-far", "srv-far"]);
  expect(reach.get()).toEqual({
    "far": { server: "srv-off", listed: false, reach: "out" },
    "gone": { server: "srv-gone", listed: false, reach: "out" },
  });
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test("a name two hosts have goes to the first, as findHost takes it: an offline host's name never reads as read", async () => {
  // the first host is labelled s2 and offline; the second has the server id s2 and no label: joinHosts names both s2
  const fake = fakeLink([], false, {
    hosts: async () => ({
      self: { label: "home" },
      hosts: [
        { serverId: "srv-a", label: "s2", targetDescription: "ssh://a", status: "offline", enabled: true },
        { serverId: "s2", label: null, targetDescription: "ssh://b", status: "online", enabled: true },
      ],
    }),
    watchHost: (_server, listener) => {
      listener({ kind: "all", entries: [] });
      return () => undefined;
    },
  });
  const side = serverSide(fake.link);
  const server = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...side.capsules],
    presets: side.presets,
  }).ready;
  await server.resolve(farMirror);

  await expect
    .poll(() => server.resolve(farReach), { timeout: 5_000 })
    .toEqual({ s2: { server: "srv-a", listed: true, reach: "out" } });
  await server.close();
});

test("two config keys for one server: the first is the listed host, found by its server id before the second", async () => {
  const dir = await mkdtemp(`${tmpdir()}/far-keys-`);
  await writeFile(`${dir}/config.json`, JSON.stringify({ hosts: { a: { serverId: "s1" }, b: { serverId: "s1" } } }));
  const fake = fakeLink([], false, {
    hosts: async () => ({
      self: { label: "home" },
      hosts: [{ serverId: "s1", label: "far", targetDescription: "ssh://far", status: "online", enabled: true }],
    }),
    watchHost: (_server, listener) => {
      listener({ kind: "all", entries: [] });
      return () => undefined;
    },
  });
  const side = serverSide(fake.link);
  const server = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...side.capsules],
    presets: side.presets,
    tags: [daemonEnv({ MISSION_CONFIG: `${dir}/config.json` })],
  }).ready;
  await server.resolve(farMirror);

  await expect
    .poll(() => server.resolve(farReach), { timeout: 5_000 })
    .toEqual({ a: { server: "s1", listed: true, reach: "on" }, b: { server: "s1", listed: false, reach: "out" } });
  // its order kept: a ledger that names s1 finds the listed host first, as findHost does
  expect(Object.keys(server.resolve(farReach))).toEqual(["a", "b"]);
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test("each online host's doers come to the board's far doers, not its far leads; a role changed moves its row; out of reach they go stale", async () => {
  // the human, 12-22 04:2x: a far mission's doer did not show: the mirror kept only the leads
  const watching: string[] = [];
  const tell: { far: (told: Told) => void } = { far: () => undefined };
  const fake = fakeLink([], false, {
    hosts: async () => hosts,
    watchHost: (server, listener) => {
      watching.push(server);
      tell.far = listener;
      return () => undefined;
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  const leads = live.resolve(bridge.live.farLeads.where({}));
  const doers = live.resolve(bridge.live.farDoers.where({}));
  const held = [leads.watch(() => undefined), doers.watch(() => undefined)];
  const ids = (cell: typeof leads) => [...cell.get()].map((one) => one.agent.id);
  await expect.poll(() => watching.length, { timeout: 5_000 }).toBe(1);

  const doer = { ...lead, role: "doer" };
  tell.far({ kind: "all", entries: [entry("fl1", lead), entry("fd1", doer), entry("fx1", {})] });
  await expect.poll(() => [...doers.get()].map((one) => [one.agent.id, one.server, one.host, one.stale])).toEqual([
    ["fd1", "srv-far", "far", false],
  ]);
  expect(ids(leads)).toEqual(["fl1"]);

  // a doer labelled a lead now: its row moves to the leads; one that is neither leaves both
  tell.far({ kind: "upsert", entry: entry("fd1", lead) });
  await expect.poll(() => ids(leads).sort()).toEqual(["fd1", "fl1"]);
  expect(ids(doers)).toEqual([]);
  tell.far({ kind: "upsert", entry: entry("fd2", doer) });
  tell.far({ kind: "upsert", entry: entry("fd1", {}) });
  await expect.poll(() => ids(doers)).toEqual(["fd2"]);
  expect(ids(leads)).toEqual(["fl1"]);

  // its whole list again, without it: it leaves; a doer gone from the host leaves
  tell.far({ kind: "all", entries: [entry("fl1", lead), entry("fd3", doer)] });
  await expect.poll(() => ids(doers)).toEqual(["fd3"]);
  tell.far({ kind: "upsert", entry: entry("fd4", { ...doer, mission: "speed" }) });
  tell.far({ kind: "remove", id: "fd3" });
  await expect.poll(() => ids(doers)).toEqual(["fd4"]);

  // the host out of reach: its doer stays, stale, as its lead does
  tell.far({ kind: "reach", reach: "out" });
  await expect.poll(() => [...doers.get()].map((one) => [one.agent.id, one.stale])).toEqual([["fd4", true]]);
  expect([...leads.get()].map((one) => one.stale)).toEqual([true]);
  for (const stop of held) stop();
  await live.close();
});
