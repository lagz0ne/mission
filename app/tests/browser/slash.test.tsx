import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { stepOffer } from "@/paseo/suggest";
import { warmChat } from "@/paseo/warm";

import { fakeLink, joined } from "./paseo-side";

// What the box offers while you type, as Paseo's composer: / at the start lists the agent's own
// commands (read once), @ in a word lists files of its folder (the daemon's search; an answer a later
// key made old is dropped). Enter, Tab or a tap puts one in place of the word; Escape closes the list.

/** An agent as the daemon lists it. */
const entry = (id: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title: "m: mission/app",
        status: "idle",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

const listed = {
  agentId: "a1",
  commands: [
    { name: "compact", description: "Compact the context", argumentHint: "" },
    { name: "review", description: "Review a pull request", argumentHint: "<pr>", kind: "skill" },
  ],
  error: null,
  requestId: "r1",
};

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

/** The element `selector` finds in `host`, of type `kind`. */
function the<T extends Element>(host: Element, selector: string, kind: new () => T): T {
  const found = host.querySelector(selector);
  if (!(found instanceof kind)) throw new Error(`no ${selector}`);
  return found;
}

/** Lets the search for "slow" answer: the test calls it after a later key, so that answer is old. */
let answerSlow: () => void = () => undefined;

const slowGate = new Promise<void>((done) => {
  answerSlow = done;
});

/** The daemon's file search: a path for the words; "slow" answers when the test says, "bad" fails. */
const search = async (query: string) => {
  if (query === "bad") throw new Error("Paseo is down");

  if (query === "slow") await slowGate;
  return {
    entries: [
      { path: `src/${query}.ts`, kind: "file" },
      { path: "src", kind: "directory" },
    ],
    error: null,
  };
};

test("/ lists the agent's commands as you type, read once; @ lists files; the keys choose; a failure says why", async () => {
  const calls: string[] = [];
  const fake = fakeLink([entry("a1"), entry("a2")], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (method === "getDirectorySuggestions") return search(String(Object(args[0]).query));
      if (method === "listProviderModels") return { provider: "claude", models: [] };
      if (JSON.stringify(args).includes("a2")) throw new Error("Paseo is down");
      return listed;
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <div data-chat="a1">
          <Composer agent="a1" />
        </div>
        <div data-chat="a2">
          <Composer agent="a2" />
        </div>
      </ScopeProvider>,
    ),
  );
  const chat = the(host, '[data-chat="a1"]', HTMLDivElement);
  const text = the(chat, "textarea", HTMLTextAreaElement);
  const hints = () => [...chat.querySelectorAll("[data-hint]")].map((one) => one.textContent);
  const commands = () => calls.filter((one) => one.startsWith("listCommands"));

  // nothing shows until you type it
  expect(chat.querySelector("[role=listbox]")).toBeNull();
  expect(text.placeholder).toBe("Message, @files, /commands");

  await userEvent.type(text, "/");
  await expect.poll(hints).toEqual(["/compactCompact the context", "/reviewReview a pull request"]);
  expect(commands()).toEqual(['listCommands [{"agentId":"a1"}]']);

  // the keys move in the list and choose
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .poll(() => chat.querySelector("[data-hint][aria-selected=true]")?.textContent)
    .toBe("/reviewReview a pull request");
  await userEvent.keyboard("{Enter}");
  expect(text.value).toBe("/review ");
  await expect.poll(() => chat.querySelector("[role=listbox]")).toBeNull();

  // the words narrow it; read once; Escape closes it
  await userEvent.clear(text);
  await userEvent.type(text, "/co");
  await expect.poll(hints).toEqual(["/compactCompact the context"]);
  expect(commands()).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => chat.querySelector("[role=listbox]")).toBeNull();
  expect(await live.run(stepOffer, { input: 1 })).toEqual({ kind: "none" });

  // @ in a word: the files of the agent's folder; an answer a later key made old is dropped
  await userEvent.clear(text);
  await userEvent.type(text, "see @slow");
  await userEvent.type(text, "x");
  await expect.poll(hints).toEqual(["src/slowx.ts", "src/"]);
  answerSlow();
  await new Promise((done) => setTimeout(done, 200));
  expect(hints()).toEqual(["src/slowx.ts", "src/"]);
  the(chat, "[data-hint]", HTMLButtonElement).click();
  expect(text.value).toBe("see @src/slowx.ts ");
  expect(calls).toContain(
    'getDirectorySuggestions [{"query":"slow","cwd":"/repo","includeFiles":true,"includeDirectories":true,"matchMode":"fuzzy","limit":20}]',
  );

  // a search that fails says why
  await userEvent.type(text, "@bad");
  await expect.poll(() => chat.textContent).toContain("Paseo is down");

  // commands that do not come say why
  const other = the(host, '[data-chat="a2"]', HTMLDivElement);
  await userEvent.type(the(other, "textarea", HTMLTextAreaElement), "/");
  await expect.poll(() => other.textContent).toContain("Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a chat reads ahead what its box shows: the models, the agent's commands and its folder's files", async () => {
  const calls: string[] = [];
  const fake = fakeLink([entry("a1")], false, {
    call: async (method, args) => {
      calls.push(method);
      if (method === "getDirectorySuggestions") return search(String(Object(args[0]).query));
      if (method === "listProviderModels") return { provider: "claude", models: [] };
      return listed;
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  expect(await live.run(warmChat, { input: { agent: "none", project: "", slug: "" } })).toEqual({
    kind: "none",
  });
  // once the agents are listed (a run before that reads nothing)
  await expect
    .poll(() => live.run(warmChat, { input: { agent: "a1", project: "", slug: "" } }))
    .toEqual({ kind: "warmed", agent: "a1" });
  // the config comes with the models: its pins put them in order
  expect(calls.toSorted()).toEqual([
    "getDaemonConfig",
    "getDirectorySuggestions",
    "listCommands",
    "listProviderModels",
  ]);

  // again: all kept, nothing read
  await live.run(warmChat, { input: { agent: "a1", project: "", slug: "" } });
  expect(calls).toHaveLength(4);

  await live.close();
});
