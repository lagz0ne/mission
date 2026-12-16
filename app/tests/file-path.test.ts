import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vite-plus/test";

import { Markdown } from "@/components/markdown";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { paseoLinks } from "@/paseo/links";

import { fakeLink, joined } from "./browser/paseo-side";

// A Fable review (12-16): the server took any path for a workspace's file or folder, such as ../../etc/passwd, and
// handed it to the daemon. A path that leaves the workspace is refused before the daemon sees it; one inside still
// reads, as a path from the workspace's folder. And the review's leftovers: a picture's bad %-escape, an agent's
// folder with a trailing slash, and a query string (?x) after a file's name.

const outside = { kind: "failed", error: "outside the workspace" };

/** A server whose daemon has one workspace, /srv/site, reads any file and lists any folder; `asked` gets each path. */
async function server() {
  const asked: string[] = [];

  const fake = fakeLink([], false, {
    file: async (dir, path) => {
      asked.push(`file ${dir} ${path}`);
      return { kind: "text", mime: "text/plain", size: 2, bytes: new TextEncoder().encode("ok") };
    },
    call: async (method, args) => {
      if (method === "fetchWorkspaces") return { entries: [{ workspaceDirectory: "/srv/site" }] };
      asked.push(`${method} ${args.join(" ")}`);
      return { entries: [] };
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });

  const read = (dir: string, path: string) =>
    live.run(bridge.api["file.read"], { input: { dir, path } });
  const list = (dir: string, path: string) =>
    live.run(bridge.api["daemon.call"], { input: { method: "listDirectory", args: [dir, path] } });
  return { asked, read, list, close: () => live.close() };
}

test("a file path that leaves the workspace is refused; the daemon never sees it", async () => {
  const { asked, read, close } = await server();

  expect(await read("/srv/site", "../../etc/passwd")).toEqual(outside);
  expect(await read("/srv/site", "src/../../site-b/a.ts")).toEqual(outside);
  expect(await read("/srv/site", "/etc/passwd")).toEqual(outside);
  // a folder whose name starts the same is another folder
  expect(await read("/srv/site", "/srv/site-b/a.ts")).toEqual(outside);
  // the tab names the folder too: the root, no folder, a relative one or one that climbs is no workspace
  expect(await read("/", "etc/passwd")).toEqual(outside);
  expect(await read("", "/etc/passwd")).toEqual(outside);
  expect(await read(".", "/etc/passwd")).toEqual(outside);
  expect(await read("/x/..", "/etc/passwd")).toEqual(outside);
  expect(await read("/srv/site/..", "x")).toEqual(outside);
  expect(asked).toEqual([]);

  await close();
});

test("a file path inside the workspace still reads, as a path from its folder", async () => {
  const { asked, read, close } = await server();

  const text = { kind: "text", text: "ok", size: 2 };
  expect(await read("/srv/site", "src/a.ts")).toEqual(text);
  expect(await read("/srv/site", "./src/x/../a.ts")).toEqual(text);
  expect(await read("/srv/site", "/srv/site/src/a.ts")).toEqual(text);
  // a workspace folder with a trailing slash is the same folder
  expect(await read("/srv/site/", "/srv/site/src/a.ts")).toEqual(text);
  expect(asked).toEqual([
    "file /srv/site src/a.ts",
    "file /srv/site src/a.ts",
    "file /srv/site src/a.ts",
    "file /srv/site/ src/a.ts",
  ]);

  await close();
});

test("a folder listed through the daemon call stays inside the workspace too", async () => {
  const { asked, list, close } = await server();

  expect(await list("/srv/site", "../..")).toEqual(outside);
  expect(await list("/srv/site", "/etc")).toEqual(outside);
  expect(await list("/", "etc")).toEqual(outside);
  expect(await list("//", "etc")).toEqual(outside);
  expect(await list("/srv/site", "src")).toEqual({ kind: "done", value: { entries: [] } });
  expect(await list("/srv/site", ".")).toEqual({ kind: "done", value: { entries: [] } });
  expect(asked).toEqual(["listDirectory /srv/site src", "listDirectory /srv/site ."]);

  await close();
});

test("a picture whose path has a bad %-escape draws as no picture; the chat still draws", () => {
  const html = renderToString(
    createElement(Markdown, {
      children: "![shot](file:///x/paseo-attachments/%E0%A4%A.png) after",
    }),
  );
  expect(html).toContain("after");
});

test("a file an agent names: its folder with a trailing slash, or a query string after its name", async () => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  live.controller(agents).set([
    JSON.parse(
      JSON.stringify({
        id: "a1",
        title: "a1",
        status: "idle",
        provider: "claude",
        project: "mission",
        workspaceId: "w1",
        cwd: "/repo/w1/",
        model: null,
        createdAt: "",
        updatedAt: "",
        attention: false,
        labels: {},
        asks: [],
      }),
    ),
  ]);
  const links = live.resolve(paseoLinks);
  const place = (href: string) => links.place(href, "a1", "https://mission.test");

  // a file link opens beside the chat (p-file-link); its full page is the same route as before
  const file = { to: "/workspaces/w1/file?path=src%2Fa.ts" };
  expect(place("/repo/w1/src/a.ts")).toMatchObject(file);
  expect(place("file:///repo/w1/src/a.ts")).toMatchObject(file);
  expect(place("src/a.ts?x")).toMatchObject(file);
  expect(place("/repo/w1/src/a.ts?x#L3")).toMatchObject({ ...file, line: 3, to: `${file.to}&line=3` });
  // an encoded "?" is part of the name, not a query
  expect(place("docs/faq%3F.md")).toMatchObject({ to: "/workspaces/w1/file?path=docs%2Ffaq%3F.md" });
  expect(place("file:///repo/w1/docs/faq%3F.md?x")).toMatchObject({
    to: "/workspaces/w1/file?path=docs%2Ffaq%3F.md",
  });

  await live.close();
});
