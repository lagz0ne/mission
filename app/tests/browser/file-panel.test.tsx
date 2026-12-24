import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { agents } from "@/paseo/chat";
import { FilesBeside, Row } from "@/paseo/chat-screen";
import { lines } from "@/paseo/feed";
import { closeFile, filePanel } from "@/paseo/files";
import { FileScreen } from "@/paseo/files-screen";
import { homes } from "@/paseo/homes";
import { hostViews } from "@/paseo/hosts";
import { subagents, subagentViews } from "@/paseo/subagents";
import { SubagentTimeline } from "@/paseo/timeline";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// p-file-link: a file an agent names in its reply opens beside the chat, as Paseo's app opens it in a pane: its text,
// its path as the title, a way to open it full, and Close; a line mark (":150", "#L150") scrolls to that line and marks
// it. The chat stays where it is.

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

/** What a sub-agent in its own worktree, under the lead's folder, says. */
const subFolder = "/srv/site/.claude/worktrees/s1";
const subReply = "See [its main](src/main.ts:2).";

/** A file of 200 lines, each its number: line 150 is far below the panel's first screen. */
const long = Array.from({ length: 200 }, (_, at) => `line ${at + 1}`).join("\n");

/** One line far wider than any panel. */
const wide = `const wide = "${"word ".repeat(400)}";\nconst next = 2;\n`;

/** A Markdown doc: a heading, a part, a list and a table. */
const doc =
  "# Title\n\nSome words.\n\n## Part\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";

const reply =
  "See [long.ts](src/long.ts:150), [main](/srv/site/src/main.ts#L2) and [make](Makefile:12). " +
  "Also [wide](src/wide.ts), [doc](docs/a.md) and [doc line](docs/a.md:3).";

async function setUp(beside = true, sub = false, full = false, far = false) {
  const asked: string[] = [];
  const fake = fakeLink(
    [],
    false,
    {
      file: async (dir, path) => {
        asked.push(`file ${dir} ${path}`);
        const texts: Record<string, string> = {
          "src/long.ts": long,
          "src/main.ts": "const a = 1;\nexport { a };\n",
          "src/wide.ts": wide,
          "docs/a.md": doc,
        };
        const text = texts[path];
        if (text === undefined) throw new Error(`ENOENT: no such file ${path}`);

        const bytes = new TextEncoder().encode(text);
        return { kind: "text", mime: "text/plain", size: bytes.length, bytes };
      },
    },
    [space],
  );
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  live.controller(agents).set(
    JSON.parse(
      JSON.stringify([
        {
          id: "a1",
          title: "Lead",
          status: "idle",
          provider: "claude",
          project: "mission",
          workspaceId: "w1",
          cwd: "/srv/site",
          model: null,
          createdAt: "",
          updatedAt: "",
          attention: false,
          labels: {},
          asks: [],
        },
      ]),
    ),
  );
  if (far) live.controller(homes).set({ a1: "far" });
  live.controller(lines).set(
    JSON.parse(
      JSON.stringify({
        agent: "a1",
        id: "1",
        at: 1,
        phase: "complete",
        time: "t1",
        item: { type: "assistant_message", text: reply },
      }),
    ),
  );

  live.controller(subagents).set({
    agent: "a1",
    id: "s1",
    callId: "toolu_s1",
    parent: "",
    provider: "claude",
    title: "Helper",
    description: "",
    subtitle: "",
    status: "running",
    cwd: subFolder,
    createdAt: "",
    updatedAt: "",
  });
  live.controller(subagentViews).set(
    JSON.parse(
      JSON.stringify({
        agent: "a1",
        id: "s1",
        state: "read",
        error: "",
        busy: false,
        stale: false,
        lines: [
          {
            agent: "a1",
            id: "s-1",
            at: 1,
            phase: "complete",
            time: "t1",
            item: { type: "assistant_message", text: subReply },
          },
        ],
      }),
    ),
  );

  const root = createRootRoute();
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/agents/$agent",
    component: () =>
      beside ? (
        <FilesBeside agent={chat.useParams().agent}>
          <Row agent={chat.useParams().agent} id="1" />
          {sub ? <SubagentTimeline agent={chat.useParams().agent} id="s1" /> : null}
        </FilesBeside>
      ) : (
        <Row agent={chat.useParams().agent} id="1" />
      ),
  });
  const file = createRoute({
    getParentRoute: () => root,
    path: "/workspaces/$space/file",
    validateSearch: (search: Record<string, unknown>) => ({
      path: typeof search.path === "string" ? search.path : "",
      host: typeof search.host === "string" ? search.host : "",
      line: typeof search.line === "number" ? search.line : 0,
      back: typeof search.back === "string" ? search.back : "",
      agent: typeof search.agent === "string" ? search.agent : "",
    }),
    component: () =>
      full ? (
        <FileScreen {...file.useParams()} {...file.useSearch()} />
      ) : (
        <p data-screen>
          file {file.useSearch().path} in {file.useParams().space}
        </p>
      ),
  });
  const router = createRouter({
    routeTree: root.addChildren([chat, file]),
    history: createMemoryHistory({ initialEntries: ["/agents/a1"] }),
  });

  const host = document.createElement("div");
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.querySelector("[data-at]")?.textContent ?? "").toContain("See");

  const link = (text: string) => {
    const found = [...host.querySelectorAll("a")].find((one) => one.textContent === text);
    if (!found) throw new Error(`no link "${text}"`);
    return found;
  };
  const panel = () => document.querySelector<HTMLElement>("[data-file-panel]");
  /** The panel's marked lines, by number, and whether the first is in view inside the panel's scroll. */
  const marked = () => {
    const all = [...document.querySelectorAll("[data-file-panel] [data-marked]")];
    const scroller = document.querySelector("[data-file-panel] [data-file-scroll]");
    const box = scroller?.getBoundingClientRect();
    const line = all[0]?.getBoundingClientRect();
    const seen = Boolean(box && line && line.top >= box.top && line.bottom <= box.bottom);

    return {
      lines: all.map((one) => one.getAttribute("data-line")),
      seen,
      top: scroller?.scrollTop,
    };
  };
  const end = async () => {
    await act(async () => view.unmount());
    host.remove();
    await live.close();
  };
  return { live, host, router, link, panel, marked, asked, end };
}

test("a file link in a reply opens its text beside the chat, scrolled to its line and marked", async () => {
  const { router, link, panel, marked, asked, end } = await setUp();

  const named = link("long.ts");
  // a new tab, as the browser opens it, still gets the file's whole page
  expect(named.getAttribute("href")).toBe("/workspaces/w1/file?path=src%2Flong.ts&line=150");
  await userEvent.click(named);

  await expect
    .poll(() => panel()?.querySelector("[data-line='200']")?.textContent)
    .toBe("line 200");
  expect(router.state.location.pathname).toBe("/agents/a1");
  expect(asked).toContain("file /srv/site src/long.ts");
  // its path is its title
  expect(panel()?.querySelector("[data-slot='sheet-title']")?.textContent).toBe("src/long.ts");

  // line 150: marked, and in view inside the panel's scroll
  await expect.poll(() => marked().top).toBeGreaterThan(0);
  expect(marked()).toMatchObject({ lines: ["150"], seen: true });

  await end();
});

test("another file link moves the panel to that file and line; Close shuts it and the chat stays", async () => {
  const { live, router, link, panel, end } = await setUp();

  await userEvent.click(link("long.ts"));
  await expect.poll(() => panel()?.querySelector("[data-line='150']")).toBeTruthy();

  // the panel lies over the chat: the second link is reached with the panel shut, as a person would
  await userEvent.click(panel()?.querySelector("[data-slot='sheet-close']") ?? document.body);
  await expect
    .poll(() => live.controller(filePanel).get())
    .toEqual({ agent: "a1", space: "w1", host: "", path: "src/long.ts", line: 150, open: false });
  await expect.poll(() => panel()).toBeNull();
  // shut already: closing again changes nothing
  expect(live.run(closeFile, { input: { agent: "a1" } })).toEqual({ kind: "none" });

  await userEvent.click(link("main"));
  await expect
    .poll(() => panel()?.querySelector("[data-marked]")?.textContent)
    .toBe("export { a };");
  expect(panel()?.querySelector("[data-slot='sheet-title']")?.textContent).toBe("src/main.ts");
  expect(router.state.location.pathname).toBe("/agents/a1");

  await end();
});

test("Open full goes to the file's own page and shuts the panel", async () => {
  const { live, router, link, panel, host, end } = await setUp();

  await userEvent.click(link("long.ts"));
  await expect.poll(() => panel()?.querySelector("[data-line='150']")).toBeTruthy();

  const full = [...(panel()?.querySelectorAll("a") ?? [])].find(
    (one) => one.textContent === "Open full",
  );
  if (!full) throw new Error("no Open full link");
  // as the files' own links write it (files-screen.tsx): the host, "" for this daemon, in the search
  // p-file-hash: its line goes with it, for the page to mark
  // b-file-view: and the way back, to this chat and this agent's panel
  expect(full.getAttribute("href")).toBe(
    "/workspaces/w1/file?path=src%2Flong.ts&host=&line=150&back=%2Fagents%2Fa1&agent=a1",
  );
  await userEvent.click(full);

  await expect
    .poll(() => host.querySelector("[data-screen]")?.textContent)
    .toBe("file src/long.ts in w1");
  expect(router.state.location.pathname).toBe("/workspaces/w1/file");
  expect(live.controller(filePanel).get()?.open).toBe(false);

  await end();
});

test("leaving the chat shuts its file panel: back in the chat, it is not open", async () => {
  const { live, router, link, panel, end } = await setUp();

  await userEvent.click(link("long.ts"));
  await expect.poll(() => panel()).toBeTruthy();

  await act(async () => router.history.push("/workspaces/w1/file?path=x"));
  await expect.poll(() => live.controller(filePanel).get()?.open).toBe(false);

  await act(async () => router.history.back());
  await expect.poll(() => router.state.location.pathname).toBe("/agents/a1");
  expect(panel()).toBeNull();

  await end();
});

test("a file link with no panel beside it opens the file's page, as before", async () => {
  const { host, link, end, live } = await setUp(false);

  await userEvent.click(link("long.ts"));
  await expect
    .poll(() => host.querySelector("[data-screen]")?.textContent)
    .toBe("file src/long.ts in w1");
  expect(live.controller(filePanel).get()).toBeNull();

  await end();
});

test("b-name-colon: a bare name and its line (Makefile:12) opens beside the chat at that line", async () => {
  const { live, link, end } = await setUp();

  await userEvent.click(link("make"));
  await expect
    .poll(() => live.controller(filePanel).get())
    .toEqual({ agent: "a1", space: "w1", host: "", path: "Makefile", line: 12, open: true });

  await end();
});

test("b-subagent-cwd: a file link in a sub-agent's timeline opens from the sub-agent's own folder", async () => {
  const { live, link, end } = await setUp(true, true);

  await userEvent.click(link("its main"));
  await expect
    .poll(() => live.controller(filePanel).get())
    .toEqual({
      agent: "a1",
      space: "w1",
      host: "",
      path: ".claude/worktrees/s1/src/main.ts",
      line: 2,
      open: true,
    });

  await end();
});

/** The panel's one element at `selector`; none throws, which a poll tries again. */
function inPanel(selector: string) {
  const one = document.querySelector<HTMLElement>(`[data-file-panel] ${selector}`);
  if (!one) throw new Error(`no ${selector} in the panel`);

  return one;
}

/** Open full from the panel on long.ts at line 150: the file's own page. */
async function openFull(on: Awaited<ReturnType<typeof setUp>>) {
  await userEvent.click(on.link("long.ts"));
  await expect.poll(() => on.panel()?.querySelector("[data-line='150']")).toBeTruthy();

  const full = [...(on.panel()?.querySelectorAll("a") ?? [])].find(
    (one) => one.textContent === "Open full",
  );
  if (!full) throw new Error("no Open full link");

  await userEvent.click(full);
  await expect.poll(() => on.router.state.location.pathname).toBe("/workspaces/w1/file");
  await expect
    .poll(() => on.host.querySelector("[data-file] [data-marked]")?.getAttribute("data-line"))
    .toBe("150");
}

test("b-file-view: the full page has Back; it returns to the chat with the panel open at the same line", async () => {
  const on = await setUp(true, false, true);
  await openFull(on);

  const back = on.host.querySelector<HTMLElement>("[data-file-back]");
  expect(back?.textContent).toContain("Back");
  await userEvent.click(back ?? document.body);

  await expect.poll(() => on.router.state.location.pathname).toBe("/agents/a1");
  // the browser's Back went: no new entry, so Back and Esc never loop
  expect(on.router.history.length).toBe(2);
  await expect
    .poll(() => on.live.controller(filePanel).get())
    .toEqual({ agent: "a1", space: "w1", host: "", path: "src/long.ts", line: 150, open: true });
  await expect.poll(() => on.marked().lines).toEqual(["150"]);

  await on.end();
});

test("b-file-view: Esc on the full page goes back to the chat with the panel open", async () => {
  const on = await setUp(true, false, true);
  await openFull(on);

  await userEvent.keyboard("{Escape}");

  await expect.poll(() => on.router.state.location.pathname).toBe("/agents/a1");
  await expect.poll(() => on.marked().lines).toEqual(["150"]);

  await on.end();
});

test("b-file-view: a Markdown file shows rendered, its headings h1 and h2; Source shows its text", async () => {
  const on = await setUp();

  await userEvent.click(on.link("doc"));
  await expect.poll(() => inPanel("[data-file-doc] h1").textContent).toBe("Title");
  expect(inPanel("[data-file-doc] h2").textContent).toBe("Part");
  expect(document.querySelectorAll("[data-file-panel] [data-file-doc] li").length).toBe(2);
  expect(inPanel("[data-file-doc] table td").textContent).toBe("1");
  // styled, not raw: the heading is larger than the words
  const size = (selector: string) =>
    Number.parseFloat(getComputedStyle(inPanel(selector)).fontSize);
  expect(size("[data-file-doc] h1")).toBeGreaterThan(size("[data-file-doc] p"));

  const source = inPanel("[data-file-view='source'] input");
  expect(source).toMatchObject({ checked: false });
  await userEvent.click(inPanel("[data-file-view='source']"));
  await expect.poll(() => inPanel("[data-line='1']").checkVisibility()).toBe(true);
  expect(inPanel("[data-line='1']").textContent).toBe("# Title");
  expect(inPanel("[data-file-doc] h1").checkVisibility()).toBe(false);

  await on.end();
});

test("b-file-view: a Markdown link to a line opens its source, the line marked", async () => {
  const on = await setUp();

  await userEvent.click(on.link("doc line"));
  await expect.poll(() => on.marked().lines).toEqual(["3"]);
  expect(on.marked().seen).toBe(true);
  expect(inPanel("[data-file-doc] h1").checkVisibility()).toBe(false);

  await on.end();
});

test("b-file-view: a long line wraps inside the panel; Wrap off scrolls it, and the choice is kept", async () => {
  localStorage.removeItem("mission.file.wrap");
  const on = await setUp();

  await userEvent.click(on.link("wide"));
  await expect
    .poll(() => on.panel()?.querySelector("[data-line='2']")?.textContent)
    .toBe("const next = 2;");
  const scroller = () => on.panel()?.querySelector<HTMLElement>("[data-file-scroll]");
  const fits = () => (scroller()?.scrollWidth ?? 0) <= (scroller()?.clientWidth ?? 0);
  expect(fits()).toBe(true);
  // its number stays at the top of its first row
  const row = on.panel()?.querySelector<HTMLElement>("[data-line='1']");
  expect(row?.getBoundingClientRect().height).toBeGreaterThan(40);

  const wrap = on.panel()?.querySelector<HTMLElement>("[data-file-wrap]");
  expect(wrap?.querySelector("input")?.checked).toBe(true);
  await userEvent.click(wrap ?? document.body);
  await expect.poll(fits).toBe(false);
  expect(localStorage.getItem("mission.file.wrap")).toBe("off");

  await on.end();
  localStorage.removeItem("mission.file.wrap");
});

test("a reply drawn before the linked workspace arrives becomes clickable on that host", async () => {
  const { live, host, end } = await setUp(true, false, false, true);
  try {
    expect(host.querySelector("[data-at] a")).toBeNull();
    expect(host.querySelector("[data-link-note]")).toBeNull();

    const [twin] = live.controller(agents).get();
    if (!twin) throw new Error("missing Home agent");

    live.controller(hostViews).set({
      far: {
        state: "done",
        read: true,
        out: false,
        error: "",
        workspaces: [],
        agents: [{ ...twin, workspaceId: "far-w1" }],
      },
    });

    await expect
      .poll(() => host.querySelector("[data-at] a")?.getAttribute("href"))
      .toBe("/workspaces/far-w1/file?path=src%2Flong.ts&host=far&line=150");
  } finally {
    await end();
  }
});
