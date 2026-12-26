import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import {
  daemonLinks,
  link,
  paseoServer,
  type Link,
  type SpaceTold,
  type Told,
} from "@/paseo/bridge.server";

import { fakeLink } from "./browser/paseo-side";

// While both daemons run (mission/embed's trial: the live one and Mission's own), the server's one link is both: the
// tabs see the agents, workspaces and labels of both, and each call goes to the daemon that holds what it names.

/** An agent as a daemon lists it: only what the merge reads is real. */
const agent = (id: string) =>
  JSON.parse(JSON.stringify({ agent: { id, title: id }, project: null }));

/** A workspace as a daemon lists it. */
const space = (id: string) => JSON.parse(JSON.stringify({ id, name: id }));

/** The merged link over these two daemons; its scope closes at the end. */
async function both(home: Link, other: Link | null) {
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(daemonLinks, async () => ({ home, other }))],
  }).ready;
  return { merged: await scope.resolve(link), close: () => scope.close() };
}

/** A fake daemon whose calls are kept as `<method> <args>`, answered by `answers`. */
function daemon(
  name: string,
  entries: readonly string[],
  spaces: readonly string[],
  answers: Record<string, unknown> = {},
) {
  const asked: string[] = [];
  const fake = fakeLink(
    entries.map(agent),
    false,
    {
      call: async (method, args) => {
        asked.push(`${name} ${method} ${JSON.stringify(args)}`);
        return answers[method] ?? null;
      },
      term: (terminal) => {
        asked.push(`${name} term ${terminal}`);
        return () => undefined;
      },
      input: (terminal) => void asked.push(`${name} input ${terminal}`),
      timeline: async (one) => {
        asked.push(`${name} timeline ${one}`);
        return JSON.parse("{}");
      },
    },
    spaces.map(space),
  );
  return { ...fake, asked };
}

const settle = () => new Promise((done) => setTimeout(done, 5));

test("one daemon alone: the link is its own", async () => {
  const home = daemon("home", ["a1"], []);
  const { merged, close } = await both(home.link, null);
  // its calls to a linked host pass the switched-off check (switched-off.test.ts); its own watches are untouched
  for (const watch of ["watch", "watchSpaces"]) {
    expect(Reflect.get(merged, watch)).toBe(Reflect.get(home.link, watch));
  }

  await merged.call("getStatus", []);
  expect(home.asked).toEqual(["home getStatus []"]);
  await close();
});

test("the agents of both, as one list; the other out of reach leaves it until it is back", async () => {
  const home = daemon("home", ["a1"], []);
  const other = daemon("other", ["b1"], []);
  const { merged, close } = await both(home.link, other.link);
  const heard: Told[] = [];
  const stop = merged.watch((told) => heard.push(told));
  await settle();

  const ids = (told: Told | undefined) =>
    told?.kind === "all" ? told.entries.map((one) => one.agent.id) : [];
  // home's reach is the link's; the other's "on" says nothing
  expect(heard.filter((told) => told.kind === "reach")).toEqual([{ kind: "reach", reach: "on" }]);
  expect(ids(heard.findLast((told) => told.kind === "all"))).toEqual(["a1", "b1"]);

  // each change goes on as it is
  other.tell({ kind: "upsert", entry: agent("b2") });
  home.tell({ kind: "remove", id: "a1" });
  expect(heard.slice(-2)).toEqual([
    { kind: "upsert", entry: agent("b2") },
    { kind: "remove", id: "a1" },
  ]);

  // the other out of reach: its agents leave; home's out is the link's
  other.tell({ kind: "reach", reach: "out" });
  expect(ids(heard.at(-1))).toEqual([]);
  home.tell({ kind: "all", entries: [agent("a3")] });
  expect(ids(heard.at(-1))).toEqual(["a3"]);
  home.tell({ kind: "reach", reach: "out" });
  expect(heard.at(-1)).toEqual({ kind: "reach", reach: "out" });

  stop();
  await close();
});

test("the workspaces and labels of both; a label both have is home's", async () => {
  const home = daemon("home", [], ["w1"]);
  const other = daemon("other", [], ["v1"]);
  const { merged, close } = await both(home.link, other.link);
  const heard: SpaceTold[] = [];
  const stop = merged.watchSpaces((told) => heard.push(told));
  await settle();

  const last = heard.findLast((told) => told.kind === "spaces");
  expect(last?.kind === "spaces" ? last.entries.map((one) => one.id) : []).toEqual(["w1", "v1"]);

  const label = (name: string, color: string) => JSON.parse(JSON.stringify({ name, color }));
  other.tellSpaces({ kind: "labels", labels: [label("ui", "red"), label("api", "blue")] });
  home.tellSpaces({ kind: "labels", labels: [label("ui", "green")] });
  expect(heard.at(-1)).toEqual({
    kind: "labels",
    labels: [label("ui", "green"), label("api", "blue")],
  });

  // each change goes on, and is kept: a whole list after it holds it
  other.tellSpaces({ kind: "space", entry: space("v2") });
  home.tellSpaces({ kind: "space-gone", id: "w1" });
  home.tellSpaces({ kind: "label", label: label("db", "gray") });
  other.tellSpaces({ kind: "label-gone", name: "api" });
  expect(heard.slice(-4).map((told) => told.kind)).toEqual([
    "space",
    "space-gone",
    "label",
    "label-gone",
  ]);
  other.tellSpaces({ kind: "labels", labels: [] });
  expect(heard.at(-1)).toEqual({
    kind: "labels",
    labels: [label("ui", "green"), label("db", "gray")],
  });
  home.tellSpaces({ kind: "spaces", entries: [] });
  const after = heard.at(-1);
  expect(after?.kind === "spaces" ? after.entries.map((one) => one.id) : []).toEqual(["v1", "v2"]);

  stop();
  await close();
});

test("the other out of reach: its workspaces and labels leave with its agents, and a call that names one goes home", async () => {
  // a normal Paseo switched off while the app runs (all-on-mission): its workspaces stayed in the list, and each call
  // for one failed with "Transport not connected"
  const home = daemon("home", ["a1"], ["w1"]);
  const other = daemon("other", ["b1"], ["v1"]);
  const { merged, close } = await both(home.link, other.link);
  const heard: SpaceTold[] = [];
  const stops = [merged.watch(() => undefined), merged.watchSpaces((told) => heard.push(told))];
  const label = (name: string) => JSON.parse(JSON.stringify({ name, color: "red" }));
  await settle();
  home.tellSpaces({ kind: "labels", labels: [label("ui")] });
  other.tellSpaces({ kind: "labels", labels: [label("api")] });

  other.tell({ kind: "reach", reach: "out" });
  const spaces = heard.findLast((told) => told.kind === "spaces");
  const labels = heard.findLast((told) => told.kind === "labels");
  expect(spaces?.kind === "spaces" ? spaces.entries.map((one) => one.id) : []).toEqual(["w1"]);
  expect(labels?.kind === "labels" ? labels.labels.map((one) => one.name) : []).toEqual(["ui"]);
  await merged.call("setWorkspaceTitle", ["v1", "two"]);
  expect([home.asked.length, other.asked.length]).toEqual([1, 0]);

  // back: its whole list brings them in again
  other.tellSpaces({ kind: "spaces", entries: [space("v1")] });
  const back = heard.at(-1);
  expect(back?.kind === "spaces" ? back.entries.map((one) => one.id) : []).toEqual(["w1", "v1"]);

  stops.forEach((stop) => stop());
  await close();
});

test("each call goes to the daemon that holds what it names; a host's and a new agent go home", async () => {
  const home = daemon("home", ["a1"], ["w1"]);
  const other = daemon("other", ["b1"], ["v1"], {
    listTerminals: { terminals: [{ id: "t9" }] },
    createTerminal: { terminal: { id: "t10" } },
  });
  const { merged, close } = await both(home.link, other.link);
  const stops = [merged.watch(() => undefined), merged.watchSpaces(() => undefined)];
  await settle();

  // an agent's: its daemon's
  await merged.send("b1", "hi");
  await merged.send("a1", "hi");
  expect(home.sent).toEqual(["a1: hi"]);
  expect(other.sent).toEqual(["b1: hi"]);
  await merged.timeline("b1", 10);
  await merged.timeline("b1", 10, undefined, undefined, "srv-h1");
  await merged.permit("b1", "r1", JSON.parse('{"behavior":"allow"}'));
  expect(other.permits).toEqual(['b1 r1 {"behavior":"allow"}']);
  merged.follow("b1", () => undefined)();

  // a workspace's, named in an object; a new agent is home's even in the other's workspace; a host's goes home
  await merged.call("listTerminals", ["/repo", null, { workspaceId: "v1" }]);
  await merged.call("createTerminal", ["/repo", "T", null, { workspaceId: "v1" }]);
  await merged.call("createAgent", [{ workspaceId: "v1" }]);
  await merged.call("archiveAgent", ["b1"]);
  await merged.call("archiveAgent", ["b1"], "srv-h1");
  await merged.call("listTerminals", ["/repo", null, { workspaceId: "w1" }]);

  // the other's terminals, as its calls listed and made them: their screens and keys go there
  merged.term("t9", () => undefined)();
  merged.input("t10", JSON.parse('{"type":"input","data":"x"}'));
  merged.term("t1", () => undefined)();
  merged.observe("observeTerminals", [{ workspaceId: "v1" }], () => undefined)();

  expect(other.asked).toEqual([
    "other timeline b1",
    'other listTerminals ["/repo",null,{"workspaceId":"v1"}]',
    'other createTerminal ["/repo","T",null,{"workspaceId":"v1"}]',
    'other archiveAgent ["b1"]',
    "other term t9",
    "other input t10",
  ]);
  expect(home.asked).toEqual([
    "home timeline b1",
    'home createAgent [{"workspaceId":"v1"}]',
    'home archiveAgent ["b1"]',
    'home listTerminals ["/repo",null,{"workspaceId":"w1"}]',
    "home term t1",
  ]);

  // the same disk; hosts are home's
  await expect(merged.file("/repo", "a.txt", 10)).rejects.toThrow("no file a.txt");
  await expect(merged.host("srv-h1")).rejects.toThrow("no host srv-h1");
  merged.watchHost("srv-h1", () => undefined)();

  stops.forEach((stop) => stop());
  await close();
});

test("the joined link names the daemon beside home by its server id; one daemon alone has none beside it", async () => {
  const home = daemon("home", ["a1"], []);
  const other = daemon("other", ["b1"], []);
  const { merged, close } = await both(
    { ...home.link, localId: () => "srv-home" },
    { ...other.link, localId: () => "srv-other" },
  );
  expect([merged.localId?.(), merged.besideId?.()]).toEqual(["srv-home", "srv-other"]);
  await close();

  const alone = await both(home.link, null);
  expect(alone.merged.besideId).toBeUndefined();
  await alone.close();
});
