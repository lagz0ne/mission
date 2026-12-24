import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { agents } from "@/paseo/chat";
import { homes } from "@/paseo/homes";
import { hostList, hostViews } from "@/paseo/hosts";
import { paseoLinks } from "@/paseo/links";
import { subagents } from "@/paseo/subagents";

// The human, 12-16: "the current mission doesn't handle all of the link meant to be opened by paseo, for example, link
// to open subagent view, or terminal view etc". Each link Paseo makes or opens (its paseo:// deep links, its web app's
// routes, and what an agent prints: a file path, a file: URL) has the Mission page that shows the same thing.

const origin = "https://mission.test";

/** Paseo's base64url, as its app writes a workspace id or a file path into a route. */
const b64 = (text: string) =>
  btoa(String.fromCodePoint(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const agent = (id: string, cwd: string, workspaceId: string) =>
  JSON.parse(
    JSON.stringify({
      id,
      title: id,
      status: "idle",
      provider: "claude",
      project: "mission",
      workspaceId,
      cwd,
      model: null,
      createdAt: "",
      updatedAt: "",
      attention: false,
      labels: {},
      asks: [],
    }),
  );

/** A tab that knows agents a1 and a2 here, a3 on the host "far", h1 only in that host's view, and a1's sub-agent s1. */
async function tab() {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  live
    .controller(agents)
    .set([
      agent("a1", "/repo/w1", "w1"),
      agent("a2", "/repo/w2", "w2"),
      agent("a3", "/home/other", "wrong"),
      agent("missing", "/home/other", "wrong"),
    ]);
  live.controller(homes).set({ a3: "far", h1: "far", missing: "far" });
  live.controller(hostViews).set({
    far: {
      state: "done",
      read: true,
      out: false,
      workspaces: [],
      agents: [agent("a3", "/far/w3", "w3"), agent("h1", "/far/w4", "w4")],
      error: "",
    },
  });
  live.controller(hostList).set(
    JSON.parse(
      JSON.stringify({
        state: "done",
        self: "here",
        hosts: [{ serverId: "far", registrationId: "r1", label: "far", status: "online" }],
        error: "",
      }),
    ),
  );
  live.controller(subagents).set({
    agent: "a1",
    id: "s1",
    callId: "toolu_s1",
    parent: "",
    provider: "claude",
    title: "Config hunt",
    description: "",
    subtitle: "",
    status: "running",
    cwd: "",
    createdAt: "",
    updatedAt: "",
  });

  const links = live.resolve(paseoLinks);
  return {
    place: (href: string, from = "a1", folder = "") => links.place(href, from, origin, folder),
    close: () => live.close(),
  };
}

test("an agent link opens its chat: here, on its host, or a sub-agent's panel over its lead's chat", async () => {
  const { place, close } = await tab();

  expect(place("paseo://h/srv1/agent/a2")).toEqual({ kind: "route", to: "/agents/a2" });
  expect(place("paseo://h/far/agent/x9")).toEqual({ kind: "route", to: "/hosts/far/a/x9" });

  // the web app's route, on Paseo's site or on Mission's own address
  expect(place("https://app.paseo.sh/h/srv1/agent/a2")).toEqual({
    kind: "route",
    to: "/agents/a2",
  });

  expect(place("/h/srv1/agent/a2")).toEqual({ kind: "route", to: "/agents/a2" });
  // an id the chat knows as its sub-agent: the panel over this chat; from another chat, over its lead's
  expect(place("paseo://h/srv1/agent/s1")).toEqual({
    kind: "subagent",
    agent: "a1",
    id: "s1",
    to: "/agents/a1",
  });

  expect(place("paseo://h/srv1/agent/s1", "a2")).toEqual({
    kind: "subagent",
    agent: "a1",
    id: "s1",
    to: "/agents/a1",
  });

  // an agent Mission does not list yet: its chat, which reads it from the daemon
  expect(place("paseo://h/srv1/agent/a9")).toEqual({ kind: "route", to: "/agents/a9" });

  await close();
});

test("workspace links keep their server before the host list arrives", async () => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const links = live.resolve(paseoLinks);
  const place = (open: string) =>
    links.place(`paseo://h/unseen/workspace/w1${open}`, "a1", origin, "");

  expect(place("?open=terminal:t1")).toEqual({
    kind: "route",
    to: "/terminals/t1?space=w1&host=unseen",
  });
  expect(place("")).toEqual({ kind: "route", to: "/workspaces/w1/files?host=unseen" });
  expect(place(`?open=file:${b64("src/a.ts")}`)).toEqual({
    kind: "route",
    to: "/workspaces/w1/file?path=src%2Fa.ts&host=unseen",
  });

  await live.close();
});

test("a workspace link opens its files, or what its open= names: a terminal, an agent, a file", async () => {
  const { place, close } = await tab();

  expect(place("paseo://h/srv1/workspace/w1")).toEqual({
    kind: "route",
    to: "/workspaces/w1/files?host=srv1",
  });
  expect(place("paseo://h/far/workspace/w3")).toEqual({
    kind: "route",
    to: "/workspaces/w3/files?host=far",
  });

  expect(place("https://app.paseo.sh/h/srv1/workspace/w1?open=terminal%3At1")).toEqual({
    kind: "route",
    to: "/terminals/t1?space=w1&host=srv1",
  });

  expect(place("/h/srv1/workspace/w1?open=agent:a2")).toEqual({ kind: "route", to: "/agents/a2" });
  expect(place("/h/srv1/workspace/w1?open=agent:s1")).toEqual({
    kind: "subagent",
    agent: "a1",
    id: "s1",
    to: "/agents/a1",
  });

  expect(place(`/h/srv1/workspace/b64_${b64("/repo/w 2")}?open=file:${b64("src/a.ts")}`)).toEqual({
    kind: "route",
    to: "/workspaces/%2Frepo%2Fw%202/file?path=src%2Fa.ts&host=srv1",
  });

  // a draft or a setup tab: Mission has neither; the workspace's files
  expect(place("/h/srv1/workspace/w1?open=draft:d1")).toEqual({
    kind: "route",
    to: "/workspaces/w1/files?host=srv1",
  });

  // a terminal on another host: its page, through that host (the route and bridge.term take a host)
  expect(place("/h/far/workspace/w3?open=terminal:t1")).toEqual({
    kind: "route",
    to: "/terminals/t1?space=w3&host=far",
  });

  await close();
});

test("Paseo's other places open Mission's own, and one Mission lacks says so", async () => {
  const { place, close } = await tab();

  expect(place("paseo://h/srv1")).toEqual({ kind: "route", to: "/agents" });
  expect(place("paseo://h/far")).toEqual({ kind: "route", to: "/hosts/far" });

  expect(place("paseo://h/srv1/sessions")).toEqual({ kind: "route", to: "/agents" });
  expect(place("paseo://settings/appearance")).toEqual({ kind: "route", to: "/settings" });

  expect(place("/settings/hosts/far")).toEqual({ kind: "route", to: "/hosts/far" });
  expect(place("paseo://sessions")).toEqual({ kind: "route", to: "/agents" });

  expect(place("paseo://new")).toEqual({ kind: "route", to: "/agents" });
  expect(place("paseo://open-project")).toEqual({ kind: "route", to: "/workspaces" });

  expect(place("paseo://pair#offer=abc")).toEqual({ kind: "route", to: "/settings" });
  expect(place("https://app.paseo.sh/#offer=abc")).toEqual({ kind: "route", to: "/settings" });

  expect(place("/h/srv1/plugin/p1/s1")).toEqual({ kind: "route", to: "/plugins/p1/s1" });
  expect(place("paseo://schedules")).toEqual({
    kind: "none",
    note: "Mission has no schedules screen",
  });

  expect(place("paseo://app/index.html")).toEqual({
    kind: "none",
    note: "a link inside Paseo's desktop app",
  });

  await close();
});

test("a file an agent names opens beside its chat, at its line; one outside it says so", async () => {
  const { place, close } = await tab();

  // p-file-hash: its own page (a new tab, a chat with no panel) is at its line too
  const file = (line: number) => ({
    kind: "file",
    agent: "a1",
    space: "w1",
    host: "",
    path: "src/a.ts",
    line,
    to: `/workspaces/w1/file?path=src%2Fa.ts${line ? `&line=${line}` : ""}`,
  });
  expect(place("file:///repo/w1/src/a.ts")).toEqual(file(0));

  expect(place("/repo/w1/src/a.ts:12")).toEqual(file(12));
  expect(place("src/a.ts#L12-L20")).toEqual(file(12));

  expect(place("./src/a.ts")).toEqual(file(0));
  expect(place("src/a.ts:3:7")).toEqual(file(3));

  // No workspace on that host yet, even if Home has this id.
  expect(place("src/a.ts", "missing")).toEqual({
    kind: "none",
    note: "no workspace to open it in",
  });

  // an agent on another host: its host goes with the file
  expect(place("src/a.ts", "a3")).toEqual({
    kind: "file",
    agent: "a3",
    space: "w3",
    host: "far",
    path: "src/a.ts",
    line: 0,
    to: "/workspaces/w3/file?path=src%2Fa.ts&host=far",
  });

  expect(place("/etc/hosts")).toEqual({ kind: "none", note: "outside this agent's workspace" });
  expect(place("src/a.ts", "")).toEqual({ kind: "none", note: "no workspace to open it in" });

  await close();
});

test("Mission's own pages stay in the tab, and the rest of the web is the browser's", async () => {
  const { place, close } = await tab();

  expect(place("https://mission.test/agents/a2")).toEqual({ kind: "route", to: "/agents/a2" });
  expect(place("/terminals/t1?space=w1")).toEqual({ kind: "route", to: "/terminals/t1?space=w1" });
  // a terminal page said by an agent on another host, with no host: that agent's host; one with a host keeps it
  expect(place("/terminals/t1?space=w3", "a3")).toEqual({
    kind: "route",
    to: "/terminals/t1?space=w3&host=far",
  });
  expect(place("/terminals/t1?space=w3&host=other", "a3")).toEqual({
    kind: "route",
    to: "/terminals/t1?space=w3&host=other",
  });
  for (const path of ["file?path=src%2Fa.ts", "files?path=src"]) {
    const href = "/workspaces/w1/" + path;
    expect(place(href, "a3")).toEqual({ kind: "route", to: href + "&host=far" });
    expect(place(href, "a1")).toEqual({ kind: "route", to: href });
    expect(place(href + "&host=other", "a3")).toEqual({ kind: "route", to: href + "&host=other" });
  }
  expect(place("/terminals/t1", "a3")).toEqual({ kind: "route", to: "/terminals/t1?host=far" });

  expect(place("https://example.com/x")).toEqual({ kind: "web" });
  expect(place("mailto:someone@example.com")).toEqual({ kind: "web" });

  expect(place("#user-content-fn-1")).toEqual({ kind: "web" });
  await close();
});

test("a file path never climbs out of its agent's folder, after any decode", async () => {
  const { place, close } = await tab();
  const outside = { kind: "none", note: "outside this agent's workspace" };
  expect(place("src/../../etc/passwd")).toEqual(outside);

  expect(place("file:///repo/w1/..%2F..%2Fetc%2Fpasswd")).toEqual(outside);

  expect(place("/repo/w1//etc/passwd")).toEqual(outside);

  expect(place("/repo/w1/src/..")).toEqual(outside);

  expect(place(`/h/srv1/workspace/w1?open=file:${b64("../secret")}`)).toEqual(outside);

  expect(place(`/h/srv1/workspace/w1?open=file:${b64("/etc/passwd")}`)).toEqual(outside);

  // a path that starts "//" is another site's address: the browser's
  expect(place("//etc/passwd")).toEqual({ kind: "web" });

  await close();
});

test("a path that is another site's address is never a route", async () => {
  const { place, close } = await tab();
  expect(place("/.//evil.com/x")).toEqual({ kind: "web" });

  expect(place("https://mission.test//evil.com/x")).toEqual({ kind: "web" });

  await close();
});

test("an open= or an agent named as an object's own key maps as any unknown one", async () => {
  const { place, close } = await tab();
  const files = { kind: "route", to: "/workspaces/w1/files?host=srv1" };
  for (const open of ["constructor:x", "toString:x", "__proto__:x", "hasOwnProperty:x"]) {
    expect(place(`/h/srv1/workspace/w1?open=${open}`)).toEqual(files);
  }

  expect(place("paseo://h/srv1/agent/constructor")).toEqual({
    kind: "route",
    to: "/agents/constructor",
  });

  expect(place("src/a.ts", "constructor")).toEqual({
    kind: "none",
    note: "no workspace to open it in",
  });

  await close();
});

test("a path of digits reads back as its text: quoted, as the router writes it", async () => {
  const { place, close } = await tab();
  expect(place("src/123")).toMatchObject({
    path: "src/123",
    to: "/workspaces/w1/file?path=src%2F123",
  });

  expect(place("123")).toMatchObject({ path: "123", to: "/workspaces/w1/file?path=%22123%22" });

  await close();
});

test("p-file-hash: a file: URL or Mission's own address keeps its #L line", async () => {
  const { place, close } = await tab();
  const file = (line: number) => ({
    kind: "file",
    agent: "a1",
    space: "w1",
    host: "",
    path: "src/a.ts",
    line,
    to: `/workspaces/w1/file?path=src%2Fa.ts${line ? `&line=${line}` : ""}`,
  });

  expect(place("file:///repo/w1/src/a.ts#L12")).toEqual(file(12));
  expect(place("src/a.ts:12")).toMatchObject({ to: "/workspaces/w1/file?path=src%2Fa.ts&line=12" });
  expect(place("https://mission.test/repo/w1/src/a.ts#L12-L20")).toEqual(file(12));

  // a hash that names no line is no part of the file
  expect(place("file:///repo/w1/src/a.ts#top")).toEqual(file(0));

  await close();
});

test("b-host-file-link: a file link in a host agent's chat opens the host's file", async () => {
  const { place, close } = await tab();

  expect(place("src/a.ts#L3", "h1")).toEqual({
    kind: "file",
    agent: "h1",
    space: "w4",
    host: "far",
    path: "src/a.ts",
    line: 3,
    to: "/workspaces/w4/file?path=src%2Fa.ts&host=far&line=3",
  });
  expect(place("/far/w4/src/a.ts:7", "h1")).toMatchObject({
    host: "far",
    path: "src/a.ts",
    line: 7,
  });

  await close();
});

test("b-name-colon: a bare name and its line is a file, and real schemes stay links", async () => {
  const { place, close } = await tab();

  expect(place("Makefile:12")).toMatchObject({ kind: "file", path: "Makefile", line: 12 });
  expect(place("README:3")).toMatchObject({ kind: "file", path: "README", line: 3 });
  expect(place("Makefile:12:3")).toMatchObject({ kind: "file", path: "Makefile", line: 12 });
  expect(place("Makefile:12-20")).toMatchObject({ kind: "file", path: "Makefile", line: 12 });

  expect(place("mailto:someone@example.com")).toEqual({ kind: "web" });
  expect(place("tel:5551234")).toEqual({ kind: "web" });
  expect(place("https://example.com/x")).toEqual({ kind: "web" });
  expect(place("paseo://sessions")).toEqual({ kind: "route", to: "/agents" });
  expect(place("file:///repo/w1/Makefile")).toMatchObject({ kind: "file", path: "Makefile" });

  await close();
});

test("b-subagent-cwd: a sub-agent's file link starts from its own folder", async () => {
  const { place, close } = await tab();
  const folder = "/repo/w1/.claude/worktrees/s1";
  const inSub = {
    kind: "file",
    agent: "a1",
    space: "w1",
    host: "",
    path: ".claude/worktrees/s1/src/a.ts",
    line: 5,
    to: "/workspaces/w1/file?path=.claude%2Fworktrees%2Fs1%2Fsrc%2Fa.ts&line=5",
  };

  expect(place("src/a.ts:5", "a1", folder)).toEqual(inSub);
  expect(place("./src/a.ts#L5", "a1", `${folder}/`)).toEqual(inSub);
  expect(place(`${folder}/src/a.ts:5`, "a1", folder)).toEqual(inSub);

  // an absolute path in the lead's folder stays the lead's
  expect(place("/repo/w1/src/b.ts", "a1", folder)).toMatchObject({ path: "src/b.ts" });

  // never out of the lead's workspace
  const outside = { kind: "none", note: "outside this agent's workspace" };
  expect(place("../../../etc/passwd", "a1", folder)).toEqual(outside);
  expect(place("src/a.ts", "a1", "/elsewhere/s1")).toEqual(outside);

  await close();
});

test("b-name-colon: a host and port or a chat scheme with digits is no file", async () => {
  const { place, close } = await tab();

  for (const href of ["localhost:3000", "irc:6667", "ircs:6697", "xmpp:123"]) {
    expect(place(href)).toEqual({ kind: "web" });
  }
  // a name that only starts like one is still a file
  expect(place("localhosts:3")).toMatchObject({ kind: "file", path: "localhosts", line: 3 });

  await close();
});
