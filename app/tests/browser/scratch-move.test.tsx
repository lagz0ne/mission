import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { handOver } from "@/board/hand-over";
import { newDraft } from "@/board/new-draft";
import { newOpen } from "@/board/new-mission";
import { paseo } from "@/paseo";
import { AgentMenu } from "@/paseo/agent-menu";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

// A scratch chat moves out from its menu (the human, 12-16: "scratch-move: yes, both from the chat's menu"): to a
// project's Chats, a new agent in that folder gets the whole chat and the scratch chat is archived; to a mission, the
// New mission dialog opens for it, and once the lead is there it gets the chat and the scratch chat is archived.

/** An agent as the daemon lists it. */
const row = (id: string, title: string, cwd: string, labels: Record<string, string>) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title,
        status: "idle",
        provider: "claude",
        workspaceId: "w1",
        cwd,
        createdAt: "2026-12-16T01:00:00Z",
        updatedAt: "2026-12-16T01:00:00Z",
        requiresAttention: false,
        labels,
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

const scratch = row("s1", "Try a regex", "/scratch/s1", { purpose: "scratch" });
const plain = row("a1", "Fix the docs", "/repo", {});

const lead = row("l9", "m: mission/m9", "/repo", {
  role: "lead",
  project: "mission",
  mission: "m9",
});

const attachment = { type: "text", mimeType: "text/plain", text: "the chat so far" };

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

/** A tab whose Paseo lists `rows`; `calls` gets each daemon call, `went` each page the tab goes to. */
async function tabWith(rows: Parameters<typeof fakeLink>[0], down: () => boolean = () => false) {
  const calls: string[] = [];
  const went: string[] = [];
  const answers: Record<string, unknown> = {
    buildAgentForkContext: { attachment },
    createAgent: { id: "n1" },
    sendAgentMessage: { accepted: true },
    archiveAgent: { archivedAt: "t" },
  };

  const fake = fakeLink(rows, false, {
    call: async (method, args) => {
      if (down()) throw new Error("Paseo is down");
      calls.push(`${method} ${JSON.stringify(args)}`);
      return answers[method];
    },
  });
  const backend = paseo({ store: localStorage, go: (href) => went.push(href) });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  return { live, calls, went };
}

/** The menu of agent `id` in the tab. */
async function menu(live: Awaited<ReturnType<typeof tabWith>>["live"], id: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <AgentMenu agent={id} />
      </ScopeProvider>,
    ),
  );

  host.querySelector<HTMLElement>('summary[aria-label="Agent"]')?.click();
  return {
    host,
    button: (label: string) => {
      const found = [...host.querySelectorAll("button")].find((one) => one.textContent === label);
      if (!found) throw new Error(`no ${label}`);
      return found;
    },
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("a scratch chat moves to a project's folder from its menu: the whole chat goes along, the scratch chat is archived; a failure says why", async () => {
  let down = false;
  const { live, calls, went } = await tabWith([scratch, plain], () => down);
  const plainMenu = await menu(live, "a1");
  const scratchMenu = await menu(live, "s1");

  // only a scratch chat has the moves
  await expect
    .poll(() => scratchMenu.host.querySelector("input[name='folder']") !== null)
    .toBe(true);
  expect(plainMenu.host.querySelector("input[name='folder']")).toBeNull();
  expect(plainMenu.host.textContent).not.toContain("Move to a mission");

  const folder = scratchMenu.host.querySelector<HTMLInputElement>("input[name='folder']");
  if (!folder) throw new Error("no folder box");
  folder.value = "/repo";
  scratchMenu.button("Move").click();
  await expect.poll(() => went).toEqual(["/chats/n1"]);
  expect(calls[0]).toBe('buildAgentForkContext ["s1",{}]');
  expect(calls[1]).toContain('"provider":"claude"');
  expect(calls[1]).toContain('"cwd":"/repo"');
  expect(calls[1]).toContain(JSON.stringify([attachment]));
  expect(calls[1]).toContain("/scratch/s1");
  expect(calls[2]).toBe('archiveAgent ["s1"]');

  down = true;
  scratchMenu.button("Move").click();
  await expect
    .poll(() => scratchMenu.host.querySelector('[role="alert"]')?.textContent ?? "")
    .toContain("Paseo is down");

  await plainMenu.close();
  await scratchMenu.close();
  await live.close();
});

test("Move to a mission opens New mission for the scratch chat; once the lead is there it gets the chat, and the scratch chat is archived", async () => {
  const { live, calls } = await tabWith([scratch, plain, lead]);
  const scratchMenu = await menu(live, "s1");

  await expect.poll(() => scratchMenu.host.textContent ?? "").toContain("Move to a mission");
  scratchMenu.button("Move to a mission").click();
  await expect.poll(() => live.controller(newOpen).get()).toBe(true);
  expect(live.controller(newDraft).get().from).toBe("s1");

  // the mission is made and its lead is up: the hand-over
  expect(
    await live.run(handOver, { input: { project: "mission", slug: "m9", from: "s1" } }),
  ).toEqual({
    kind: "handed",
    lead: "l9",
  });
  expect(calls).toEqual([
    'buildAgentForkContext ["s1",{}]',
    `sendAgentMessage ["l9","This mission started from a scratch chat, \\"Try a regex\\". Its conversation is attached; what it wrote is in /scratch/s1.",{"attachments":${JSON.stringify([attachment])}}]`,
    'archiveAgent ["s1"]',
  ]);

  // no such lead: it says so, and nothing is sent
  expect(
    await live.run(handOver, { input: { project: "mission", slug: "m8", from: "s1" } }),
  ).toEqual({
    kind: "failed",
    error: "The scratch chat or the new lead is not listed",
  });
  expect(calls.length).toBe(3);

  await scratchMenu.close();
  await live.close();
});
