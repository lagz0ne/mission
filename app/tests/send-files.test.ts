import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";

import { ws } from "@tinkered/bun";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { humanSend, type UploadFile } from "@/paseo/bridge.server";
import type { TimelineItem, TimelinePage } from "@/paseo/daemon";
import { FILE_MAX } from "@/paseo/file-contract";

import { fakeLink, serverSide } from "./browser/paseo-side";

// The human, 12-25: "The chat accepts only image while we expect to be any files". A file goes to the Paseo that holds
// the agent, which writes it there; the message carries where it is; the chat's line shows its name.

const id = "mission-human-11111111-2222-4333-8444-555555555555";

const kept = (name: string, path = `/box/uploads/${name}`) => ({
  type: "uploaded_file" as const,
  id: "upload_1",
  fileName: name,
  mimeType: "application/pdf",
  size: 7,
  path,
});

const user = (text: string, more: object = {}): TimelineItem =>
  JSON.parse(JSON.stringify({ type: "user_message", text, ...more }));

const pageOf = (...items: TimelineItem[]): TimelinePage =>
  JSON.parse(
    JSON.stringify({
      entries: items.map((item, at) => ({
        seqStart: at + 1,
        timestamp: "2026-12-25T08:00:00Z",
        item,
      })),
      reset: false,
      hasOlder: false,
    }),
  );

/** Mission's server on a fake daemon that notes each upload and call, and answers a timeline of `items`. */
async function server(items: TimelineItem[] = [], env: Record<string, string> = {}) {
  const uploads: { agent: string; server?: string; file: UploadFile }[] = [];
  const calls: unknown[][] = [];
  const fake = fakeLink([], false, {
    upload: async (agent, file, server) => {
      if (server === "srv-off") throw new Error("host route closed");
      if (server === "srv-full") return { requestId: "r1", file: null, error: "ENOSPC: disk full" };

      uploads.push({ agent, server, file });
      const put = { ...kept(file.fileName), mimeType: file.mimeType, size: file.bytes.byteLength };
      return { requestId: "r1", file: put, error: null };
    },
    call: async (method, args, server) => void calls.push([method, args, server]),
    timeline: async () => pageOf(...items),
  });

  const side = serverSide(fake.link, env);
  const socket = ws.server({ path: "/rpc", services: side.services });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...side.capsules, socket],
    presets: side.presets,
  }).ready;
  const api = bridge.api;

  return {
    uploads,
    calls,
    send: (name: string, text: string, server?: string, mimeType = "application/pdf") =>
      scope.run(api["file.send"], {
        input: {
          agent: "a1",
          server,
          name: encodeURIComponent(name),
          mimeType,
          file: new Blob([text]),
        },
      }),
    /** a tab's POST of a file, as the server's door takes it */
    post: (body: ReadableStream<Uint8Array>) => {
      const input = JSON.stringify({ agent: "a1", name: "big", mimeType: "" });
      const headers = { "x-input": input, "content-type": "application/octet-stream" };
      const url = "http://app.test/rpc/file.send";
      return scope.resolve(socket).post(new Request(url, { method: "POST", headers, body }), scope);
    },
    call: (method: string, args: unknown[], server?: string) =>
      scope.run(api["daemon.call"], { input: { method, args, server } }),
    lines: async () => {
      const page = await scope.run(api["agent.timeline"], { input: { agent: "a1", limit: 10 } });
      return page.entries.map((one) => one.item);
    },
    close: () => scope.close(),
  };
}

test("a named picture goes to Paseo once as an image on both send paths, inline on an older host", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const send = scope.resolve(humanSend);
  const fileName = "báo cáo.png";
  const mimeType = "image/png";
  const images = [{ mimeType, data: "AQI=", fileName }];
  const pdf = kept("plan.pdf");
  const file = { ...kept(fileName), id: "photo", mimeType, size: 2 };
  const options = { messageId: id, images, attachments: [pdf], activeTurnBehavior: "queue" };
  const uploads: UploadFile[] = [];
  const client = {
    isConnected: true,
    getLastServerInfoMessage: () => ({ features: { uploadedImageAttachments: true } }),
    uploadFile: async (one: UploadFile) => {
      uploads.push(one);
      return { requestId: "r", file, error: null };
    },
  };

  try {
    const args = ["a1", "See this", options];
    const named = { ...options, images: [], attachments: [{ ...file, role: "image" }, pdf] };
    expect(await send.forClient("sendAgentMessage", args, client)).toEqual([
      "a1",
      "See this",
      named,
    ]);
    const change = { text: "See this", provider: "claude" };
    expect(
      await send.forClient("switchAgentProvider", ["a1", { ...change, ...options }], client),
    ).toEqual(["a1", { ...change, ...named }]);

    const older = { ...client, getLastServerInfoMessage: () => null };
    expect(await send.forClient("sendAgentMessage", args, older)).toEqual(args);
    const upload = { fileName, mimeType, bytes: Buffer.from([1, 2]) };
    expect(uploads).toEqual([upload, upload]);
    const full = {
      ...client,
      uploadFile: async () => ({ requestId: "r", file: null, error: "full" }),
    };
    await expect(send.forClient("sendAgentMessage", args, full)).rejects.toThrow("full");
  } finally {
    await scope.close();
  }
});

test("a file goes whole to the daemon of the agent's own host, with its name and type; the answer says where it is", async () => {
  const live = await server();
  const answer = await live.send("báo cáo 📄.pdf", "content", "srv-far");
  expect(answer).toEqual({ kind: "taken", file: kept("báo cáo 📄.pdf") });
  await live.send("Makefile", "all:\n", undefined, "");

  expect(live.uploads.map(({ agent, server }) => [agent, server])).toEqual([
    ["a1", "srv-far"],
    ["a1", undefined],
  ]);
  expect(live.uploads.map(({ file }) => [file.fileName, file.mimeType])).toEqual([
    ["báo cáo 📄.pdf", "application/pdf"],
    ["Makefile", "application/octet-stream"],
  ]);
  expect(new TextDecoder().decode(live.uploads[0]?.file.bytes)).toBe("content");
  await live.close();
});

test("a host that does not take the file: the answer says why", async () => {
  const live = await server();
  expect(await live.send("a.pdf", "x", "srv-off")).toEqual({
    kind: "failed",
    error: "host route closed",
  });
  expect(await live.send("a.pdf", "x", "srv-full")).toEqual({
    kind: "failed",
    error: "ENOSPC: disk full",
  });
  await live.close();
});

test("a file one byte past the limit that does not say its length is 413, and Paseo gets nothing of it", async () => {
  const live = await server();
  const mb = new Uint8Array(1024 * 1024);
  let left = FILE_MAX + 1;
  const body = new ReadableStream<Uint8Array>({
    pull(out) {
      if (left === 0) return out.close();
      const next = mb.subarray(0, left);
      left -= next.byteLength;
      out.enqueue(next);
    },
  });

  expect((await live.post(body))?.status).toBe(413);
  expect(live.uploads).toEqual([]);
  await live.close();
});

test("a sent message's line shows its files, on every tab and after a restart; only names are kept", async () => {
  const dir = mkdtempSync(`${tmpdir()}/sent-files-`);
  const lines = [
    user("Read this", { clientMessageId: id, messageId: "u1" }),
    user("Plain", { messageId: "u2" }),
  ];
  const first = await server(lines, { APP_STATE_DIR: dir });
  await first.send("plan.pdf", "the secret content");
  expect((await first.lines())[0]).not.toHaveProperty("images");

  const options = { messageId: id, attachments: [kept("plan.pdf")] };
  await first.call("sendAgentMessage", ["a1", "Read this", options]);
  expect((await first.lines()).map((one) => ("images" in one ? one.images : undefined))).toEqual([
    [kept("plan.pdf")],
    undefined,
  ]);
  await expect.poll(() => readdirSync(dir)).toEqual(["sent-files.json"]);
  await first.close();

  const text = readFileSync(`${dir}/sent-files.json`, "utf8");
  expect(text).toContain("plan.pdf");
  expect(text).not.toContain("secret content");
  expect(statSync(`${dir}/sent-files.json`).mode & 0o777).toBe(0o600);

  const again = await server(lines, { APP_STATE_DIR: dir });
  expect((await again.lines())[0]).toMatchObject({ text: "Read this", images: [kept("plan.pdf")] });
  await again.close();
  rmSync(dir, { recursive: true });
});

test("a message that switches the provider keeps its files too", async () => {
  const live = await server([user("Go", { messageId: id })]);
  await live.call("switchAgentProvider", [
    "a1",
    { provider: "codex", text: "Go", messageId: id, attachments: [kept("a.csv")] },
  ]);
  expect((await live.lines())[0]).toMatchObject({ images: [{ fileName: "a.csv" }] });
  await live.close();
});

test("a line read back from the provider's log has its files as text at the end: they show as files", async () => {
  const block = (name: string) =>
    `Uploaded file: ${name}\nPath: /box/uploads/${name}\nMIME: application/pdf\nSize: 7 bytes`;
  const quoted = `Why does it say "${block("x")}`;

  const live = await server([
    user(`Read these\n\n${block("a.pdf")}\n\n${block("b.pdf")}`),
    user(quoted),
    user(`${block("a.pdf")}\nand more words`),
  ]);

  const [read, inline, middle] = await live.lines();
  expect(read).toMatchObject({
    text: "Read these",
    images: [{ fileName: "a.pdf" }, { fileName: "b.pdf" }],
  });
  expect(inline).toEqual(user(quoted));
  expect(middle).not.toHaveProperty("images");
  await live.close();
});
