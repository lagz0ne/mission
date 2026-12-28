import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { pictures, say } from "@/paseo/feed";
import { OutgoingRows } from "@/paseo/outgoing";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("No subscriptions here");
  },
  api: () => JSON.parse("{}"),
};

async function open(lost = false) {
  const calls: string[] = [];
  const options: unknown[] = [];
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
      options.push(args[2]);
      return calls.length === 1 ? reply.promise : undefined;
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
        <ScopeProvider scope={live}>
          {agent ? (
            <>
              <OutgoingRows agent={agent} />
              <Composer agent={agent} />
            </>
          ) : null}
        </ScopeProvider>,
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
  // the message is on its way: its quiet mark in the chat (outgoing.tsx)
  const pending = () => !!host.querySelector("[data-sending]");
  const locked = () => host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.disabled;
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`[data-${name}]`);
  const close = async () => {
    reply.resolve();
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return {
    live,
    host,
    field,
    type,
    show,
    send,
    pending,
    locked,
    button,
    calls,
    options,
    reply,
    close,
  };
}

test("a sent message stands in the chat until acknowledged, through a remount; an empty Enter or queue sends nothing", async () => {
  const ui = await open();
  try {
    await ui.type("  pending  ");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["pending"]);
    expect(ui.host.querySelector("[data-outgoing] [data-said]")?.textContent).toBe("pending");
    expect(ui.field().value).toBe("");
    expect(ui.pending()).toBe(true);
    expect(ui.locked()).toBe(false);
    expect(ui.host.querySelector('[aria-label="Stop"]')).toBeNull();

    await ui.show();
    await ui.show("a1");
    expect(ui.host.querySelector("[data-outgoing] [data-said]")?.textContent).toBe("pending");
    expect(ui.field().value).toBe("");
    await act(async () => {
      ui.send();
      ui.field().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });
    ui.reply.resolve();
    await expect.poll(() => ui.pending()).toBe(false);
    expect(ui.field().value).toBe("");
    expect(ui.calls).toEqual(["pending"]);
    expect(ui.host.querySelectorAll("[data-outgoing]")).toHaveLength(1);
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
    images.set({ a1: [...(images.get().a1 ?? []), next] });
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

    // the raw reason is in the message's title; its words stay plain
    await expect
      .poll(() => ui.host.querySelector<HTMLElement>("[data-trouble] p")?.title)
      .toContain("Unavailable");
    expect(ui.field().value).toBe("second");
    expect(ui.host.textContent).toContain("first");
    expect(ui.host.querySelector("[role=alert]")?.textContent).toContain("Could not confirm");
    expect(
      ui.host.querySelector("[data-trouble]")?.closest("[data-outgoing]")?.textContent,
    ).toContain("first");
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
    expect(ui.host.textContent).not.toContain("Could not confirm");

    await ui.show("a1");
    await expect.poll(() => ui.host.textContent).toContain("Could not confirm");
    expect(
      ui.host.querySelector("[data-trouble]")?.closest("[data-outgoing]")?.textContent,
    ).toContain("first");
    await act(async () => ui.button("edit")?.click());
    expect(ui.field().value).toBe("first");
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
    expect(ui.calls).toEqual(["first"]);
  } finally {
    await ui.close();
  }
});

test("a failed send keeps its own images out of the next draft until explicitly resolved", async () => {
  const ui = await open();
  try {
    const images = ui.live.controller(pictures);
    const first = { mimeType: "image/png", data: "AA==" };
    const second = { mimeType: "image/png", data: "AQ==" };
    images.set({ a1: [first] });
    await ui.type("first");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["first"]);

    await ui.type("second");
    images.set({ a1: [...(images.get().a1 ?? []), second] });
    ui.reply.reject(new Error("Unavailable"));
    // the raw reason is in the message's title; its words stay plain
    await expect
      .poll(() => ui.host.querySelector<HTMLElement>("[data-trouble] p")?.title)
      .toContain("Unavailable");
    if (import.meta.env.VITE_SHOT) {
      await page.viewport(390, 700);
      await page.screenshot({ path: "../../.shots/send-unconfirmed.png" });
    }

    expect(
      ui.host.querySelector("[data-trouble]")?.closest("[data-outgoing]")?.textContent,
    ).toContain("first");
    expect(ui.button("edit")?.disabled).toBe(true);

    await act(async () => ui.button("remove")?.click());
    expect(ui.calls).toEqual(["first"]);
    expect(ui.field().value).toBe("second");
    expect(images.get().a1).toEqual([second]);
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["first", "second"]);
    expect(ui.options).toEqual([
      expect.objectContaining({ images: [first] }),
      expect.objectContaining({ images: [second] }),
    ]);
  } finally {
    await ui.close();
  }
});

test("retyping the same words while sending leaves the new draft alone", async () => {
  const ui = await open();
  try {
    await ui.type("again");
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["again"]);

    await ui.type("");
    await ui.type("again");
    ui.reply.resolve();
    await expect.poll(() => ui.pending()).toBe(false);
    expect(ui.field().value).toBe("again");
    expect(ui.calls).toEqual(["again"]);
  } finally {
    await ui.close();
  }
});

test("a pending image read blocks both immediate send and editing an unconfirmed message", async () => {
  const ui = await open();
  const held: FileReader[] = [];
  const reader = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
    this: FileReader,
  ) {
    held.push(this);
  });
  // The browser's own time to refuse a broken file is not what this test checks.
  const bitmap = vi
    .spyOn(window, "createImageBitmap")
    .mockRejectedValue(new Error("The file is not an image"));
  const paste = () => {
    const files = new DataTransfer();
    files.items.add(new File(["image"], "pic.png", { type: "image/png" }));
    ui.field().dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  };
  // it does not vanish: it stands in the box as a file that is not up, until it is taken off
  const takeOff = async () => {
    const off = () =>
      ui.host.querySelector<HTMLButtonElement>('[data-box-file=failed] [aria-label="Take pic.png off"]');
    await expect.poll(off).not.toBeNull();
    await act(async () => off()?.click());
  };

  try {
    await ui.type("first");
    await act(async () => {
      paste();
      ui.send();
    });
    expect(ui.calls).toEqual([]);
    expect(ui.field().value).toBe("first");
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
    expect(ui.locked()).toBe(true);

    // the picture is read after the browser tries to draw it smaller
    await expect.poll(() => held.length).toBe(1);
    held[0]?.dispatchEvent(new Event("error"));
    await expect.poll(() => ui.locked()).toBe(false);
    await takeOff();
    await act(async () => ui.send());
    await expect.poll(() => ui.calls).toEqual(["first"]);
    ui.reply.reject(new Error("Unavailable"));
    // the raw reason is in the message's title; its words stay plain
    await expect
      .poll(() => ui.host.querySelector<HTMLElement>("[data-trouble] p")?.title)
      .toContain("Unavailable");

    const restore = () => ui.button("edit");
    await act(async () => {
      paste();
      restore()?.click();
    });
    expect(ui.field().value).toBe("");
    expect(restore()?.disabled).toBe(true);
    await expect.poll(() => held.length).toBe(2);
    held[1]?.dispatchEvent(new Event("error"));
    await takeOff();
    await expect.poll(() => restore()?.disabled).toBe(false);
  } finally {
    for (const one of held) one.dispatchEvent(new Event("error"));
    reader.mockRestore();
    bitmap.mockRestore();
    await ui.close();
  }
});
