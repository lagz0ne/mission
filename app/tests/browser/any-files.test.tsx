import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { paseo } from "@/paseo";
import type { UploadFile } from "@/paseo/bridge.server";
import { agents } from "@/paseo/chat";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { hostSaw } from "@/paseo/hosts";
import { running } from "@/paseo/state";
import { planProfile } from "@/paseo/tune";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// The human, 12-25: "The chat accepts only image while we expect to be any files". Any file goes on a message: it goes
// up at once to the Paseo that holds the agent; the message waits for it in the chat and never goes without it.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions here");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const entry = (status: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "Builder",
        status,
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-25T06:00:00Z",
        updatedAt: "2026-12-25T06:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

const page = JSON.parse(
  JSON.stringify({
    entries: [
      {
        seqStart: 1,
        timestamp: "2026-12-25T06:00:01Z",
        item: { type: "assistant_message", text: "Ready." },
      },
    ],
    endCursor: { epoch: "e1", seq: 1 },
    reset: false,
    hasOlder: false,
  }),
);

type Up = { file: UploadFile; server?: string; answer: (failed?: Error) => void };

type Sent = { method: string; text: string; options: Record<string, unknown>; server?: string };

/** The chat of a1 on a fake daemon that holds each upload until the test answers it; each send is taken at once. */
async function open(
  o: { status?: string; server?: string; width?: number; refuse?: () => Error | undefined } = {},
) {
  const ups: Up[] = [];
  const sends: Sent[] = [];
  const listeners = new Set<(message: TimelineMessage) => void>();
  const plain: string[] = [];
  const stops: string[] = [];
  const took = (method: string, args: readonly unknown[], server?: string) => {
    const options = JSON.parse(JSON.stringify(args.at(-1)));
    const text = method === "sendAgentMessage" ? String(args[1]) : String(options.text);
    sends.push({ method, text, options, server });
    const failed = o.refuse?.();
    if (failed) throw failed;
  };
  const fake = fakeLink([entry(o.status ?? "idle")], false, {
    timeline: async () => page,
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: async (_agent, text) => void plain.push(text),
    upload: (_agent, file, server) =>
      new Promise((done, fail) => {
        const at = ups.length + 1;
        const { fileName, mimeType, bytes } = file;
        const stored = {
          type: "uploaded_file" as const,
          id: `up${at}`,
          fileName,
          mimeType,
          size: bytes.length,
        };
        const path = `/${server ?? "home"}/uploads/${at}/${fileName}`;
        ups.push({
          file,
          server,
          answer: (failed) =>
            failed
              ? fail(failed)
              : done({ requestId: "r1", file: { ...stored, path }, error: null }),
        });
      }),
    call: async (method, args, server) => {
      const isSend = method === "sendAgentMessage" || method === "switchAgentProvider";
      if (isSend) took(method, args, server);
      if (method === "cancelAgent") stops.push(String(args[0]));

      return method === "listProviderSubagents" ? { subagents: [] } : [];
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;height:700px;width:${o.width ?? 390}px`;
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" server={o.server} />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.textContent).toContain("Ready.");
  if (o.server) {
    // the linked host's own row of the agent, as its watch gives it
    const seen = { kind: "all" as const, agents: live.resolve(agents) };
    await act(async () => live.run(hostSaw, { input: { server: o.server ?? "", seen } }));
    // and home does not have it
    fake.tell({ kind: "remove", id: "a1" });
    await expect.poll(() => live.resolve(agents)).toEqual([]);
  }
  const field = host.querySelector("textarea");
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]');
  if (!field || !picker) throw new Error("no composer");

  const key = (ctrlKey = false) =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey, bubbles: true }));
  const write = (text: string) => {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const carrying = (files: File[]) => {
    const carried = new DataTransfer();
    files.forEach((file) => carried.items.add(file));
    return carried;
  };
  const close = async () => {
    ups.forEach((one) => one.answer());
    await act(async () => root.unmount());
    host.remove();
    await live.close();
    sessionStorage.removeItem("mission.pending-sends");
  };

  return {
    host,
    field,
    picker,
    ups,
    sends,
    plain,
    stops,
    live,
    key,
    write,
    carrying,
    close,
    pick: (...files: File[]) =>
      act(async () => {
        picker.files = carrying(files).files;
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }),
    send: (text: string, queue = false) =>
      act(async () => {
        write(text);
        key(queue);
      }),
    answer: (at: number, failed?: Error) => act(async () => ups[at]?.answer(failed)),
    chips: () =>
      [...host.querySelectorAll<HTMLElement>("[data-box-file]")].map(
        (one) => `${one.dataset.boxFile}: ${one.innerText.replaceAll(/\s+/g, " ").trim()}`,
      ),
    attached: () =>
      [...host.querySelectorAll("[data-sent-file]")].map((one) => one.getAttribute("aria-label")),
    press: (name: string) =>
      act(async () => {
        const found = [...host.querySelectorAll("button")].find(
          (one) => (one.getAttribute("aria-label") ?? one.textContent) === name,
        );
        if (!found) throw new Error(`no button ${name}`);
        found.click();
      }),
    /** The daemon streams the line of send `at`, as Paseo has it: with no word of its files. */
    line: (at: number) => {
      const item = {
        type: "user_message",
        text: sends[at]?.text,
        messageId: sends[at]?.options.messageId,
      };
      const event = { type: "timeline", provider: "claude", item };
      const payload = {
        agentId: "a1",
        event,
        timestamp: "2026-12-25T06:01:00Z",
        seq: 2 + at,
        epoch: "e1",
      };
      const message: TimelineMessage = JSON.parse(
        JSON.stringify({ type: "agent_stream", payload }),
      );
      return act(async () => listeners.forEach((listener) => listener(message)));
    },
  };
}

const pdf = () => new File(["%PDF-1.7 the content"], "plan.pdf", { type: "application/pdf" });

const png = () => new File([Uint8Array.from([137, 80, 78, 71])], "shot.png", { type: "image/png" });

const paths = (sent?: Sent) =>
  (Array.isArray(sent?.options.attachments) ? sent.options.attachments : []).map((one) => one.path);

const shot = async (name: string) => {
  if (import.meta.env.VITE_SHOT) await browser.screenshot({ path: `../../.shots/${name}.png` });
};

test("+ takes any file: a picture stays a picture, the others go up at once and say so; the message carries both", async () => {
  const ui = await open();
  try {
    expect(ui.picker.accept).toBe("");
    expect(ui.picker.multiple).toBe(true);
    expect(ui.host.querySelector('[aria-label="Add a file"]')).not.toBeNull();

    const svg = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" });
    const heic = new File(["x"], "IMG_1.HEIC", { type: "image/heic" });
    const bare = new File(["all:"], "Makefile");
    await ui.pick(png(), pdf(), svg, heic, bare);
    await expect.poll(() => ui.host.querySelectorAll("[data-picture]").length).toBe(1);
    expect(ui.chips()).toEqual([
      "going: plan.pdf 20 B · Going up…",
      "going: logo.svg 6 B · Going up…",
      "going: IMG_1.HEIC 1 B · Going up…",
      "going: Makefile 4 B · Going up…",
    ]);
    // three at a time; the fourth once one is up
    await expect.poll(() => ui.ups.length).toBe(3);
    await ui.answer(0);
    await expect.poll(() => ui.ups.length).toBe(4);
    for (const at of [1, 2, 3]) await ui.answer(at);
    await expect.poll(() => ui.chips()[0]).toBe("ready: plan.pdf 20 B");
    expect(new TextDecoder().decode(ui.ups[0]?.file.bytes)).toBe("%PDF-1.7 the content");

    await ui.send("Read these");
    await expect.poll(() => ui.sends.length).toBe(1);
    expect(paths(ui.sends[0])).toEqual([
      "/home/uploads/1/plan.pdf",
      "/home/uploads/2/logo.svg",
      "/home/uploads/3/IMG_1.HEIC",
      "/home/uploads/4/Makefile",
    ]);
    expect(ui.sends[0]?.options.images).toHaveLength(1);
    expect(ui.chips()).toEqual([]);

    // The local row knows the picture name. Paseo need not return it.
    const all = ["shot.png", "plan.pdf", "logo.svg", "IMG_1.HEIC", "Makefile"].map(
      (one) => `Attached: ${one}`,
    );
    expect(ui.attached()).toEqual(all);
    await ui.line(0);
    await expect.poll(() => ui.host.querySelector("[data-outgoing]")).toBeNull();
    expect(ui.attached()).toEqual(all.slice(1));
  } finally {
    await ui.close();
  }
});

test("a paste and a drop on the chat take files; a folder is refused in words, and holds the send until it is off", async () => {
  const ui = await open();
  try {
    await act(async () => {
      const clipboardData = ui.carrying([pdf()]);
      ui.field.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    expect(ui.chips()).toHaveLength(1);

    const log = ui.host.querySelector("[data-chat-column]");
    const form = ui.host.querySelector("form");
    const drag = (type: string, dataTransfer: DataTransfer, on: EventTarget | null = log) => {
      const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
      return act(async () => void on?.dispatchEvent(event)).then(() => event.defaultPrevented);
    };
    const two = ui.carrying([new File(["a"], "a.csv"), new File(["b"], "b.zip")]);
    await drag("dragover", two);
    expect(form?.hasAttribute("data-dropping")).toBe(true);
    await shot("any-files-drop-390");
    await drag("drop", two);
    expect(form?.hasAttribute("data-dropping")).toBe(false);
    expect(ui.chips()).toHaveLength(3);

    // beside the chat: nothing is added, and the page stays
    expect(await drag("dragover", two, document.body)).toBe(true);
    expect(await drag("drop", two, document.body)).toBe(true);
    expect(ui.chips()).toHaveLength(3);

    // the browser gives a folder as a file with no type; only its entry says what it is
    const folder = ui.carrying([new File([""], "photos")]);
    const items = [
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true, name: "photos" }) },
    ];
    Object.defineProperty(folder, "items", { value: items });
    await drag("drop", folder);
    expect(ui.chips()[3]).toBe("failed: photos A folder can’t go. Add its files, or a zip.");
    expect(ui.ups).toHaveLength(3);

    await ui.send("Look");
    expect(ui.field.value).toBe("Look");
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
    await ui.press("Take photos off");
    await ui.send("Look");
    expect(ui.host.querySelector("[data-outgoing]")).not.toBeNull();
  } finally {
    await ui.close();
  }
});

test("Send during the upload: the box is free at once, the message waits for its file, and the next one waits behind it", async () => {
  const ui = await open();
  try {
    // the paste and Enter in one tick
    await act(async () => {
      const clipboardData = ui.carrying([pdf()]);
      ui.field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
      ui.write("Read it");
      ui.key();
    });
    expect(ui.field.value).toBe("");
    expect(ui.chips()).toEqual([]);
    expect(ui.attached()).toEqual(["Attached: plan.pdf"]);
    await expect.poll(() => ui.host.querySelector("[data-waits=files]")).not.toBeNull();
    await shot("any-files-waits-390");

    await ui.send("And this");
    await new Promise((done) => setTimeout(done, 250));
    expect(ui.sends).toEqual([]);
    expect(ui.plain).toEqual([]);

    await ui.answer(0);
    await expect.poll(() => ui.plain).toEqual(["And this"]);
    expect(ui.sends.map((one) => [one.text, ...paths(one)])).toEqual([
      ["Read it", "/home/uploads/1/plan.pdf"],
    ]);
    expect(ui.host.querySelector("[data-waits=files]")).toBeNull();
  } finally {
    await ui.close();
  }
});

test("an upload that fails says why and can go again; a message waiting for it is not sent, and Send again takes the file", async () => {
  const ui = await open();
  try {
    await ui.pick(pdf());
    await expect.poll(() => ui.ups.length).toBe(1);
    await ui.answer(0, new Error("Paseo is not connected"));
    await expect.poll(ui.chips).toEqual(["failed: plan.pdf Its server does not answer. Try again"]);
    await ui.press("Try again");
    expect(ui.chips()).toEqual(["going: plan.pdf 20 B · Going up…"]);

    await ui.send("Read it");
    // one that fails before the message's turn goes up once more by itself: each try fails here
    const full = new Error("ENOSPC: no space left on device");
    await expect
      .poll(async () => {
        await Promise.all(ui.ups.map((_, at) => ui.answer(at, full)));
        return ui.host.querySelector("[data-trouble=unsent]")?.textContent ?? "";
      })
      .toContain("Not sent. plan.pdf: The disk of its server is full.");
    expect(ui.sends).toEqual([]);
    const tries = ui.ups.length;

    await ui.press("Send again");
    await expect.poll(() => ui.ups.length).toBe(tries + 1);
    await ui.answer(tries);
    await expect.poll(() => ui.sends.map(paths)).toEqual([[`/home/uploads/${tries + 1}/plan.pdf`]]);
  } finally {
    await ui.close();
  }
});

test("a file over the limit does not go up, and says the limit", async () => {
  const ui = await open();
  try {
    const big = pdf();
    Object.defineProperty(big, "size", { value: 101 * 1024 * 1024 });
    await ui.pick(big);
    // picker.files is a copy the browser makes: the size is read again from what the box was given
    await act(async () => {
      const carried = ui.carrying([pdf()]);
      Object.defineProperty(carried, "files", { value: [big] });
      ui.field.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: carried, bubbles: true }),
      );
    });
    expect(ui.chips().at(-1)).toBe("failed: plan.pdf Over 100 MB, the most the app takes.");
  } finally {
    await ui.close();
  }
});

test("Edit gives a failed message's files back to the box; Remove drops them; a file in the box keeps Edit off", async () => {
  const state = { failed: new Error("agent is closed") as Error | undefined };
  const ui = await open({ refuse: () => state.failed });
  try {
    await ui.pick(pdf());
    await expect.poll(() => ui.ups.length).toBe(1);
    await ui.answer(0);
    await ui.send("Read it");
    await expect.poll(() => ui.host.querySelector("[data-trouble]")).not.toBeNull();

    await ui.pick(new File(["a"], "a.csv"));
    expect(ui.host.querySelector<HTMLButtonElement>("[data-edit]")?.disabled).toBe(true);
    await ui.press("Take a.csv off");
    await ui.press("Edit");
    expect(ui.chips()).toEqual(["ready: plan.pdf 20 B"]);
    expect(ui.field.value).toBe("Read it");

    await ui.send("Read it");
    await expect.poll(() => ui.host.querySelector("[data-trouble]")).not.toBeNull();
    await ui.press("Remove");
    expect(ui.attached()).toEqual([]);
    expect(ui.chips()).toEqual([]);
    // up once: an edit and a new send use the file that is there
    expect(ui.ups.filter((one) => one.file.fileName === "plan.pdf")).toHaveLength(1);
  } finally {
    await ui.close();
  }
});

test("a linked picture retries inline with the same id and lets the next message through", async () => {
  let lost = true;
  const ui = await open({
    server: "srv-h1",
    refuse: () => (lost ? new Error("No reply") : undefined),
  });
  try {
    await ui.pick(png());
    await expect.poll(() => ui.host.querySelector("[data-picture]")).not.toBeNull();
    await ui.send("See this");
    await expect.poll(() => ui.host.querySelector("[data-trouble=unclear]")).not.toBeNull();
    expect(ui.attached()).toEqual(["Attached: shot.png"]);

    await ui.send("Next");
    expect(ui.sends).toHaveLength(1);
    lost = false;
    await ui.press("Send again");
    await expect
      .poll(() => ui.sends.map((one) => one.text))
      .toEqual(["See this", "See this", "Next"]);

    const [first, retry] = ui.sends;
    expect(first?.options.messageId).toMatch(/^mission-human-/);
    expect(retry).toEqual(first);
    expect(first?.options.images).toEqual([{ mimeType: "image/png", data: "iVBORw==" }]);
    expect(first?.options.attachments).toBeUndefined();
    expect(ui.ups).toHaveLength(0);
  } finally {
    await ui.close();
  }
});

test("a profile switch keeps the picture name local too", async () => {
  const ui = await open();
  try {
    ui.live.run(planProfile, {
      input: {
        agent: "a1",
        choice: { provider: "other", mode: null, source: { provider: "claude", mode: null } },
      },
    });
    await ui.pick(png());
    await expect.poll(() => ui.host.querySelector("[data-picture]")).not.toBeNull();
    await ui.send("Switch");
    await expect.poll(() => ui.sends[0]?.method).toBe("switchAgentProvider");

    expect(ui.sends[0]?.options.images).toEqual([{ mimeType: "image/png", data: "iVBORw==" }]);
    expect(ui.ups).toHaveLength(0);
  } finally {
    await ui.close();
  }
});

test("a restored switch from before permissions asks for a fresh choice and keeps the message", async () => {
  const kept = {
    id: "mission-human-" + crypto.randomUUID(),
    agent: "a1",
    at: 1,
    text: "Old draft",
    profile: { provider: "codex" },
    images: [],
    queue: false,
    command: false,
    uncertain: false,
  };
  sessionStorage.setItem("mission.pending-sends", JSON.stringify([kept]));

  const ui = await open();
  try {
    await ui.press("Send again");
    await expect.poll(() => ui.host.textContent).toContain("choose the profile again");
    expect(ui.sends).toEqual([]);
    expect(ui.host.textContent).toContain("Old draft");
  } finally {
    await ui.close();
  }
});

test("a restored outbox picture from before names still sends inline", async () => {
  const id = "mission-human-" + crypto.randomUUID();
  const images = [{ mimeType: "image/png", data: "iVBORw==" }];
  const kept = {
    id,
    agent: "a1",
    at: 1,
    text: "Old",
    images,
    queue: false,
    command: false,
    uncertain: true,
  };
  sessionStorage.setItem("mission.pending-sends", JSON.stringify([kept]));

  const ui = await open();
  try {
    expect(ui.attached()).toEqual(["Attached: image"]);
    await ui.press("Send again");
    await expect.poll(() => ui.sends[0]?.options).toMatchObject({ messageId: id, images });
    expect(ui.ups).toHaveLength(0);
  } finally {
    await ui.close();
  }
});

test("a send with no sure answer goes again with the same id and the same file", async () => {
  const state = { failed: new Error("No reply") as Error | undefined };
  const ui = await open({ refuse: () => state.failed });
  try {
    await ui.pick(pdf());
    await expect.poll(() => ui.ups.length).toBe(1);
    await ui.answer(0);
    await ui.send("Read it");
    await expect.poll(() => ui.host.querySelector("[data-trouble=unclear]")).not.toBeNull();

    state.failed = undefined;
    await ui.press("Send again");
    await expect.poll(() => ui.sends.length).toBe(2);
    expect(ui.sends[1]?.options).toEqual(ui.sends[0]?.options);
    expect(ui.ups).toHaveLength(1);
  } finally {
    await ui.close();
  }
});

test("a running agent gets the files now, or after its turn; a linked host's agent gets them on that host", async () => {
  const ui = await open({ status: "running", server: "srv-h1" });
  try {
    await ui.pick(pdf());
    await expect.poll(() => ui.ups.map((one) => one.server)).toEqual(["srv-h1"]);
    await ui.answer(0);
    await ui.send("Now");
    await ui.pick(new File(["b"], "b.csv"));
    await expect.poll(() => ui.ups.length).toBe(2);
    await ui.answer(1);
    await ui.send("Later", true);

    await expect.poll(() => ui.sends.length).toBe(2);
    expect(
      ui.sends.map((one) => [one.text, one.server, one.options.activeTurnBehavior, ...paths(one)]),
    ).toEqual([
      ["Now", "srv-h1", "steer", "/srv-h1/uploads/1/plan.pdf"],
      ["Later", "srv-h1", "queue", "/srv-h1/uploads/2/b.csv"],
    ]);
  } finally {
    await ui.close();
  }
});

test("a reload keeps a message's file that is up; one that was not must be added again; no content is kept", async () => {
  const first = await open();
  await first.pick(pdf(), new File(["slow content"], "slow.bin"));
  await expect.poll(() => first.ups.length).toBe(2);
  await first.answer(0);
  await first.send("Read both");
  await expect.poll(() => first.host.querySelector("[data-waits=files]")).not.toBeNull();
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  const kept = sessionStorage.getItem("mission.pending-sends") ?? "";
  expect(kept).toContain("plan.pdf");
  expect(kept).not.toContain("content");
  await first.close();
  sessionStorage.setItem("mission.pending-sends", kept);

  const ui = await open();
  try {
    expect(ui.attached()).toEqual(["Attached: plan.pdf", "Attached: slow.bin"]);
    await ui.press("Send again");
    await expect
      .poll(() => ui.host.querySelector("[data-trouble=unsent]")?.textContent)
      .toContain("slow.bin: It was not up before the reload. Add it again.");
    expect(ui.sends).toEqual([]);

    await ui.press("Edit");
    expect(ui.chips()).toEqual([
      "ready: plan.pdf 20 B",
      "failed: slow.bin It was not up before the reload. Add it again.",
    ]);
    await ui.pick(new File(["slow content"], "slow.bin"));
    expect(ui.chips()).toHaveLength(2);
    await expect.poll(() => ui.ups.length).toBe(1);
    await ui.answer(0);
    await ui.send("Read both");
    await expect
      .poll(() => ui.sends.map(paths))
      .toEqual([["/home/uploads/1/plan.pdf", "/home/uploads/1/slow.bin"]]);
  } finally {
    await ui.close();
  }
});

for (const width of [390, 1280]) {
  test(`at ${width} px a long name is cut, nothing is wider than the chat, and each way off is easy to hit`, async () => {
    await browser.viewport(width, 760);
    const ui = await open({ width });
    try {
      const long = new File(["x".repeat(3000)], `${"report-".repeat(20)}final.xlsx`);
      await ui.pick(pdf(), long, new File(["z"], "photos.zip"));
      await expect.poll(() => ui.ups.length).toBe(3);
      await ui.answer(0);
      await ui.answer(2, new Error("route closed"));
      await expect.poll(() => ui.chips()[2]).toContain("Its server does not answer.");
      expect(ui.host.scrollWidth).toBeLessThanOrEqual(width);
      for (const chip of ui.host.querySelectorAll("[data-box-file]")) {
        const box = chip.getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        const off = chip.querySelector("button:last-of-type")?.getBoundingClientRect();
        expect(off?.width).toBeGreaterThanOrEqual(width === 390 ? 44 : 32);
      }
      await shot(`any-files-box-${width}`);

      await ui.press("Take photos.zip off");
      await ui.answer(1);
      await ui.send("Read the plan, then check the numbers in the report.");
      await expect.poll(() => ui.sends.length).toBe(1);
      await ui.line(0);
      await expect.poll(() => ui.host.querySelector("[data-outgoing]")).toBeNull();
      expect(ui.attached()).toHaveLength(2);
      await shot(`any-files-sent-${width}`);
    } finally {
      await ui.close();
    }
  });
}

/** A plugin that runs, with the slash command /hello; each run of it is told. */
const helloPlugin = (told: string[]) => ({
  hello: {
    plugin: "hello",
    installation: JSON.parse("{}"),
    Frame: () => null,
    capabilities: {},
    items: [
      {
        slot: "slash" as const,
        name: "hello",
        description: "hello",
        argumentHint: "",
        context: "agent" as const,
        onSubmit: () => void told.push("hello"),
      },
    ],
  },
});

test.each([
  ["a linked host's chat, where no plugin runs", "srv-h1", false],
  ["the plugin stops during the upload", undefined, true],
])(
  "words like a plugin's command go as a message, with its files: %s",
  async (_name, server, stops) => {
    const ui = await open({ server });
    const told: string[] = [];
    try {
      ui.live.controller(running).set(helloPlugin(told));
      await ui.pick(pdf());
      await expect.poll(() => ui.ups.length).toBe(1);
      await ui.send("/hello there");
      // it left the box, so it stands in the chat while it waits
      expect(ui.host.querySelector("[data-outgoing] [data-waits=files]")?.textContent).toBe(
        "Sends when its files are up",
      );

      if (stops) ui.live.controller(running).set({});
      await ui.answer(0);
      await expect.poll(() => ui.sends.length + ui.plain.length).toBe(1);
      expect(ui.sends.map((one) => [one.text, ...paths(one)])).toEqual([
        ["/hello there", `/${server ?? "home"}/uploads/1/plan.pdf`],
      ]);
      expect(told).toEqual([]);
    } finally {
      await ui.close();
    }
  },
);

test("a plugin's command takes no file: it runs, and the file is in the box for the next message", async () => {
  const ui = await open();
  const told: string[] = [];
  try {
    ui.live.controller(running).set(helloPlugin(told));
    await ui.pick(pdf());
    await expect.poll(() => ui.ups.length).toBe(1);

    await ui.answer(0);
    await ui.send("/hello there");
    await expect.poll(() => told).toEqual(["hello"]);
    await expect.poll(ui.chips).toEqual(["ready: plan.pdf 20 B"]);
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
    expect([ui.sends, ui.plain]).toEqual([[], []]);
  } finally {
    await ui.close();
  }
});

test("a file that can never go holds Send, never Stop", async () => {
  const ui = await open({ status: "running" });
  try {
    await expect.poll(() => ui.host.querySelector('[aria-label="Stop"]')).not.toBeNull();
    await act(async () => {
      const carried = ui.carrying([]);
      const items = [
        { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true, name: "photos" }) },
      ];
      Object.defineProperty(carried, "items", { value: items });
      ui.field.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: carried, bubbles: true, cancelable: true }),
      );
    });
    expect(ui.chips()).toEqual(["failed: photos A folder can’t go. Add its files, or a zip."]);

    const button = (name: string) =>
      ui.host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
    expect(button("Stop")?.checkVisibility()).toBe(true);
    expect(button("Send")?.checkVisibility()).toBe(false);
    await act(async () => ui.write("Read them"));

    const off = ["Send", "Send after this turn"].map((name) => button(name)?.disabled);
    expect(off).toEqual([true, true]);

    await act(async () => ui.write(""));
    await ui.press("Stop");
    await expect.poll(() => ui.stops).toEqual(["a1"]);
  } finally {
    await ui.close();
  }
});
