import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, onTestFinished, test, vi } from "vite-plus/test";

import {
  daemonLinks,
  farMirror,
  type Link,
  link,
  paseoServer,
  type Told,
} from "@/paseo/bridge.server";
import { farLeads, farReach } from "@/paseo/far";
import { daemonEnv } from "@/paseo/own.server";

import { fakeLink, serverSide } from "./browser/paseo-side";

// A linked server that was switched off for good: the config's host entry says the day ("switchedOff"). Mission's server
// then never tries to reach it again, whoever asks, and the tabs read the day (far.ts, `off`).

const words = "This server was switched off on Jan 31, 2027.";

/** The hosts as the daemon lists them: both online, as the one switched off may still run, or its link may stay on. */
const listed = (labels: readonly string[] = ["Old Mac", "New Mac"]) => ({
  self: { label: "home", serverId: "srv-self" },
  hosts: labels.map((label) => ({
    registrationId: `reg-${label}`,
    serverId: `srv-${label}`,
    label,
    targetDescription: "ssh://mac",
    status: "online",
    enabled: true,
  })),
});

/** A config file with these host entries; `set` writes others. */
async function config(hosts: Record<string, unknown>) {
  const dir = await mkdtemp(`${tmpdir()}/switched-off-`);
  onTestFinished(() => rm(dir, { recursive: true, force: true }));

  const file = `${dir}/config.json`;
  const set = (next: Record<string, unknown>) => writeFile(file, JSON.stringify({ hosts: next }));
  await set(hosts);
  return { file, set };
}

/** The server's one link over a fake daemon that keeps each call it gets, with a host's id where it names one. */
async function linked(hosts: Record<string, unknown>) {
  const asked: string[] = [];

  const at = (what: string, server?: string) => void asked.push(`${what} ${server ?? "home"}`);
  const fake = fakeLink([], false, {
    hosts: async () => listed(),
    call: async (method, _args, server) => {
      at(method, server);
      return method === "listHosts" ? listed() : "answered";
    },
    send: async (_agent, _text, server) => at("send", server),
    upload: async (_agent, _file, server) => {
      at("upload", server);
      return JSON.parse("{}");
    },
    timeline: async (_agent, _limit, _after, _before, server) => {
      at("timeline", server);
      return JSON.parse("{}");
    },
    follow: (_agent, _listener, server) => {
      at("follow", server);
      return () => undefined;
    },
    permit: async (_agent, _request, _answer, server) => at("permit", server),
    observe: (method, _args, _listener, server) => {
      at(method, server);
      return () => undefined;
    },
    term: (_terminal, _listener, server) => {
      at("term", server);
      return () => undefined;
    },
    input: (_terminal, _message, server) => at("input", server),
    file: async (_dir, _path, _most, server) => {
      at("file", server);
      return { kind: "file", mime: "text/plain", size: 0, bytes: new Uint8Array() };
    },
    host: async (server) => {
      at("host", server);
      return { spaces: [], entries: [] };
    },
    watchHost: (server) => {
      at("watchHost", server);
      return () => undefined;
    },
  });
  const via = async (server: string) => {
    at("via", server);
    return JSON.parse("{}");
  };
  const { file, set } = await config(hosts);
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(daemonLinks, async () => ({ home: { ...fake.link, via, idleRoute: via }, other: null })),
    ],
    tags: [daemonEnv({ MISSION_CONFIG: file })],
  }).ready;
  onTestFinished(async () => void (await scope.close()));
  return { link: await scope.resolve(link), asked, set };
}

/** What a follow of this name tells its listener. */
type Heard<Name extends "observe" | "term"> = Parameters<
  Extract<Parameters<Link[Name]>[number], (seen: never) => void>
>[0];

/** Each call the link has, to one server: what it answered, or why not. */
async function everyCall(on: Link, server: string) {
  const said: Record<string, unknown> = {};
  const settle = async (name: string, made: () => Promise<unknown> | undefined) => {
    said[name] = await Promise.resolve()
      .then(made)
      .then(
        () => "answered",
        (error: unknown) => (error instanceof Error ? error.message : error),
      );
  };
  await settle("call", () => on.call("listTerminals", [], server));
  await settle("send", () => on.send("a1", "hello", server));
  await settle("upload", () => on.upload("a1", JSON.parse("{}"), server));
  await settle("timeline", () => on.timeline("a1", 5, undefined, undefined, server));
  await settle("permit", () => on.permit("a1", "r1", JSON.parse("{}"), server));
  await settle("file", () => on.file("/srv", "a.txt", 5, server));
  await settle("host", () => on.host(server));
  await settle("via", () => on.via?.(server));
  await settle("idleRoute", () => on.idleRoute?.(server));

  const seen: {
    observe: Heard<"observe">[];
    term: Heard<"term">[];
    host: Told[];
    ended: number;
    input: unknown;
  } = {
    observe: [],
    term: [],
    host: [],
    ended: 0,
    input: "sent",
  };
  on.follow(
    "a1",
    () => undefined,
    server,
    () => (seen.ended += 1),
  )();
  on.follow(
    "a1",
    () => undefined,
    server,
    () => (seen.ended += 1),
  );
  on.observe("subscribeTerminal", [], (one) => seen.observe.push(one), server);
  on.term("t1", (one) => seen.term.push(one), server);
  on.input("t1", { type: "input", data: "x" }, server, (error) => (seen.input = error));
  on.watchHost(server, (one) => seen.host.push(one));
  await new Promise((done) => setTimeout(done, 5));
  return { said, seen };
}

test("no call of the server reaches a host that was switched off; each says the day, and other hosts go on", async () => {
  const { link: on, asked } = await linked({
    "Old Mac": { projects: {}, switchedOff: "2027-01-31" },
  });
  await on.hosts();
  const { said, seen } = await everyCall(on, "srv-Old Mac");
  // the board's own watch of the other host is one of them
  expect(asked.filter((one) => one.endsWith("srv-Old Mac"))).toEqual([]);
  expect(new Set(Object.values(said))).toEqual(new Set([words]));
  expect(seen).toEqual({
    observe: [{ kind: "error", error: words }],
    term: [{ kind: "end", error: words }],
    host: [{ kind: "reach", reach: "out" }],
    // the one stopped at once says nothing
    ended: 1,
    input: words,
  });

  const other = await everyCall(on, "srv-New Mac");
  expect(new Set(Object.values(other.said))).toEqual(new Set(["answered"]));
  expect([...new Set(asked)].sort()).toEqual(
    [
      "call",
      "file",
      "follow",
      "host",
      "input",
      "permit",
      "send",
      "subscribeTerminal",
      "term",
      "timeline",
      "upload",
      "via",
      "watchHost",
    ]
      .map((one) => `${one === "call" ? "listTerminals" : one} srv-New Mac`)
      .sort(),
  );
});

test("the daemon's hosts, as each reader asks for them, say that a switched-off one is off: accounts and GitHub skip it", async () => {
  const { link: on, set } = await linked({ "Old Mac": { switchedOff: "2027-01-31" } });
  const state = async (read: () => Promise<unknown>) =>
    JSON.parse(JSON.stringify(await read())).hosts.map(
      (one: { label: string; status: string; enabled: boolean }) => [
        one.label,
        one.status,
        one.enabled,
      ],
    );
  const off = [
    ["Old Mac", "disabled", false],
    ["New Mac", "online", true],
  ];
  expect(await state(() => on.hosts())).toEqual(off);
  expect(await state(() => on.call("listHosts", []))).toEqual(off);

  // the word goes: the next read has it on, with no restart
  await set({ "Old Mac": {} });
  expect((await state(() => on.hosts()))[0]).toEqual(["Old Mac", "online", true]);
  await expect(on.call("listTerminals", [], "srv-Old Mac")).resolves.toBe("answered");
});

test("a host the config names by its server id is off before the daemon lists its hosts", async () => {
  const { link: on, asked } = await linked({
    mac: { serverId: "srv-x", switchedOff: "2027-01-31" },
  });
  await expect(on.call("listTerminals", [], "srv-x")).rejects.toThrow(words);
  expect(asked).toEqual([]);
});

/** An agent as a host's daemon lists it. */
const lead = (id: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title: id,
        status: "running",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/srv",
        createdAt: "2026-12-16T08:00:00Z",
        updatedAt: "2026-12-16T08:00:00Z",
        requiresAttention: false,
        labels: { role: "lead", project: "shop", mission: id },
        pendingPermissions: [],
      },
      project: { projectName: "shop" },
    }),
  );

/** The board's hosts and far leads over a fake daemon that lists `labels`. */
async function mirrored(hosts: Record<string, unknown>, labels?: readonly string[]) {
  const watching: string[] = [];
  const stopped: string[] = [];
  const tell = new Map<string, (told: Told) => void>();
  const fake = fakeLink([], false, {
    hosts: async () => listed(labels),
    watchHost: (server, listener) => {
      watching.push(server);
      tell.set(server, listener);
      return () => void stopped.push(server);
    },
  });

  const { file, set } = await config(hosts);
  const side = serverSide(fake.link);
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...side.capsules],
    presets: side.presets,
    tags: [daemonEnv({ MISSION_CONFIG: file })],
  }).ready;
  onTestFinished(async () => void (await scope.close()));
  const mirror = await scope.resolve(farMirror);
  const reach = () => scope.resolve(farReach);
  await expect.poll(() => Object.keys(reach()).length, { timeout: 5_000 }).toBeGreaterThan(0);
  const leads = () => [...scope.resolve(farLeads.where({})).get()].map((one) => one.agent.id);
  return { mirror, reach, leads, tell, set, watching, stopped };
}

test("the tabs read the day; the host is not watched, and its leads leave the lists", async () => {
  const on = await mirrored({});
  await expect.poll(() => on.watching).toEqual(["srv-Old Mac", "srv-New Mac"]);
  on.tell.get("srv-Old Mac")?.({ kind: "all", entries: [lead("a"), lead("b")] });
  on.tell.get("srv-New Mac")?.({ kind: "all", entries: [lead("c")] });
  expect(on.leads()).toEqual(["a", "b", "c"]);

  // the word comes while the app runs: at the next read of the hosts, with no restart
  await on.set({ "Old Mac": { projects: {}, switchedOff: "2027-01-31" } });
  await on.mirror.read();
  expect(on.reach()).toEqual({
    "Old Mac": { server: "srv-Old Mac", listed: true, reach: "out", off: "2027-01-31" },
    "New Mac": { server: "srv-New Mac", listed: true, reach: "on" },
  });
  expect(on.leads()).toEqual(["c"]);
  expect(on.stopped).toEqual(["srv-Old Mac"]);
  await on.mirror.read();
  expect(on.watching).toEqual(["srv-Old Mac", "srv-New Mac"]);

  // and when it goes, the host is watched again
  await on.set({});
  await on.mirror.read();
  expect(on.watching).toEqual(["srv-Old Mac", "srv-New Mac", "srv-Old Mac"]);
  expect(on.reach()["Old Mac"]).toEqual({ server: "srv-Old Mac", listed: true, reach: "unread" });
});

test("a host that Paseo lists no more keeps its day, by its name", async () => {
  const on = await mirrored({ "Old Mac": { switchedOff: "2027-01-31" }, "Lost Mac": {} }, [
    "New Mac",
  ]);
  expect(on.reach()["Old Mac"]).toEqual({
    server: "Old Mac",
    listed: false,
    reach: "out",
    off: "2027-01-31",
  });
  expect(Object.keys(on.reach())).toEqual(["New Mac", "Old Mac"]);
});

test("a day that is no real day counts as none, and one line in the log names it, once", async () => {
  const said = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  onTestFinished(() => said.mockRestore());

  const on = await mirrored({
    "Old Mac": { switchedOff: "2027-02-30" },
    "New Mac": { switchedOff: true },
    "Third Mac": { switchedOff: "" },
  });
  await on.mirror.read();
  await on.mirror.read();
  expect(Object.values(on.reach()).map((one) => one.off)).toEqual([undefined, undefined]);
  expect(on.watching).toEqual(["srv-Old Mac", "srv-New Mac"]);
  expect(said.mock.calls).toEqual([
    [
      'mission config: hosts "Old Mac": switchedOff "2027-02-30" is no day (YYYY-MM-DD), so the server counts as on',
    ],
    [
      'mission config: hosts "New Mac": switchedOff true is no day (YYYY-MM-DD), so the server counts as on',
    ],
    [
      'mission config: hosts "Third Mac": switchedOff "" is no day (YYYY-MM-DD), so the server counts as on',
    ],
  ]);
});
