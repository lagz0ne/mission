import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { OutgoingRows } from "@/paseo/outgoing";

import { fakeLink, joined } from "./paseo-side";

// What the human can put in a message, as in Paseo's composer: text, images from a file or a paste,
// and while the agent works, a stop, a message now or one after the turn.

/** The agent as the daemon lists it. */
const entry = (status: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "m: mission/app",
        status,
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

/** A one-pixel PNG, as a file the human picks. */
const png = new File(
  [Uint8Array.from(atob("iVBORw0KGgo="), (one) => one.charCodeAt(0))],
  "dot.png",
  {
    type: "image/png",
  },
);

/** The human picks `files` in the picker. */
function pick(picker: HTMLInputElement, files: readonly File[]) {
  const picked = new DataTransfer();
  for (const file of files) picked.items.add(file);
  picker.files = picked.files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The element `selector` finds in `host`, of type `kind`. */
function the<T extends Element>(host: Element, selector: string, kind: new () => T): T {
  const found = host.querySelector(selector);
  if (!(found instanceof kind)) throw new Error(`no ${selector}`);
  return found;
}

test("images from a file and a paste, and a text file, go on the message; while the agent works it can stop or wait its turn", async () => {
  const calls: string[] = [];
  let down = false;
  const notes = {
    type: "uploaded_file" as const,
    id: "up1",
    fileName: "notes.txt",
    mimeType: "text/plain",
    size: 5,
    path: "/home/uploads/up1/notes.txt",
  };
  const fake = fakeLink([entry("running")], false, {
    upload: async () => ({ requestId: "r1", file: notes, error: null }),
    call: async (method, args) => {
      if (down) throw new Error("Paseo is down");
      // the chat's sub-agents, read for the strip over the box: none here, and not a call this test checks
      if (method === "listProviderSubagents") return { subagents: [] };
      // the jobs list reads its jobs while it shows (p-jobs): not what this test counts
      if (method === "listAgentBackgroundWork") return [];

      // the id the tab gives each message (sending.ts) is new each time: its shape is checked, then it is left out
      const id: unknown = JSON.parse(JSON.stringify(args.at(-1) ?? {})).messageId;
      if (id !== undefined) expect(id).toMatch(/^mission-human-[0-9a-f-]{36}$/);
      calls.push(`${method} ${JSON.stringify(args).replace(/,"messageId":"[^"]*"/, "")}`);
      return undefined;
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
        <OutgoingRows agent="a1" />
        <Composer agent="a1" />
      </ScopeProvider>,
    ),
  );
  const text = the(host, "textarea", HTMLTextAreaElement);

  // a file, then a paste, then one taken off
  const picker = the(host, 'input[type="file"]', HTMLInputElement);
  pick(picker, [png, new File(["notes"], "notes.txt", { type: "text/plain" })]);
  await expect.poll(() => host.querySelectorAll("[data-picture]").length).toBe(1);
  await expect.poll(() => host.querySelector("[data-box-file=ready]")?.textContent).toContain("notes.txt");

  expect(the(host, "[data-picture] img", HTMLImageElement).alt).toBe("dot.png");
  expect(host.querySelector("[data-picture]")?.textContent).toContain("dot.png");

  const pasted = new DataTransfer();
  pasted.items.add(png);
  text.dispatchEvent(new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true }));
  await expect.poll(() => host.querySelectorAll("[data-picture]").length).toBe(2);
  the(host, '[data-picture] button[aria-label="Remove the image"]', HTMLButtonElement).click();
  await expect.poll(() => host.querySelectorAll("[data-picture]").length).toBe(1);

  // after the turn, with the image and the file; then both are gone from the box
  await expect.poll(() => host.querySelector('[aria-label="Stop"]')).not.toBeNull();
  text.value = "Look at this";
  the(host, '[aria-label="Send after this turn"]', HTMLButtonElement).click();
  await expect
    .poll(() => calls)
    .toEqual([
      `sendAgentMessage ["a1","Look at this",{"images":[{"mimeType":"image/png","data":"iVBORw0KGgo="}],"attachments":[${JSON.stringify(notes)}],"activeTurnBehavior":"queue"}]`,
    ]);
  await expect.poll(() => host.querySelectorAll("[data-picture]").length).toBe(0);
  expect(host.querySelector("[data-box-file]")).toBeNull();

  await expect.poll(() => host.querySelector('[aria-label="Stop"]')).not.toBeNull();
  the(host, '[aria-label="Stop"]', HTMLButtonElement).click();
  await expect.poll(() => calls.at(-1)).toBe('cancelAgent ["a1"]');

  // Paseo down: the stop and the image say so, and the image stays on
  down = true;
  the(host, '[aria-label="Stop"]', HTMLButtonElement).click();
  await expect.poll(() => host.textContent).toContain("Not stopped: Paseo is down");
  pick(picker, [png]);
  await expect.poll(() => host.querySelectorAll("[data-picture]").length).toBe(1);
  text.value = "Again";
  the(host, '[aria-label="Send"]', HTMLButtonElement).click();
  await expect
    .poll(() => host.querySelector<HTMLElement>("[role=alert] p")?.title)
    .toContain("Paseo is down");
  // the failed message stands in the chat with its picture; Edit puts both back in the box
  const failed = host.querySelector("[role=alert]")?.closest("[data-outgoing]");
  expect(failed?.textContent).toContain("Again");
  expect(failed?.querySelectorAll("[data-sent-file=image]")).toHaveLength(1);
  // the queued one before it still says so, until its line comes
  expect(
    host.querySelector("[data-waits=queued]")?.closest("[data-outgoing]")?.textContent,
  ).toContain("Look at this");
  expect(host.querySelectorAll("[data-picture]").length).toBe(0);

  the(host, "[data-edit]", HTMLButtonElement).click();
  await expect.poll(() => text.value).toBe("Again");
  expect(host.querySelectorAll("[data-picture]")).toHaveLength(1);
  await expect.poll(() => host.querySelector('[aria-label="Stop"]')).not.toBeNull();

  // the agent is idle: no stop, no wait
  fake.tell({ kind: "upsert", entry: entry("idle") });
  await expect.poll(() => host.querySelector('[aria-label="Stop"]')).toBeNull();
  await expect.poll(() => host.querySelector('[aria-label="Send after this turn"]')).toBeNull();

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
