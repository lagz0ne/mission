import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Markdown } from "@/components/markdown";
import { agents } from "@/paseo/chat";
import { Row } from "@/paseo/chat-screen";
import { lines } from "@/paseo/feed";
import { LinkedText, typedLinks } from "@/paseo/links";
import { SubagentPanel } from "@/paseo/subagent-panel";
import { subagentPanel, subagents } from "@/paseo/subagents";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// The human, 12-16: "the current mission doesn't handle all of the link meant to be opened by paseo, for example, link
// to open subagent view, or terminal view etc". A link in an agent's reply that Paseo would open in its app opens the
// Mission page that shows the same thing, in the tab: a terminal, a file of its workspace, a sub-agent's panel.

const reply = [
  "See [the terminal](paseo://h/srv1/workspace/w1?open=terminal:t1),",
  "[a.ts](src/a.ts:3), [the helper](paseo://h/srv1/agent/s1)",
  "and [the schedules](paseo://schedules).",
].join(" ");

// the human, 12-16: "user post content sometime goes with link, render it as well"
const said = [
  "The issue: https://example.com/issues/12, and [my terminal](paseo://h/srv1/workspace/w1?open=terminal:t1).",
  "Not [this](javascript:alert(1)) nor **bold**.",
].join("\n");

async function setUp(answer = reply, message = said) {
  const fake = fakeLink([], false, {
    call: async () => JSON.parse(JSON.stringify({ subagentId: "s1", rows: [], error: null })),
  });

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
          cwd: "/repo/w1",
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
  live.controller(lines).set(
    JSON.parse(
      JSON.stringify({
        agent: "a1",
        id: "1",
        at: 1,
        phase: "complete",
        time: "t1",
        item: { type: "assistant_message", text: answer },
      }),
    ),
  );
  // the human's own message, with a bare address and a markdown link in it
  live.controller(lines).set(
    JSON.parse(
      JSON.stringify({
        agent: "a1",
        id: "2",
        at: 2,
        phase: "complete",
        time: "t2",
        item: { type: "user_message", text: message },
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

  const root = createRootRoute();

  const chat = createRoute({
    getParentRoute: () => root,
    path: "/agents/$agent",
    component: () => (
      <>
        <Row agent={chat.useParams().agent} id="1" />
        <Row agent={chat.useParams().agent} id="2" />
        <SubagentPanel agent={chat.useParams().agent} />
      </>
    ),
  });

  const terminal = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    validateSearch: (search: Record<string, unknown>) => ({
      space: typeof search.space === "string" ? search.space : "",
    }),
    component: () => (
      <p data-screen>
        terminal {terminal.useParams().terminal} in {terminal.useSearch().space}
      </p>
    ),
  });

  const file = createRoute({
    getParentRoute: () => root,
    path: "/workspaces/$space/file",
    validateSearch: (search: Record<string, unknown>) => ({
      path: typeof search.path === "string" ? search.path : "",
    }),
    component: () => (
      <p data-screen>
        file {file.useSearch().path} in {file.useParams().space}
      </p>
    ),
  });

  const queue = createRoute({
    getParentRoute: () => root,
    path: "/queue",
    component: () => <p data-screen>Queue</p>,
  });

  const router = createRouter({
    routeTree: root.addChildren([chat, terminal, file, queue]),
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
  const end = async () => {
    await act(async () => view.unmount());
    host.remove();
    await live.close();
  };
  return { live, host, router, link, end };
}

test("a terminal link in a reply opens Mission's terminal screen, in the tab", async () => {
  const { host, router, link, end } = await setUp();

  const terminal = link("the terminal");
  expect(terminal.getAttribute("href")).toBe("/terminals/t1?space=w1");

  expect(terminal.target).toBe("");
  await act(async () => terminal.click());

  await expect
    .poll(() => host.querySelector("[data-screen]")?.textContent)
    .toBe("terminal t1 in w1");
  expect(router.state.location.pathname).toBe("/terminals/t1");

  await end();
});

test("a file path in a reply opens the file in its agent's workspace", async () => {
  const { host, link, end } = await setUp();

  const file = link("a.ts");
  expect(file.getAttribute("href")).toBe("/workspaces/w1/file?path=src%2Fa.ts&line=3");

  await act(async () => file.click());
  await expect
    .poll(() => host.querySelector("[data-screen]")?.textContent)
    .toBe("file src/a.ts in w1");

  await end();
});

test("a sub-agent's link opens its panel over the chat; a place Mission lacks says so", async () => {
  const { live, router, link, host, end } = await setUp();

  const helper = link("the helper");
  expect(helper.getAttribute("href")).toBe("/agents/a1");

  await act(async () => helper.click());
  await expect
    .poll(() => live.controller(subagentPanel).get())
    .toEqual({ agent: "a1", id: "s1", open: true });

  await expect
    .poll(() => document.querySelector("[data-subagent-panel]")?.textContent)
    .toContain("Config hunt");
  expect(router.state.location.pathname).toBe("/agents/a1");

  // no page for it: no link, and why, beside the words
  const said = host.querySelector("[data-link-note]");

  expect(said?.textContent).toBe("the schedules (Mission has no schedules screen)");
  expect(said?.closest("a")).toBeNull();

  await end();
});

test("a sub-agent's link opened with a modifier key or another button is the browser's: no panel", async () => {
  const { live, link, end } = await setUp();
  const helper = link("the helper");
  const seen: boolean[] = [];
  // after React's handler: what it did to the click, then the test keeps the frame where it is
  const after = (event: MouseEvent) => {
    seen.push(event.defaultPrevented);
    event.preventDefault();
  };
  window.addEventListener("click", after);
  window.addEventListener("auxclick", after);

  for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    await act(async () =>
      helper.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })),
    );
  }
  await act(async () =>
    helper.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    ),
  );

  window.removeEventListener("click", after);
  window.removeEventListener("auxclick", after);
  expect(seen).toEqual([false, false, false, false]);

  expect(live.controller(subagentPanel).get()).toBeNull();

  await end();
});

test("a picture Paseo kept links to Mission's server in a new tab; a dropped link is words only", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <Markdown>
        {
          "[shot](file:///tmp/paseo-attachments/a.png), [bad](javascript:alert(1)) and [call](tel:5551234)"
        }
      </Markdown>,
    ),
  );

  const anchors = [...host.querySelectorAll("a")];
  expect(anchors.map((one) => one.textContent)).toEqual(["shot"]);

  const shot = anchors[0];
  expect(shot?.getAttribute("href")).toBe(
    `/api/attachment?path=${encodeURIComponent("/tmp/paseo-attachments/a.png")}`,
  );

  expect(shot?.target).toBe("_blank");

  expect(shot?.rel).toBe("noreferrer noopener");

  expect(host.textContent).toBe("shot, bad and call");

  await act(async () => view.unmount());
  host.remove();
});

test("the human's own message links its addresses and markdown links as a reply does, and stays plain text", async () => {
  const { host, router, link, end } = await setUp();

  const message = host.querySelector("[data-at='2'] [data-said]");
  const web = link("https://example.com/issues/12");
  expect(web.getAttribute("href")).toBe("https://example.com/issues/12");
  expect(web.target).toBe("_blank");
  // the comma after the address is the sentence's, not the link's
  expect(message?.textContent).toContain("https://example.com/issues/12, and my terminal.");

  // a link Paseo would open goes to Mission's page, in the tab
  const terminal = link("my terminal");
  expect(terminal.getAttribute("href")).toBe("/terminals/t1?space=w1");
  await act(async () => terminal.click());
  await expect.poll(() => router.state.location.pathname).toBe("/terminals/t1");

  await end();
});

test("a link in the human's message to a script is no link, and the rest is not markdown", async () => {
  const { host, end } = await setUp();

  const message = host.querySelector("[data-at='2'] [data-said]");
  expect(message?.querySelector("a[href^='javascript']")).toBeNull();
  expect(message?.textContent).toContain("Not [this](javascript:alert(1)) nor **bold**.");
  expect(message?.querySelector("strong")).toBeNull();

  await end();
});

/** Draws a person's text in a scope and gives back its links' addresses and its words. */
async function linked(text: string) {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <LinkedText text={text} />
      </ScopeProvider>,
    ),
  );

  const hrefs = [...host.querySelectorAll("a")].map((one) => one.getAttribute("href"));
  const words = host.textContent;

  await act(async () => root.unmount());
  host.remove();
  await scope.close();
  return { hrefs, words };
}

test("parentheses in an address: kept when they pair, the one that closes the sentence left out", async () => {
  const rust = "https://en.wikipedia.org/wiki/Rust_(programming_language)";
  const read = await linked(`See ${rust} and [Rust](${rust}). (Also https://example.com/a)`);
  expect(read.hrefs).toEqual([rust, rust, "https://example.com/a"]);
  expect(read.words).toBe(`See ${rust} and Rust. (Also https://example.com/a)`);
});

test("a long text with no link's end is cut in linear time: 80 KB of an unclosed link", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const { pieces } = scope.resolve(typedLinks);
  // the matcher alone, not React's draw: a budget a loaded box keeps (a quadratic read of 80 KB takes seconds)
  for (const text of [
    "[a](".repeat(20_000),
    "[".repeat(80_000),
    "`".repeat(80_000),
    `[a](${"x".repeat(80_000)}`,
    `http://x${")".repeat(80_000)}`,
  ]) {
    const start = performance.now();
    const read = pieces(text);
    expect(performance.now() - start).toBeLessThan(200);
    expect(read.filter((one) => one.href && one.href !== "http://x")).toEqual([]);
  }

  await scope.close();
});

test("a stop before a closing bracket is the sentence's, not the address's", async () => {
  const read = await linked(
    "(see https://example.com/a.) (https://x.com/a?) and https://example.com/b.). Fine: https://x.com/c_(d).",
  );
  expect(read.hrefs).toEqual([
    "https://example.com/a",
    "https://x.com/a",
    "https://example.com/b",
    "https://x.com/c_(d)",
  ]);
  expect(read.words).toBe(
    "(see https://example.com/a.) (https://x.com/a?) and https://example.com/b.). Fine: https://x.com/c_(d).",
  );
});

test("a link to //host written with a backslash is no link: the browser reads /\\ as //", async () => {
  const read = await linked("[x](/\\evil.com) and [y](/agents)");
  expect(read.hrefs).toEqual(["/agents"]);
  expect(read.words).toBe("[x](/\\evil.com) and y");
});

test("a bare address that trims down to its scheme alone stays text", async () => {
  const read = await linked("see http://... ok, and http://. or https://example.com/a");
  expect(read.hrefs).toEqual(["https://example.com/a"]);
  expect(read.words).toBe("see http://... ok, and http://. or https://example.com/a");
});

test("Queue references in a reply open the request in this tab, including a single code ID", async () => {
  const { link, end, router } = await setUp(
    "See hq-2n4, `hq-hil` and [all requests](/queue). Also /queue?request=hq-oof.",
  );
  try {
    expect(link("hq-2n4").getAttribute("href")).toBe("/queue?request=hq-2n4");
    expect(link("hq-hil").querySelector("code")).not.toBeNull();
    expect(link("all requests").getAttribute("href")).toBe("/queue");
    expect(link("/queue?request=hq-oof").getAttribute("href")).toBe("/queue?request=hq-oof");

    await act(async () => link("hq-hil").click());
    await expect.poll(() => router.state.location.href).toBe("/queue?request=hq-hil");
  } finally {
    await end();
  }
});

test("Queue links in typed messages include same-site URLs, paths and Hub IDs", async () => {
  const { link, end, router } = await setUp(
    reply,
    `See (hq-b7). /queue or /queue?request=hq-j3 and [request](${location.origin}/queue?request=hq-z9)`,
  );
  try {
    expect(link("request").getAttribute("href")).toBe("/queue?request=hq-z9");
    expect(link("/queue").getAttribute("href")).toBe("/queue");
    expect(link("/queue?request=hq-j3").getAttribute("href")).toBe("/queue?request=hq-j3");
    await act(async () => link("hq-b7").click());
    await expect.poll(() => router.state.location.href).toBe("/queue?request=hq-b7");
  } finally {
    await end();
  }
});

test("Queue mentions leave files, larger tokens, code fences and existing links intact", async () => {
  const words = "See /queue/file src/queue /queue.ts hq-a.ts hq-1-extra foo-hq-7 src/hq-test";
  const existing = "[hq-xyz](https://example.org/queue?request=hq-new)";
  const text = words + " " + existing + "\n\n```txt\nhq-no\n```";
  const { host, end } = await setUp(text, text);
  try {
    const links = [...host.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual(["hq-xyz", "hq-xyz"]);
    for (const a of links) expect(a.href).toBe("https://example.org/queue?request=hq-new");
  } finally {
    await end();
  }
});

test("Queue links in a message keep a specific request through labels, hashes and older views", async () => {
  const { link, end, router } = await setUp(
    "See [this one](hq-one), /queue?id=hq-two and #hq-three.",
    "See /queue#hq-four or /queue?request=hq-five&older=true and Queue:hq-six.",
  );
  try {
    expect(link("this one").getAttribute("href")).toBe("/queue?request=hq-one");
    expect(link("/queue?id=hq-two").getAttribute("href")).toBe("/queue?request=hq-two");
    expect(link("#hq-three").getAttribute("href")).toBe("/queue?request=hq-three");
    expect(link("/queue#hq-four").getAttribute("href")).toBe("/queue?request=hq-four");

    expect(link("hq-six").getAttribute("href")).toBe("/queue?request=hq-six");
    await act(async () => link("/queue?request=hq-five&older=true").click());
    await expect.poll(() => router.state.location.href).toBe("/queue?request=hq-five&older=true");
  } finally {
    await end();
  }
});
