import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope, transport } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { routes } from "~/components/requests/index.server";

import { board } from "@/board";
import { order } from "@/board/order";
import { firstData, firstPage, screenPaths, screens } from "@/first.server";
import { gate } from "@/gate.server";
import type { Link } from "@/paseo/bridge.server";
import { agents, workspaces } from "@/paseo/contract";

import { fakeLink, serverSide } from "./browser/paseo-side";

// The daemon's shapes, as JSON: a title that would end the page's script if it went in as it is.
const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: </script><b>",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      requiresAttention: false,
      labels: {},
    },
    project: { projectName: "mission" },
  }),
);

const page = JSON.parse(
  JSON.stringify({
    entries: [{ seqStart: 10, timestamp: "t10", item: { type: "user_message", text: "Hi" } }],
    endCursor: { epoch: "e1", seq: 10 },
  }),
);

/** A workspace a mission's lead works in, as the daemon lists it. */
const space = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectId: "p1",
    projectDisplayName: "mission",
    projectRootPath: "/repo",
    workspaceDirectory: "/repo/m-system",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "m-system",
    title: "m: mission/system",
    status: "idle",
    // a branch that would end the page's script, or be read as a replace pattern ($'), if it went in as it is
    branch: "m-x$'</script>",
    createdAt: "2026-12-13T08:00:00Z",
    updatedAt: "2026-12-13T09:00:00Z",
    metadata: { mission: { key: "mission/system" } },
  }),
);

const shell = '<!doctype html><html><body><div id="app"></div></body></html>';

/** The first data in a page the op answered: the JSON in its script tag, and the page as text. */
async function read(reply: Response) {
  const html = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await reply.arrayBuffer())));
  const json = /<script id="first" type="application\/json">(.*)<\/script><\/body>/.exec(html)?.[1];
  return { html, first: JSON.parse(json ?? "null") };
}

/** The browser's request for a screen. */
const asked = (cookie = "") => [
  transport.request(new Request("https://mission.test/", { headers: { cookie } })),
];

async function server(timeline: Link["timeline"], password: string | null = null, down = false) {
  const file = (await mkdtemp(tmpdir() + "/mission-first-")) + "/app-password";
  if (password !== null) await Bun.write(file, password + "\n");

  const side = serverSide(fakeLink([entry], down, { timeline }, [space]).link);
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      ...side.capsules,
      board.live({ serve: true }),
      firstData({ shell }),
      gate({ env: password === null ? {} : { NODE_ENV: "production", APP_PASSWORD_FILE: file } }),
      routes({ stop: new AbortController().signal, table: screens }),
    ],
    presets: side.presets,
  }).ready;
  // Paseo out of reach: nothing read, nothing to wait for
  if (down) return scope;

  await expect.poll(() => scope.resolve(agents.where({})).get().length).toBe(1);
  await expect.poll(() => scope.resolve(workspaces.where({})).get().length).toBe(1);
  return scope;
}

test("a chat's page carries the agents, the workspaces, the reach and the chat's newest items, its script safe", async () => {
  const scope = await server(async () => page);

  const reply = await scope.run(firstPage, { input: { agent: "a1" }, tags: asked() });
  const { html, first } = await read(reply);

  expect(reply.headers.get("cache-control")).toBe("no-store");
  expect(html).not.toContain("</script><b>");
  expect(html).not.toContain("m-x$'</script>");
  expect(first).toMatchObject({
    missions: [],
    agents: [{ id: "a1", title: "m: </script><b>" }],
    // no linked host here: no far lead
    farLeads: [],
    // and no linked host's reach
    farReach: {},
    // the brief draws its workspace with its road, before the socket opens
    workspaces: [{ id: "w1", mission: "mission/system", branch: "m-x$'</script>" }],
    reach: "on",
    chat: { agent: "a1", page: { entries: [{ seqStart: 10 }] } },
  });
  // no order kept yet: none, so the tab reads it from the socket and not as an empty one
  expect(first).not.toHaveProperty("order");
  await scope.close();
});

test("the page carries the menu's order the server keeps, so the menu draws its rows in their places", async () => {
  const scope = await server(async () => page);
  const kept = {
    projects: ["beta", "alpha"],
    missions: { alpha: ["a2", "a1"], beta: ["</script>"] },
  };
  scope.controller(order).set(kept);

  const { html, first } = await read(await scope.run(firstPage, { input: {}, tags: asked() }));

  expect(html).not.toContain('["</script>"]');
  expect(first.order).toEqual(kept);
  await scope.close();
});

test("a chat's text with $' and $` in it goes in as it is, not as the page around it", async () => {
  // String.replace expands $' and $` in a string it is given: the page after or before </body> (live 1353).
  const text = "grep -c '^X=https://a.test$' /etc/f; echo $` $& $$";
  const said = JSON.parse(
    JSON.stringify({
      entries: [{ seqStart: 11, timestamp: "t11", item: { type: "user_message", text } }],
      endCursor: { epoch: "e1", seq: 11 },
    }),
  );
  const scope = await server(async () => said);

  const { first } = await read(
    await scope.run(firstPage, { input: { agent: "a1" }, tags: asked() }),
  );

  expect(first).toMatchObject({ chat: { agent: "a1", page: { entries: [{ item: { text } }] } } });
  await scope.close();
});

test("a page with no chat, or a chat the daemon cannot read, carries no chat", async () => {
  const scope = await server(() => Promise.reject(new Error("no timeline")));

  const board = await read(await scope.run(firstPage, { input: {}, tags: asked() }));
  const chat = await read(await scope.run(firstPage, { input: { agent: "a1" }, tags: asked() }));

  expect(board.first).toMatchObject({ agents: [{ id: "a1" }], reach: "on" });
  expect(board.first.chat).toBeUndefined();
  expect(chat.first.chat).toBeUndefined();
  await scope.close();
});

test("behind the gate, a screen with no session goes to the sign-in page and carries nothing", async () => {
  const scope = await server(async () => page, "pw");

  const reply = await scope.run(firstPage, { input: { agent: "a1" }, tags: asked("mission=1.x") });
  expect(reply.status).toBe(303);
  expect(reply.headers.get("location")).toBe("/login");
  expect(await reply.text()).toBe("");
  await scope.close();
});

test("with Paseo out of reach the page carries no workspaces: the tab reads them from the socket, not as none", async () => {
  const scope = await server(async () => page, null, true);

  const { first } = await read(await scope.run(firstPage, { input: {}, tags: asked() }));

  expect(first.reach).not.toBe("on");
  expect(first).not.toHaveProperty("workspaces");
  await scope.close();
});

test("the Archived page is no chat: the server reads no timeline for an agent named archived", async () => {
  const asked: string[] = [];
  const scope = await server(async (agent) => {
    asked.push(agent);
    return page;
  });
  const fetch = scope.resolve(routes).fetch;

  const archived = await fetch(new Request("https://mission.test/agents/archived"), scope);
  const chat = await fetch(new Request("https://mission.test/agents/a1"), scope);
  if (!archived || !chat) throw new Error("a screen did not answer");

  const board = (await read(archived)).first;
  expect(board).toMatchObject({ agents: [{ id: "a1" }], reach: "on" });
  expect(board.chat).toBeUndefined();
  expect((await read(chat)).first).toMatchObject({ chat: { agent: "a1" } });
  expect(asked).toEqual(["a1"]);
  await scope.close();
});

test("a direct terminal link, cold, gets the first page: the frame draws before the socket opens (b-term-start)", async () => {
  const scope = await server(async () => page);
  const fetch = scope.resolve(routes).fetch;

  // the paths Bun serves the first page on, kept by hand beside the table
  expect(screenPaths).toEqual(
    expect.arrayContaining(["/terminals", "/terminals/:terminal", "/workspaces/:space/terminals"]),
  );
  for (const path of ["/terminals", "/terminals/t1", "/workspaces/w1/terminals"]) {
    const reply = await fetch(new Request(`https://mission.test${path}`), scope);
    if (!reply) throw new Error(`no first page for ${path}`);
    const { first } = await read(reply);
    expect(first, path).toMatchObject({ agents: [{ id: "a1" }], reach: "on" });
    expect(first.chat, path).toBeUndefined();
  }
  await scope.close();
});

test("a direct link to workspaces, files, chats or a host, cold, gets the first page (b-first-rest)", async () => {
  const scope = await server(async () => page);
  const fetch = scope.resolve(routes).fetch;

  // the paths Bun serves the first page on, kept by hand beside the table
  expect(screenPaths).toEqual(
    expect.arrayContaining([
      "/workspaces",
      "/workspaces/:space/files",
      "/workspaces/:space/file",
      "/chats",
      "/chats/:agent",
      "/hosts/:server",
    ]),
  );

  const paths = [
    "/workspaces",
    "/workspaces/w1/files",
    "/workspaces/w1/file",
    "/chats",
    "/hosts/h1",
  ];
  for (const path of paths) {
    const reply = await fetch(new Request(`https://mission.test${path}`), scope);
    if (!reply) throw new Error(`no first page for ${path}`);

    const { first } = await read(reply);
    expect(first, path).toMatchObject({ agents: [{ id: "a1" }], reach: "on" });
    expect(first.chat, path).toBeUndefined();
  }

  // a file opened full keeps its chat in its query, for the way back: the page reads no chat for it
  const file = await fetch(
    new Request("https://mission.test/workspaces/w1/file?path=a.ts&back=/agents/a1&agent=a1"),
    scope,
  );
  if (!file) throw new Error("no first page for a file opened full");
  expect((await read(file)).first.chat).toBeUndefined();

  // a chat on no mission carries its newest items too, as an agent's chat does
  const chat = await fetch(new Request("https://mission.test/chats/a1"), scope);
  if (!chat) throw new Error("no first page for /chats/a1");
  expect((await read(chat)).first).toMatchObject({ chat: { agent: "a1" } });
  await scope.close();
});

test("a reload of Engines, or of the old Accounts link, gets the first page", () => {
  expect(screenPaths).toEqual(
    expect.arrayContaining([
      "/engines",
      "/accounts",
      "/accounts/:login",
      "/harnesses",
      "/harnesses/:id",
    ]),
  );
  expect([
    screens["GET /engines"],
    screens["GET /accounts"],
    screens["GET /accounts/{login}"],
    screens["GET /harnesses"],
    screens["GET /harnesses/{id}"],
  ]).toEqual([firstPage, firstPage, firstPage, firstPage, firstPage]);
});

test("an old queue bookmark reaches the client router", () => {
  expect(screenPaths).toContain("/queue");
  expect(screens["GET /queue"]).toBe(firstPage);
});
