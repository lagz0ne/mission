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

import { paseo } from "@/paseo";
import { Row } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { lines, type Line } from "@/paseo/feed";
import { homes } from "@/paseo/homes";
import { approvalsKey } from "@/paseo/plugins";

import genui from "./genui/client.bundle.txt?raw";
import { fakeLink, joined } from "./paseo-side";

// The Generative UI plugin, its real client bundle as Paseo serves it (genui/client.bundle.txt), in Mission's chat. Its spec:
// a transformer on `assistant_message` splits a reply at its ```ui and ```app fences into genui-text and
// genui-block items, and its renderers draw them; a fence still streaming draws as it comes. The reply keeps its fork.
// With the plugin off in this tab, the reply shows as text and says where to turn it on.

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

/** The daemon has the plugin, with its client code: this browser may let it run. */
const offered: Daemon = {
  ...daemon,
  catalog: async () => [{ id: "genui", clientBundle: genui, clientBundleHash: "0acb71c6" }],
  plugins: async () => [
    { id: "genui", name: "Generative UI", path: "/p/genui", enabled: true, status: "running" },
  ],
};

const fence = "```";

const reply = (phase: "streaming" | "complete", text: string): Line =>
  JSON.parse(
    JSON.stringify({
      agent: "a1",
      id: "7",
      at: 7,
      item: { type: "assistant_message", text, messageId: "m7" },
      phase,
      time: "t7",
    }),
  );

const said = [
  "Here is the pick.",
  "",
  `${fence}ui`,
  'Card("Pick one", [Button("Yes", variant: "primary"), Button("No")])',
  fence,
  "",
  "WAITING: human - pick one",
].join("\n");

// A page can start near the end of a long reply. The road's closing fence survives without its opening one.
const clipped = [
  "  ◎  rounds",
  "  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word",
  fence,
  "",
  said,
].join("\n");

const open = async (
  launch: boolean,
  answers = daemon,
  wire?: ReturnType<typeof fakeLink>["link"],
) => {
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(wire ?? fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: wire ? [] : [preset(backend.daemon, async () => answers)],
  });
  if (launch) {
    const started = await live.run(backend.launch, {
      input: [{ id: "genui", clientBundle: genui, clientBundleHash: "0acb71c6" }],
    });
    expect(started).toEqual({ kind: "launched", running: 1, failed: 0 });
  }

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <Row agent="a1" id="7" />,
      }),
      createRoute({ getParentRoute: () => root, path: "/settings", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  return {
    host,
    live,
    backend,
    write: (line: Line) => live.controller(lines).set(line),
    close: async () => {
      await act(async () => page.unmount());
      host.remove();
      await live.close();
    },
  };
};

const buttons = (host: HTMLElement) =>
  [...host.querySelectorAll("button, [role=button]")].map((one) => one.textContent?.trim());

test("a GenUI Send button targets its own agent on the linked server", async () => {
  const sent: unknown[] = [];
  const { link } = fakeLink([], false, {
    call: async (method, args, server) => {
      if (method === "sendAgentMessage") sent.push({ server, args });
      return null;
    },
  });
  const chat = await open(true, daemon, link);
  try {
    chat.write(
      reply(
        "complete",
        [fence + "ui", 'Card("Pick", [Button("Go", Send("Proceed"))])', fence].join("\n"),
      ),
    );
    const button = () =>
      [...chat.host.querySelectorAll<HTMLElement>("button, [role=button]")].find(
        (one) => one.textContent?.trim() === "Go",
      );
    await expect.poll(() => button()?.textContent).toContain("Go");

    // The plugin was installed before the tab learned where the two leads live.
    chat.live.controller(homes).set({ a1: "srv-far", a2: "srv-other" });
    await act(async () => button()?.click());
    await expect
      .poll(() => sent)
      .toEqual([{ server: "srv-far", args: ["a1", "Proceed", { activeTurnBehavior: "steer" }] }]);
  } finally {
    await chat.close();
  }
});

test("Changes calls stay bounded across rerenders and retry after remount", async () => {
  const changes = [fence + "ui", 'Card("Files", [Changes()])', fence].join("\n");
  const calls: string[] = [];
  const chat = await open(true, {
    ...daemon,
    invoke: async (plugin, method) => {
      calls.push(plugin + "/" + method);
      return { ok: false, reason: "unavailable", message: "Changes unavailable" };
    },
  });

  try {
    chat.write(reply("complete", changes));
    await expect.poll(() => chat.host.innerText).toContain("Changes unavailable");
    expect(calls).toEqual(["genui/genui.project_changes"]);

    chat.write(reply("complete", "Plain text"));
    await expect.poll(() => chat.host.innerText).toContain("Plain text");
    chat.write(reply("complete", changes));
    await expect.poll(() => chat.host.innerText).toContain("Changes unavailable");
    expect(calls).toHaveLength(2);
  } finally {
    await chat.close();
  }
});

test("Changes reports a lost link once and a changed request can still succeed", async () => {
  const calls: unknown[] = [];
  const chat = await open(true, {
    ...daemon,
    invoke: async (_plugin, _method, input) => {
      calls.push(input);
      if (calls.length === 1) throw new Error("link lost");
      return { ok: true, scope: { kind: "uncommitted" }, files: [], patches: [] };
    },
  });
  const write = (body: string) =>
    chat.write(reply("complete", [fence + "ui", body, fence].join("\n")));

  try {
    write('Card("Files", [Changes()])');
    await expect.poll(() => chat.host.innerText).toContain("Could not load changes");
    expect(calls).toHaveLength(1);

    write('Card("Files", [Changes("uncommitted")])');
    await expect.poll(() => chat.host.innerText).toContain("0 files");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ target: "uncommitted" });
  } finally {
    await chat.close();
  }
});

test("the Generative UI plugin draws a reply's ui block, as it streams and once done; the reply keeps its fork", async () => {
  const chat = await open(true);

  // streaming: the prose shows, the open fence is not drawn as code
  chat.write(reply("streaming", said.slice(0, said.indexOf('Button("No")'))));
  await expect.poll(() => chat.host.innerText).toContain("Here is the pick.");
  expect(chat.host.innerText).not.toContain('Card("Pick one"');

  chat.write(reply("complete", said));
  await expect.poll(() => buttons(chat.host)).toEqual(expect.arrayContaining(["Yes", "No"]));
  expect(chat.host.innerText).toContain("Pick one");
  expect(chat.host.innerText).toContain("WAITING: human - pick one");
  expect(chat.host.innerText).not.toContain('Card("Pick one"');
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
  expect(chat.host.querySelector('summary[aria-label="Fork from here"]')).not.toBeNull();

  await chat.close();
});

// Mission's look (paseo/look.ts): the plugin draws with its own corners and the system font; in Mission each corner is
// --radius, but a circle stays round, text gets Mission's sans, monospace gets Mission's mono, text inside text inherits.
const looks = [
  "A look.",
  "",
  `${fence}ui`,
  'Card("Looks", [Text("Plain **and bold**"), Steps([{title: "One", status: "done"}]), Code("let a = 1", "js"), Button("Go")])',
  fence,
].join("\n");

test("a ui block takes Mission's look: one corner, a step's number stays round, Mission's fonts, text in text inherits", async () => {
  const chat = await open(true);
  chat.write(reply("complete", looks));
  await expect.poll(() => buttons(chat.host)).toEqual(expect.arrayContaining(["Go"]));

  const all = [...chat.host.querySelectorAll<HTMLElement>("*")];
  const corners = all.map((one) => one.style.borderTopLeftRadius).filter(Boolean);
  expect(corners).toContain("var(--radius)");
  expect(corners.filter((one) => one !== "var(--radius)")).toEqual(
    all
      .filter((one) => one.style.borderTopLeftRadius.endsWith("px"))
      .filter((one) => parseFloat(one.style.borderTopLeftRadius) * 2 >= one.offsetWidth - 1)
      .map((one) => one.style.borderTopLeftRadius),
  );

  const fonts = all.map((one) => one.style.fontFamily);
  expect(fonts).toContain("var(--font-sans)");
  expect(fonts).toContain("var(--font-mono)");
  expect(fonts).not.toContain("monospace");
  const nestedSans = all.filter(
    (one) =>
      one.style.fontFamily === "var(--font-sans)" &&
      one.parentElement?.closest<HTMLElement>("[style*=font-family]") !== null,
  );
  expect(nestedSans.map((one) => one.textContent)).toEqual([]);

  await chat.close();
});

test("with the plugin off in this tab, a ui reply shows as text and says where to turn it on", async () => {
  const chat = await open(false);
  chat.write(reply("complete", said));

  await expect
    .poll(() => chat.host.querySelector("[data-genui-off]")?.textContent)
    .toBe("The Generative UI plugin draws the ui blocks here. Turn it on in Settings");
  expect(chat.host.querySelector("[data-genui-off] a")?.getAttribute("href")).toBe("/settings");
  expect(chat.host.querySelector("pre code")?.textContent).toContain('Card("Pick one"');
  expect(chat.host.querySelector('summary[aria-label="Fork from here"]')).not.toBeNull();

  // a reply with no ui block says nothing of the plugin
  chat.write(reply("complete", "Plain words."));
  await expect.poll(() => chat.host.innerText).toContain("Plain words.");
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();

  await chat.close();
});

test("approved startup shows the original reply without an off prompt while the catalog loads", async () => {
  const ready = Promise.withResolvers<void>();
  const chat = await open(false, {
    ...offered,
    catalog: async () => {
      await ready.promise;
      return offered.catalog();
    },
  });

  try {
    chat.write(reply("complete", said));
    await expect.poll(() => chat.host.querySelector("pre code")?.textContent).toContain("Pick one");
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();

    ready.resolve();
    await expect.poll(() => buttons(chat.host)).toContain("Yes");
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
  } finally {
    ready.resolve();
    await chat.close();
  }
});

test("a failed approved startup shows the plugin error and lets the reader retry", async () => {
  let retry = false;
  const chat = await open(false, {
    ...offered,
    catalog: async () =>
      retry
        ? offered.catalog()
        : [{ id: "genui", clientBundle: "(function(){return {}})", clientBundleHash: "bad" }],
  });

  try {
    chat.write(reply("complete", said));
    await expect
      .poll(() => chat.host.querySelector("[data-genui-off] [role=alert]")?.textContent)
      .toContain("default export");

    retry = true;
    const button = chat.host.querySelector<HTMLButtonElement>("[data-genui-off] button");
    await act(async () => button?.click());
    await expect.poll(() => buttons(chat.host)).toContain("Yes");
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
  } finally {
    await chat.close();
  }
});

test("a fresh browser draws the ui after a clipped road without a visit to Settings", async () => {
  const chat = await open(false, offered);
  chat.write(reply("complete", clipped));

  await expect.poll(() => buttons(chat.host)).toContain("Yes");
  expect(chat.host.innerText).toContain("a run passed");
  expect(chat.host.innerText).toContain("Here is the pick.");
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
  expect(chat.live.resolve(lines.of({ agent: "a1", id: "7" })).get()?.item).toMatchObject({
    text: clipped,
  });

  await chat.close();
});

test("a clipped road with open streams after its legend still renders the next ui block", async () => {
  const chat = await open(true);
  const road = clipped.replace(fence, "\nopen, on no leg: docs, review\n" + fence);
  chat.write(reply("complete", road));

  await expect.poll(() => buttons(chat.host)).toContain("Yes");
  expect(chat.host.innerText).toContain("open, on no leg: docs, review");
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
  await chat.close();
});

test("an example containing a ui fence stays code and does not ask to enable a running plugin", async () => {
  const chat = await open(true);
  chat.write(reply("complete", [fence + "`md", clipped, fence + "`"].join("\n")));

  await expect.poll(() => chat.host.querySelector("pre code")?.textContent).toContain("Pick one");
  expect(buttons(chat.host)).not.toContain("Yes");
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();

  await chat.close();
});

test("after an explicit opt-out, Turn on renders a ui reply even when the road starts mid-block", async () => {
  localStorage.setItem(approvalsKey, "[]");
  const chat = await open(false, offered);
  const synced = await chat.live.run(chat.backend.sync);
  expect(synced).toEqual({ kind: "synced", plugins: 1, running: 0 });
  chat.write(reply("complete", clipped));

  await expect
    .poll(() => chat.host.querySelector("[data-genui-off]")?.textContent)
    .toBe(
      "The Generative UI plugin draws the ui blocks here, once this browser lets it run.Turn on",
    );
  expect(chat.host.querySelector("[data-genui-off] a")).toBeNull();
  const on = chat.host.querySelector<HTMLButtonElement>("[data-genui-off] button");
  await act(async () => on?.click());

  await expect.poll(() => buttons(chat.host)).toEqual(expect.arrayContaining(["Yes", "No"]));
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
  expect(chat.host.innerText).not.toContain('Card("Pick one"');
  expect(JSON.parse(localStorage.getItem(approvalsKey) ?? "[]")).toEqual(["genui"]);

  chat.write(reply("complete", said));
  await expect.poll(() => chat.host.innerText).not.toContain("a run passed");
  expect(chat.host.querySelector("pre code")).toBeNull();
  expect(buttons(chat.host)).toEqual(expect.arrayContaining(["Yes", "No"]));

  localStorage.removeItem(approvalsKey);
  await chat.close();
});

test("a ui reply draws at once when its chat opens: no blank while code loads", async () => {
  const chat = await open(true);
  chat.write(reply("complete", said));

  // React shows a part that waited on a file only after 300 ms; the plugin's frame comes with the plugin instead
  await new Promise((done) => requestAnimationFrame(done));
  await new Promise((done) => requestAnimationFrame(done));
  expect(chat.host.innerText).toContain("Here is the pick.");
  expect(chat.host.innerText).toContain("Pick one");

  await chat.close();
});
