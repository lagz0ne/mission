import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import { chatPage } from "./chat-page";
import { fakeLink, joined } from "./paseo-side";

// Back to the newest (the human, 12-13: "scroll to bottom", "on enter, need to reveal the latest message"): scrolled up
// a screen, a button goes down to the newest line; a message sent goes down there too.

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

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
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

/** The newest page: sixty of the agent's words, more than a screen holds. */
const page = JSON.parse(
  JSON.stringify({
    entries: Array.from({ length: 60 }, (_, at) => ({
      seqStart: at + 1,
      timestamp: `t${at + 1}`,
      item: {
        type: "assistant_message",
        text: `Line ${at + 1}, said at some length to fill the chat.`,
      },
    })),
    endCursor: { epoch: "e1", seq: 60 },
    reset: false,
    hasOlder: false,
  }),
);

test("scrolled up a screen, a button goes down to the newest; a message sent goes down there too", async () => {
  const fake = fakeLink([entry], false, { timeline: async () => page });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;height:480px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.textContent).toContain("Line 60");
  await chatPage(host);
  const scroller = host.querySelector<HTMLElement>("[data-scroller]");
  const back = host.querySelector<HTMLButtonElement>("[aria-label='Go to the newest']");
  if (!scroller || !back) throw new Error("no scroller or button");
  // what style.css gives them (no stylesheet in a test): a reversed list that scrolls, in a column
  const wrap = scroller.parentElement;
  if (wrap) wrap.style.cssText = "display:flex;flex-direction:column;flex:1;min-height:0";
  scroller.style.cssText =
    "display:flex;flex-direction:column-reverse;overflow:auto;flex:1;min-height:0";

  // at the newest, no button (style.css is not in a test: the mark that shows it is); a screen up, it shows; a tap
  // goes back down and it goes
  const away = () => scroller.parentElement?.hasAttribute("data-away");
  expect(back.className).toContain("hidden");
  expect(back.className).toContain("group-data-away/scroll:grid");
  expect(away()).toBe(false);
  // the mark is one frame after the scroll: a busy box can take more than the poll's 1 s for it
  scroller.scrollTop = -2000;
  await expect.poll(away, { timeout: 5_000 }).toBe(true);
  back.click();
  await expect.poll(() => scroller.scrollTop, { timeout: 3_000 }).toBeGreaterThan(-2);
  await expect.poll(away, { timeout: 5_000 }).toBe(false);

  // up again, then a message: the chat goes down to it
  scroller.scrollTop = -2000;
  await expect.poll(away, { timeout: 5_000 }).toBe(true);
  const text = host.querySelector("textarea");
  if (!text) throw new Error("no box");
  text.value = "Go on";
  await act(async () => text.form?.requestSubmit());
  await expect.poll(() => fake.sent).toEqual(["a1: Go on"]);
  await expect.poll(() => scroller.scrollTop, { timeout: 3_000 }).toBeGreaterThan(-2);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
