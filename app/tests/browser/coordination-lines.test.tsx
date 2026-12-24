import { coordination, managerUpdate } from "@repo/shared/manager-send.ts";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// The human, 12-24: "The inner message, coordinator message on the project manager should be displayed differently,
// don't display those as my message", and "Should be the same to other message sending from doer to lead, might be
// different icon". The coordinator's wake and a lead's coordination, from history and live, show as the same shut row
// a doer's message has, under their sender; only the human's own words are theirs, with rewind and copy.
// With VITE_SHOT set (its value names the shots): dark shots of the chat, shut and open, in .shots/coordination/
// (gitignored).

const tag = import.meta.env.VITE_SHOT ?? "";

const shot = async (name: string, element: HTMLElement) => {
  if (!tag) return;
  await browser.screenshot({ path: `../../.shots/coordination/${tag}-${name}.png`, element });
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

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "Project chat",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-24T10:00:00Z",
      updatedAt: "2026-12-24T12:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "alpha", mission: "reporter" },
      pendingPermissions: [],
    },
    project: { projectName: "alpha" },
  }),
);

const coord = (text: string, now = false) =>
  coordination("alpha/muke-zamur", { p: "alpha", s: "levuh-r" }, text, {
    own: false,
    fyi: false,
    now,
    remote: false,
  }) ?? "";

const doer = {
  type: "tool_call",
  callId: "paseo-agent-message:c4",
  name: "agent_message",
  status: "completed",
  error: null,
  detail: {
    type: "plain_text",
    label: "bugee doer",
    text: "Doer: shipped `abc`.\n\n- first\n- second",
  },
  agentMessage: {
    event: "message",
    sender: { id: "d1", title: "bugee doer" },
    text: "Doer: shipped `abc`.\n\n- first\n- second",
  },
};

const history: [number, object][] = [
  [1, { type: "user_message", text: "Fix the login error.", messageId: "u1" }],
  [2, { type: "user_message", text: managerUpdate("alpha"), messageId: "u2" }],
  [
    3,
    {
      type: "user_message",
      text: coord("Please rebase on **main**.\n\n- one\n- two"),
      messageId: "u3",
    },
  ],
  [4, doer],
  [
    5,
    {
      type: "user_message",
      text: "Project coordination only matters if the leads agree.",
      messageId: "u5",
    },
  ],
  [6, { type: "assistant_message", text: "Noted." }],
];

const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Project chat on a fake daemon: its history read, then each item `emit` streams live; dark, at this width. */
async function mount(width: number) {
  await browser.viewport(width, 900);
  const listeners = new Set<(message: TimelineMessage) => void>();
  const fake = fakeLink([entry], false, {
    timeline: async () =>
      JSON.parse(
        JSON.stringify({
          entries: history.map(([seq, item]) => ({ seqStart: seq, timestamp: `t${seq}`, item })),
          endCursor: { epoch: "e1", seq: 6 },
          reset: false,
          hasOlder: false,
        }),
      ),
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  document.documentElement.classList.add("dark");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  host.className = "bg-background text-foreground";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.textContent).toContain("Noted.");
  await expect.poll(() => listeners.size).toBeGreaterThan(0);

  const emit = async (seq: number, item: object) => {
    const message: TimelineMessage = JSON.parse(
      JSON.stringify({
        type: "agent_stream",
        payload: {
          agentId: "a1",
          event: { type: "timeline", provider: "claude", item },
          timestamp: `t${seq}`,
          seq,
          epoch: "e1",
        },
      }),
    );
    listeners.forEach((listener) => listener(message));
    await frames();
  };
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    document.documentElement.classList.remove("dark");
    await live.close();
  };
  return { host, emit, close };
}

const box = (one: Element) => one.getBoundingClientRect();

/** Only the human's own words, each with its rewind and copy; no row of another is theirs or has their actions. */
function onlyMine(host: HTMLElement, peers: readonly HTMLDetailsElement[]) {
  expect(
    [...host.querySelectorAll("[data-you] [data-said]")].map((one) => one.textContent),
  ).toEqual(["Fix the login error.", "Project coordination only matters if the leads agree."]);
  expect(host.querySelectorAll("[aria-label='Rewind to before this message']")).toHaveLength(2);
  expect(host.querySelectorAll("[aria-label='Copy message']")).toHaveLength(2);
  expect(peers.map((row) => row.closest("[data-you]") ?? row.querySelector("button"))).toEqual(
    peers.map(() => null),
  );
}

/** The coordination row is the doer's row: the same classes, height, left edge and width; only its icon differs. */
function sameRow(lead: HTMLDetailsElement, doerRow: HTMLDetailsElement) {
  expect(lead.className).toBe(doerRow.className);
  expect(lead.querySelector("summary svg")?.classList.contains("lucide-network")).toBe(true);
  expect(doerRow.querySelector("summary svg")?.classList.contains("lucide-bot")).toBe(true);
  expect(lead.querySelector("summary svg")?.getAttribute("aria-hidden")).toBe("true");
  expect([box(lead).height, box(lead).left, box(lead).width]).toEqual([
    box(doerRow).height,
    box(doerRow).left,
    box(doerRow).width,
  ]);
}

for (const width of [390, 1400]) {
  test(`at ${width}px: the coordinator's wake and a lead's coordination are shut rows under their sender, as a doer's message, never the human's`, async () => {
    const { host, emit, close } = await mount(width);
    // live: a coordination and the wake again, as Paseo streams them
    await emit(7, { type: "user_message", text: coord("stop the deploy", true), messageId: "u7" });
    await emit(8, { type: "user_message", text: managerUpdate("alpha"), messageId: "u8" });

    const peers = () => [...host.querySelectorAll<HTMLDetailsElement>("details[data-peer]")];
    await expect.poll(() => peers().length).toBe(5);
    onlyMine(host, peers());

    // each under its sender, its kind in words, shut; a coordination's head line is not shown
    expect(
      peers().map((one) => [
        one.querySelector("[data-peer-from]")?.textContent,
        one.dataset.peer,
        one.open,
      ]),
    ).toEqual([
      ["Project coordinator", "coordination", false],
      ["alpha/muke-zamur", "coordination", false],
      ["bugee doer", "message", false],
      ["alpha/muke-zamur", "coordination", false],
      ["Project coordinator", "coordination", false],
    ]);
    expect(host.textContent).not.toContain("Coordination from the lead of");

    const [, lead, doerRow] = peers();
    if (!lead || !doerRow) throw new Error("no rows");
    sameRow(lead, doerRow);
    expect(box(lead).height).toBeLessThan(60);
    await shot(`${width}-shut`, host);

    // both open the same way: the text as markdown under a line, at the same left edge and width
    await act(async () => {
      lead.querySelector("summary")?.click();
      doerRow.querySelector("summary")?.click();
    });
    expect([lead.open, doerRow.open]).toEqual([true, true]);
    expect([...lead.querySelectorAll("li")].map((one) => one.textContent)).toEqual(["one", "two"]);
    expect(lead.querySelector("strong")?.textContent).toBe("main");
    expect([...doerRow.querySelectorAll("li")].map((one) => one.textContent)).toEqual([
      "first",
      "second",
    ]);
    expect([box(lead).left, box(lead).width]).toEqual([box(doerRow).left, box(doerRow).width]);
    expect(lead.lastElementChild?.className).toBe(doerRow.lastElementChild?.className);
    await shot(`${width}-open`, host);

    await close();
  });
}

test("a copied coordination followed by my question stays mine, including the sent file", async () => {
  const { host, emit, close } = await mount(390);
  try {
    const text = coord("Build passed.") + "\n\nWhy did this fail on my phone?";
    await emit(7, {
      type: "user_message",
      text,
      clientMessageId: "mission-human-7",
      messageId: "u7",
    });
    await emit(8, {
      type: "user_message",
      text,
      messageId: "u8",
      images: [
        { id: "img", fileName: "proof.png", mimeType: "image/png", path: "/uploads/img", size: 10 },
      ],
    });

    await expect.poll(() => host.querySelectorAll("[data-you]").length).toBe(4);
    expect(
      [...host.querySelectorAll("[data-you] [data-said]")].slice(-2).map((one) => one.textContent),
    ).toEqual([text, text]);
    expect(host.querySelectorAll("[data-you] [data-sent-file]")).toHaveLength(1);
  } finally {
    await close();
  }
});

test("a live agent_message carrying coordination shows the lead and only the body", async () => {
  const { host, emit, close } = await mount(390);
  try {
    const text = coord("Check **the build**.");
    await emit(7, {
      ...doer,
      callId: "paseo-agent-message:c7",
      detail: { ...doer.detail, text },
      agentMessage: { ...doer.agentMessage, text },
    });

    const rows = () => host.querySelectorAll<HTMLDetailsElement>("details[data-peer]");
    await expect.poll(() => rows().length).toBe(4);
    const row = rows().item(3);
    expect(row.dataset.peer).toBe("coordination");
    expect(row.querySelector("[data-peer-from]")?.textContent).toBe("alpha/muke-zamur");
    sameRow(row, rows().item(2));
    await act(async () => row.querySelector("summary")?.click());
    expect(row.querySelector("strong")?.textContent).toBe("the build");
    expect(row.textContent).not.toContain("Coordination from the lead of");
  } finally {
    await close();
  }
});
