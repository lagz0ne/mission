import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { folders, readFolder, readShown } from "@/paseo/files";
import { FileScreen, FilesScreen } from "@/paseo/files-screen";
import { readHost } from "@/paseo/hosts";

import { fakeLink, joining } from "./paseo-side";

import "@/style.css";

// A workspace's files: its folder lists folders first, then files; a folder opens in the list, a file whole with its
// text; a picture, a long file or one not read says so. Paseo lists and reads them; only the daemon link is fake.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const space = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectDisplayName: "site",
    name: "site",
    title: "Site",
    workspaceKind: "directory",
    workspaceDirectory: "/srv/site",
    projectRootPath: "/srv/site",
    status: "idle",
    labels: [],
    metadata: {},
    createdAt: "2026-12-14T08:00:00Z",
    updatedAt: "2026-12-14T09:00:00Z",
  }),
);

/** What each folder holds, by its path, as Paseo lists it. */
const tree: Record<string, object[]> = {
  ".": [
    { name: "README.md", path: "README.md", kind: "file", size: 12, modifiedAt: "t" },
    { name: "src", path: "src", kind: "directory", size: 4096, modifiedAt: "t" },
    { name: "logo.png", path: "logo.png", kind: "file", size: 2048, modifiedAt: "t" },
    { name: "big.log", path: "big.log", kind: "file", size: 900000, modifiedAt: "t" },
  ],
  src: [{ name: "main.ts", path: "src/main.ts", kind: "file", size: 20, modifiedAt: "t" }],
};

const text = (value: string) => new TextEncoder().encode(value);

const setUp = async (start: string) => {
  const asked: string[] = [];
  // a list held: its read waits till the test lets it go
  const held = { down: false, list: Promise.resolve() };
  const fake = fakeLink(
    [],
    false,
    {
      call: async (method, args, server) => {
        asked.push(`${method} ${JSON.stringify(args)}${server ? ` on ${server}` : ""}`);
        if (held.down) throw new Error("host offline");
        const [, path] = args;
        if (path === "gone") throw new Error("ENOENT: no such folder");
        if (path === "odd") return { entries: "none" };

        await held.list;
        return { path, entries: tree[String(path)] ?? [] };
      },
      file: async (dir, path, most, server) => {
        asked.push(`file ${dir} ${path} ${most}${server ? ` on ${server}` : ""}`);
        if (held.down) throw new Error("host offline");
        const files: Record<
          string,
          { kind: string; mime: string; size: number; bytes: Uint8Array }
        > = {
          "README.md": { kind: "text", mime: "text/plain", size: 12, bytes: text("# Site\nHello") },
          "src/main.ts": {
            kind: "text",
            mime: "text/plain",
            size: 20,
            bytes: text("export const a = 1;\n"),
          },
          "logo.png": { kind: "image", mime: "image/png", size: 2048, bytes: new Uint8Array(2048) },
          "big.log": {
            kind: "text",
            mime: "text/plain",
            size: 900000,
            bytes: new Uint8Array(most),
          },
        };
        const one = files[path];
        if (!one) throw new Error(`ENOENT: no such file ${path}`);

        return one;
      },
      // a host with one workspace of its own
      host: async () => ({
        spaces: [{ ...space, id: "rw1", title: "Box", workspaceDirectory: "/box/site" }],
        entries: [],
      }),
    },
    [space],
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const { live, server } = await joining(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const element = document.createElement("div");
  document.body.append(element);
  const pathSearch = (search: Record<string, unknown>) => ({
    path: typeof search.path === "string" ? search.path : "",
    host: typeof search.host === "string" ? search.host : "",
  });
  const root = createRootRoute();
  const filesPage = createRoute({
    getParentRoute: () => root,
    path: "/workspaces/$space/files",
    validateSearch: pathSearch,
    component: () => <FilesScreen {...filesPage.useParams()} {...filesPage.useSearch()} />,
  });
  const filePage = createRoute({
    getParentRoute: () => root,
    path: "/workspaces/$space/file",
    validateSearch: pathSearch,
    component: () => <FileScreen {...filePage.useParams()} {...filePage.useSearch()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([filesPage, filePage]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = createRoot(element);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return {
    asked,
    held,
    server,
    live,
    element,
    router,
    close: async () => {
      await act(async () => view.unmount());
      element.remove();
      await live.close();
    },
  };
};

const names = (element: HTMLElement) =>
  [...element.querySelectorAll("[data-entry]")].map((one) => one.getAttribute("data-entry"));

const opens = async (element: HTMLElement, entry: string) =>
  userEvent.click(element.querySelector(`[data-entry='${entry}'] a`) ?? element);

test("a workspace's folder: folders first; a folder opens in the list, a file whole with its text", async () => {
  const { asked, held, element, router, close } = await setUp("/workspaces/w1/files");

  await expect.poll(() => names(element)).toEqual(["src", "big.log", "logo.png", "README.md"]);
  expect(asked).toContain('listDirectory ["/srv/site","."]');
  expect(element.querySelector("[data-entry='README.md']")?.textContent).toBe("README.md12 B");

  await opens(element, "src");
  await expect.poll(() => names(element)).toEqual(["src/main.ts"]);
  expect(router.state.location.search).toEqual({ path: "src", host: "" });
  expect(element.textContent).toContain("Site/src");

  // a file whole: its text, under the folders on its way, each a link back
  await opens(element, "src/main.ts");
  // each line its own row (b-file-view: its number in a gutter, out of the text)
  await expect
    .poll(() => [...element.querySelectorAll("[data-line]")].map((one) => one.textContent))
    .toEqual(["export const a = 1;", ""]);
  expect(element.textContent).toContain("Site/src/main.ts");
  // back to a folder read before: its list shows at once while it is read again, nothing grows when the read lands
  let go = (): void => undefined;
  held.list = new Promise((done) => {
    go = () => done();
  });
  const reads = asked.length;
  await userEvent.click(
    [...element.querySelectorAll("h1 a")].find((one) => one.textContent === "src") ?? element,
  );
  await expect.poll(() => asked.slice(reads)).toContain('listDirectory ["/srv/site","src"]');
  expect(names(element)).toEqual(["src/main.ts"]);
  expect(element.querySelector("[data-files] [data-slot=spinner]")).toBeNull();
  go();
  held.list = Promise.resolve();

  // a folder with nothing in it says so
  await router.navigate({
    to: "/workspaces/$space/files",
    params: { space: "w1" },
    search: { path: "docs", host: "" },
  });
  await expect
    .poll(() => element.querySelector("[data-files] p")?.textContent)
    .toBe("This folder is empty.");

  // a picture, and a file too long: each says what it is
  await router.navigate({
    to: "/workspaces/$space/file",
    params: { space: "w1" },
    search: { path: "logo.png", host: "" },
  });
  await expect
    .poll(() => element.querySelector("[data-file] p")?.textContent)
    .toBe("A image/png file of 2 KB: not shown here.");
  await router.navigate({
    to: "/workspaces/$space/file",
    params: { space: "w1" },
    search: { path: "big.log", host: "" },
  });
  await expect
    .poll(() => element.querySelector("[data-file] p")?.textContent)
    .toBe("879 KB: too long to show here.");
  expect(asked).toContain("file /srv/site big.log 262144");

  await close();
});

test("a folder or a file not read says why", async () => {
  const { element, router, close } = await setUp("/workspaces/w1/files?path=gone");

  await expect
    .poll(() => element.querySelector("[role=alert]")?.textContent)
    .toBe("ENOENT: no such folder");
  await router.navigate({
    to: "/workspaces/$space/files",
    params: { space: "w1" },
    search: { path: "odd", host: "" },
  });
  await expect
    .poll(() => element.querySelector("[role=alert]")?.textContent)
    .toBe("Paseo's answer did not read");
  await router.navigate({
    to: "/workspaces/$space/file",
    params: { space: "w1" },
    search: { path: "nope.txt", host: "" },
  });
  await expect
    .poll(() => element.querySelector("[role=alert]")?.textContent)
    .toBe("ENOENT: no such file nope.txt");

  await close();
});

test("a workspace on another host: its folder and its files are read there, through the daemon's route", async () => {
  const { asked, live, element, close, held } = await setUp("/workspaces/rw1/files?host=srv-h1");

  // the route reads the host (src/routes.tsx); here the test does
  expect((await live.run(readHost, { input: { server: "srv-h1" } })).kind).toBe("read");
  await expect.poll(() => names(element)).toEqual(["src", "big.log", "logo.png", "README.md"]);
  expect(asked).toContain('listDirectory ["/box/site","."] on srv-h1');
  expect(element.textContent).toContain("Box");
  const folder = { host: "srv-h1", dir: "/box/site", path: "" };
  held.down = true;
  await live.run(readFolder, { input: folder });
  await expect.poll(() => element.textContent).toContain("Stale");
  expect(names(element)).toContain("README.md");
  held.down = false;
  await live.run(readFolder, { input: folder });

  await opens(element, "README.md");
  // b-file-view: a Markdown file shows rendered
  await expect.poll(() => element.querySelector("[data-file-doc] h1")?.textContent).toBe("Site");
  expect(element.querySelector("[data-file-lines]")?.textContent).toBe("# SiteHello");
  expect(asked).toContain("file /box/site README.md 262144 on srv-h1");
  const input = { ...folder, path: "README.md" };
  held.down = true;
  await live.run(readShown, { input });
  await expect.poll(() => element.textContent).toContain("Stale");
  expect(element.querySelector("[data-file-doc] h1")?.textContent).toBe("Site");
  held.down = false;
  await live.run(readShown, { input });
  await expect.poll(() => element.textContent).not.toContain("Stale");

  await close();
});

test("a browser link lost during refresh leaves the remote file and folder visibly stale", async () => {
  const { live, server, element, close } = await setUp("/workspaces/rw1/files?host=srv-h1");
  try {
    await live.run(readHost, { input: { server: "srv-h1" } });
    await expect.poll(() => names(element)).toContain("README.md");
    await opens(element, "README.md");

    const heading = () => element.querySelector("[data-file-doc] h1")?.textContent;
    await expect.poll(heading).toBe("Site");

    await server.close();
    const folder = { host: "srv-h1", dir: "/box/site", path: "" };
    const input = { ...folder, path: "README.md" };

    const file = await live.run(readShown, { input });
    const list = await live.run(readFolder, { input: folder });

    expect(file).toBe("failed");
    expect(list.kind).toBe("failed");

    const kept = live.resolve(folders.of(folder)).get();
    expect(kept?.state).toBe("failed");
    expect(kept?.entries.map((one) => one.name)).toContain("README.md");

    expect(heading()).toBe("Site");
    await expect.poll(() => element.textContent).toContain("Stale");
  } finally {
    await close();
  }
});
