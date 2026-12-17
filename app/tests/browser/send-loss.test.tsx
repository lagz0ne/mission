import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { pictures, say } from "@/paseo/feed";

import { fakeLink, joined } from "./paseo-side";

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => undefined,
  api: () => JSON.parse("{}"),
};

async function open(lost = false) {
  const calls: string[] = [];
  const reply = Promise.withResolvers<void>();
  const entry = JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "Working",
        status: "running",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        labels: {},
        requiresAttention: false,
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      if (method === "listProviderSubagents") return { subagents: [] };
      if (method !== "sendAgentMessage") return [];
      calls.push(String(args[1]));
      return reply.promise;
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const lostReply = preset(say, async (_, { input }) => {
    calls.push(input.text);
    await reply.promise;
    throw new Error("TransportFailed");
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon), ...(lost ? [lostReply] : [])],
  });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (agent?: string) =>
    act(async () => {
      root.render(
        <ScopeProvider scope={live}>{agent ? <Composer agent={agent} /> : null}</ScopeProvider>,
      );
    });
  await show("a1");
  await expect.poll(() => host.querySelector('[name="queue"]')).toBeTruthy();

  const field = () => {
    const text = host.querySelector("textarea");
    if (!text) throw new Error("Missing composer");
    return text;
  };
  const type = async (value: string) =>
    act(async () => {
      const box = field();
      box.value = value;
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const send = () => field().form?.requestSubmit();
  const pending = () => host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.disabled;
  const close = async () => {
    reply.resolve();
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return { live, host, field, type, show, send, pending, calls, reply, close };
}

test("send keeps the text until acknowledgement and guards Enter and queue on remount", async () => {
  const ui = await open();
  try {
    await ui.type("  pending  ");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["pending"]);
    expect(ui.field().value).toBe("  pending  ");
    expect(ui.pending()).toBe(true);
    expect(ui.host.querySelector<HTMLButtonElement>('[name="queue"]')?.disabled).toBe(true);

    await ui.show();
    await ui.show("a1");
    expect(ui.field().value).toBe("  pending  ");
    await act(async () => {
      ui.send();
      ui.field().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });
    ui.reply.resolve();
    await expect.poll(() => ui.field().value).toBe("");
    expect(ui.calls).toEqual(["pending"]);
  } finally {
    await ui.close();
  }
});

test("send clears only acknowledged text and images, preserving the next draft", async () => {
  const ui = await open();
  try {
    const images = ui.live.controller(pictures);
    const first = { mimeType: "image/png", data: "AA==" };
    const next = { mimeType: "image/png", data: "AQ==" };
    images.set({ a1: [first] });
    await ui.type("first");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["first"]);

    await ui.type("second");
    images.set({ a1: [first, next] });
    ui.reply.resolve();
    await expect.poll(() => ui.pending()).toBe(false);
    expect(ui.field().value).toBe("second");
    expect(images.get().a1).toEqual([next]);
  } finally {
    await ui.close();
  }
});

test("a rejected send keeps the original accessible beside newer input", async () => {
  const ui = await open();
  try {
    await ui.type("first");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["first"]);
    await ui.type("second");
    ui.reply.reject(new Error("Unavailable"));

    await expect.poll(() => ui.host.textContent).toContain("Unavailable");
    expect(ui.field().value).toBe("second");
    expect(ui.host.textContent).toContain("first");
    expect(ui.host.querySelector("[role=alert]")?.textContent).toContain("Delivery unconfirmed");
    expect(ui.calls).toEqual(["first"]);
  } finally {
    await ui.close();
  }
});

test("a lost send reply leaves delivery unconfirmed only in the original chat", async () => {
  const ui = await open(true);
  try {
    await ui.type("first");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["first"]);
    await ui.show("a2");
    expect(ui.field().value).toBe("");
    await ui.type("another agent");
    ui.reply.resolve();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(ui.field().value).toBe("another agent");
    expect(ui.host.textContent).not.toContain("Delivery unconfirmed");

    await ui.show("a1");
    await expect.poll(() => ui.host.textContent).toContain("Delivery unconfirmed");
    expect(ui.field().value).toBe("first");
    expect(ui.pending()).toBe(false);
    expect(ui.calls).toEqual(["first"]);
  } finally {
    await ui.close();
  }
});
