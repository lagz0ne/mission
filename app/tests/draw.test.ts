import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { inspect } from "@/inspect";
import type { CopyLine } from "@/inspect/copy-contract";
import { inspectServer } from "@/inspect/inspect.server";
import { attachmentPicture } from "@/paseo/attachment.server";
import { link, paseoServer } from "@/paseo/bridge.server";

import { fakeLink } from "./browser/paseo-side";

// The server draws the copy a tab wrote of its view, in a real Chrome with no window: Playwright's own, which the
// browser tests use too. What it draws is compared with other drawings: the same bytes are the same picture.

const real = {
  HOME: process.env.HOME,
  PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
};

const view = { width: 300, height: 200, scale: 2, touch: false, dark: false };

const add = (id: number, into: number, tag: string, attrs: Record<string, string> = {}) => ({
  op: "add" as const,
  id,
  in: into,
  tag,
  attrs,
});

/** A page with these lines in its body (from id 10), and these in its head (from id 4). */
const pageOf = (body: CopyLine[], head: CopyLine[] = []): CopyLine[] => [
  add(1, 0, "html"),
  add(2, 1, "head"),
  ...head,
  add(3, 1, "body", { style: "margin:0" }),
  ...body,
];

const box = (id: number, style: string, more: Record<string, string> = {}) =>
  add(id, 3, "div", { style: "height:100px;" + style, ...more });

/** A daemon's file, as its link gives it. */
type File = ReturnType<typeof fakeLink>["link"]["file"];

/** A server that draws, with these files of the app; `file` is the daemon that keeps its chats' pictures; a tab joined to it. */
async function server(
  env: Record<string, string | undefined>,
  files: Record<string, string> = {},
  wait?: number,
  file?: File,
) {
  const fake = fakeLink([], false, file ? { file } : {});
  const inspected = inspectServer({
    env,
    files,
    picture: attachmentPicture,
    ...(wait ? { wait } : {}),
  });
  const live = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      inspected,
      // whose link reads a chat's picture, as in the app (cmds/server.ts)
      paseoServer({ url: "ws://test/ws", env: {} }),
      inspect.api({
        implement: {
          "inspect.answer": inspected.answer,
          "inspect.piece": inspected.piece,
          "inspect.draw": inspected.draw,
        },
      }),
      inspect.live({ serve: true }),
      memory.server({ services: [inspect.api, inspect.live] }),
    ],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  const tab = await createScope({
    capsules: [
      memory.client({ peer: live }),
      inspect.live({ read: memory.client }),
      inspect.api({ remote: memory.client }),
    ],
  }).ready;

  let last = 0;
  /** Sends the lines in pieces of three, the last one first, and asks for the picture. */
  const draw = async (lines: CopyLine[], more: Partial<typeof view> = {}) => {
    const copy = "copy-" + String(++last).padStart(8, "0");
    const pieces: CopyLine[][] = [];
    for (let from = 0; from < lines.length; from += 3) pieces.push(lines.slice(from, from + 3));

    for (const at of pieces.keys().toArray().toReversed()) {
      await tab.run(inspect.api["inspect.piece"], { input: { copy, at, lines: pieces[at] ?? [] } });
    }
    const input = { copy, pieces: pieces.length, view: { ...view, ...more } };
    return { copy, said: await tab.run(inspect.api["inspect.draw"], { input }) };
  };
  const png = async (lines: CopyLine[], more: Partial<typeof view> = {}) => {
    const { said } = await draw(lines, more);

    if (said.kind !== "drawn") throw new Error(said.why);
    return said.png;
  };
  const close = async () => {
    await tab.close();
    await live.close();
  };
  return { live, tab, inspected, draw, png, close };
}

/** A PNG's width and height, from its header. */
const sizeOf = (png: string) => {
  const bytes = Buffer.from(png, "base64");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

test("a copy is drawn at the view's size and scale, with the app's own styles, at its scroll places", async () => {
  const css =
    ".mark { background: rgb(200, 0, 0) } @media (prefers-color-scheme: dark) { .mark { background: rgb(0, 0, 200) } } @media (pointer: coarse) { .mark { background: rgb(0, 200, 0) } }";
  const sheet = join(mkdtempSync(join(tmpdir(), "draw-")), "app.css");
  writeFileSync(sheet, css);
  const at = await server(real, { "/assets/app.css": sheet });
  const link = add(4, 2, "link", { rel: "stylesheet", href: "/assets/app.css" });
  const styled = pageOf([box(10, "", { class: "mark" })], [link]);

  const red = await at.png(styled);
  expect(sizeOf(red)).toEqual([600, 400]);
  expect(red).toBe(await at.png(pageOf([box(10, "background:rgb(200,0,0)")])));
  expect(await at.png(styled, { dark: true })).toBe(
    await at.png(pageOf([box(10, "background:rgb(0,0,200)")])),
  );
  expect(await at.png(styled, { touch: true })).toBe(
    await at.png(pageOf([box(10, "background:rgb(0,200,0)")]), { touch: true }),
  );

  // a scrolled box shows its second part; a part of the view alone is the part's size
  const scroller: CopyLine = {
    ...add(10, 3, "div", { style: "height:100px;overflow:auto" }),
    scroll: [0, 100],
  };
  const scrolled = pageOf([
    scroller,
    add(11, 10, "div", { style: "height:100px;background:rgb(0,0,200)" }),
    add(12, 10, "div", { style: "height:100px;background:rgb(200,0,0)" }),
  ]);
  expect(await at.png(scrolled)).toBe(red);
  const { said } = await at.draw(styled, { clip: { x: 0, y: 0, width: 50, height: 20 } } as object);
  expect(said.kind === "drawn" && sizeOf(said.png)).toEqual([100, 40]);

  await at.close();
}, 60_000);

test("a picture has 24 million points at most: also a large part of a small view", async () => {
  const at = await server(real);
  const clip = { x: 0, y: 0, width: 4000, height: 3000 };
  for (const size of [
    { width: 1, height: 1, clip },
    { width: 4000, height: 3000 },
  ]) {
    const [width = 0, height = 0] = sizeOf(await at.png(pageOf([]), { ...size, scale: 2 }));
    expect(width * height).toBeGreaterThan(23_900_000);
    expect(width * height).toBeLessThan(24_100_000);
  }
  await at.close();
}, 60_000);

test("a picture ask to every tab draws each of them, also with more tabs than a few", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "draw-")), "app", "inspect.sock");
  const at = await server({ ...real, APP_INSPECT_SOCKET: path, APP_LEAD_PICTURES: "1" });
  const asks = at.tab.resolve(inspect.live.inspectAsks.where({}));
  const tabs = ["t1", "t2", "t3", "t4", "t5", "t6"];
  const lines = pageOf([box(10, "background:rgb(200,0,0)")]);
  const seen = new Set<string>();
  // the tabs write at the same time: their pieces come in turn
  const all = async (id: string) => {
    for (const [part, piece] of [lines.slice(0, 2), lines.slice(2)].entries()) {
      for (const tab of tabs) {
        const input = { copy: "copy-of-" + tab, at: part, lines: piece };
        await at.tab.run(inspect.api["inspect.piece"], { input });
      }
    }
    for (const tab of tabs) {
      const input = { tab, id, body: { copy: "copy-of-" + tab, pieces: 2, view } };
      await at.tab.run(inspect.api["inspect.answer"], { input });
    }
  };
  const stop = asks.watch(() => {
    for (const { id } of asks.get()) {
      if (!seen.has(id)) void all(id);
      seen.add(id);
    }
  });

  const said = await fetch("http://inspect/ask", {
    unix: path,
    method: "POST",
    body: JSON.stringify({ what: "picture", wait: 1_000 }),
  });
  const { answers } = JSON.parse(await said.text());
  expect(answers).toEqual(
    tabs.map((tab) => ({ tab, body: { view, file: expect.stringMatching(tab + "\\.png$") } })),
  );
  stop();
  await at.close();
}, 60_000);

test("the copies that wait are held to a size together: past it the oldest goes", async () => {
  const at = await server({ HOME: mkdtempSync(join(tmpdir(), "none-")), PATH: "" });
  const text = "x".repeat(5_000_000);
  const copies = ["copy-one", "copy-two", "copy-three", "copy-four", "copy-five"];
  for (const copy of copies) {
    for (const piece of [0, 1]) {
      const lines = [{ op: "text" as const, id: piece + 1, in: 0, text }];
      const input = { copy, at: piece, lines };
      expect(await at.tab.run(inspect.api["inspect.piece"], { input })).toEqual({ kind: "taken" });
    }
  }

  const said = [];
  for (const copy of copies) {
    const input = { copy, pieces: 2, view };
    said.push(await at.tab.run(inspect.api["inspect.draw"], { input }));
  }
  const whole = "There is no Chrome on the server to draw it.";
  expect(said.map((one) => one.kind === "none" && one.why)).toEqual([
    "The copy of the page did not arrive whole.",
    whole,
    whole,
    whole,
    whole,
  ]);
  await at.close();
}, 60_000);

test("the copy is not trusted: no script runs, nothing is asked for but the app's files", async () => {
  const at = await server(real);
  const hits: string[] = [];
  const outside = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => (hits.push(request.url), new Response("")),
  });
  const url = "http://127.0.0.1:" + outside.port;
  const blue = "document.body.style.background='blue'";

  const plain = await at.png(pageOf([box(10, "background:rgb(200,0,0)")]));
  const evil = await at.png(
    pageOf([
      box(10, "background:rgb(200,0,0)", { onclick: blue, onanimationstart: blue }),
      add(11, 3, "script", { src: url + "/a.js", style: "display:none" }),
      { op: "text", id: 12, in: 11, text: blue },
      add(13, 3, "iframe", {
        src: "file:///etc/passwd",
        srcdoc: "<script>" + blue + "</script>",
        style: "border:0",
      }),
      add(14, 3, "img", { src: url + "/a.png", onerror: blue, alt: "" }),
      add(15, 3, "div", { style: "background-image:url(" + url + "/b.png)" }),
      add(16, 3, "object", { data: url + "/c" }),
      add(17, 2, "link", { rel: "stylesheet", href: url + "/d.css" }),
      add(18, 2, "meta", { "http-equiv": "refresh", content: "0;url=" + url }),
    ]),
  );
  expect(evil).toBe(plain);
  expect(hits).toEqual([]);

  await outside.stop(true);
  await at.close();
}, 60_000);

test("no picture is said in plain words: no Chrome, a piece missing, an older build, too slow, too large", async () => {
  const body = pageOf([box(10, "background:rgb(200,0,0)")]);
  const none = await server({ HOME: mkdtempSync(join(tmpdir(), "none-")), PATH: "" });
  expect((await none.draw(body)).said).toEqual({
    kind: "none",
    why: "There is no Chrome on the server to draw it.",
  });
  await none.close();
  const named = await server({ ...real, APP_CHROME: "/no/such/chrome" });
  expect((await named.draw(body)).said.kind).toBe("none");
  const missing = { copy: "copy-missing", pieces: 2, view };
  await named.tab.run(inspect.api["inspect.piece"], {
    input: { copy: missing.copy, at: 0, lines: body },
  });
  expect(await named.tab.run(inspect.api["inspect.draw"], { input: missing })).toEqual({
    kind: "none",
    why: "The copy of the page did not arrive whole.",
  });
  const text = "x".repeat(5_000_000);
  const large = (at: number) => ({
    input: {
      copy: "copy-too-large",
      at,
      lines: [{ op: "text" as const, id: at + 1, in: 0, text }],
    },
  });
  expect(await named.tab.run(inspect.api["inspect.piece"], large(0))).toEqual({ kind: "taken" });
  expect(await named.tab.run(inspect.api["inspect.piece"], large(1))).toEqual({ kind: "taken" });
  expect(await named.tab.run(inspect.api["inspect.piece"], large(2))).toEqual({ kind: "full" });
  await named.close();

  const older = await server(real);
  const link = add(4, 2, "link", { rel: "stylesheet", href: "/assets/old.css" });
  expect((await older.draw(pageOf([box(10, "")], [link]))).said).toEqual({
    kind: "none",
    why: "This tab runs an older build. Update it, then try again.",
  });
  await older.close();

  // a Chrome that never ends is killed, and its profile goes
  const profiles = () => readdirSync(tmpdir()).filter((name) => name.startsWith("mission-draw-"));
  const slow = await server(real, {}, 30);
  expect((await slow.draw(pageOf([box(10, "")], [link]))).said).toEqual({
    kind: "none",
    why: "The picture took too long to draw.",
  });
  expect(profiles()).toEqual([]);
  await slow.close();
}, 60_000);

test("the operator's picture ask: the tab is asked for a copy, and the drawing is a file of this user", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "draw-")), "app", "inspect.sock");
  const at = await server({ ...real, APP_INSPECT_SOCKET: path, APP_LEAD_PICTURES: "1" });
  const asks = at.tab.resolve(inspect.live.inspectAsks.where({}));
  const seen: string[] = [];
  const lines = pageOf([box(10, "background:rgb(200,0,0)")]);
  const answer = async (tab: string, id: string) => {
    if (tab === "t2") {
      const input = { tab, id, body: { error: "no" } };
      return at.tab.run(inspect.api["inspect.answer"], { input });
    }

    const copy = "copy-operator";
    await at.tab.run(inspect.api["inspect.piece"], { input: { copy, at: 0, lines } });
    const body = { copy, pieces: 1, view, facts: { path: "/m/a" } };
    return at.tab.run(inspect.api["inspect.answer"], { input: { tab, id, body } });
  };
  const stop = asks.watch(() => {
    for (const one of asks.get()) {
      if (seen.push(one.what) > 0) void answer(one.tab, one.id);
    }
  });
  const ask = async (tab: string) => {
    const said = await fetch("http://inspect/ask", {
      unix: path,
      method: "POST",
      body: JSON.stringify({ what: "picture", tab, wait: 10_000 }),
    });
    const { answers } = JSON.parse(await said.text());
    return answers[0].body;
  };

  const body = await ask("t1");
  expect(seen[0]).toBe("copy");
  expect(body).toEqual({
    view,
    facts: { path: "/m/a" },
    file: expect.stringMatching(/pictures\/.*-t1\.png$/),
  });
  expect(sizeOf(readFileSync(body.file).toString("base64"))).toEqual([600, 400]);
  expect(statSync(body.file).mode & 0o777).toBe(0o600);
  expect(await ask("t2")).toEqual({ error: "no" });

  stop();
  await at.close();
}, 60_000);

/** Where Paseo keeps the pictures of its chats, and one's name and address on Mission's server. */
const kept = "/srv/paseo/paseo-attachments";
const nameOf = (letter: string) => letter.repeat(64) + ".png";

const addressOf = (path: string, host = "") =>
  "/api/attachment?path=" + encodeURIComponent(path) + (host && "&host=" + host);

/** A chat's picture in the page, 100 points high, at this address; "": an empty box. */
const shot = (id: number, src: string) =>
  add(id, 3, "img", {
    style: "display:block;width:300px;height:100px",
    ...(src ? { src } : {}),
  });

/** What the daemon says of a file with these bytes: no more of them than `most`, and how many there are. */
const fileOf = (bytes: Uint8Array, most: number) => ({
  kind: "image" as const,
  mime: "image/png",
  size: bytes.length,
  path: "",
  bytes: bytes.slice(0, most),
});

test("a chat's picture is drawn: the daemon of its chat gives it, and Chrome asks no one", async () => {
  const read: unknown[][] = [];
  const plain = await server(real);
  const red = Buffer.from(
    await plain.png(pageOf([box(10, "height:200px;background:rgb(200,0,0)")])),
    "base64",
  );
  await plain.close();
  const at = await server(real, {}, undefined, async (dir, path, most, host) => {
    read.push([dir, path, host]);
    return fileOf(red, most);
  });

  const inPage = "data:image/png;base64," + red.toString("base64");
  const own = await at.png(pageOf([shot(10, inPage), shot(11, inPage)]));
  expect(own).not.toBe(await at.png(pageOf([shot(10, ""), shot(11, "")])));

  const here = addressOf(kept + "/" + nameOf("a"));
  const far = addressOf(kept + "/" + nameOf("b"), "srv-far");
  // lazy, as a browser may load it later: it is there all the same; one picture twice is read once
  const lazy = { ...shot(11, far), attrs: { ...shot(11, far).attrs, loading: "lazy" } };
  expect(await at.png(pageOf([shot(10, here), lazy, shot(12, here)]))).toBe(own);
  expect(read).toEqual([
    [kept, nameOf("a"), undefined],
    [kept, nameOf("b"), "srv-far"],
  ]);
  await at.close();
}, 60_000);

test("a path outside Paseo's pictures is never read, and stays an empty box", async () => {
  const read: string[] = [];
  const at = await server(real, {}, undefined, async (dir, path, most) => {
    read.push(dir + "/" + path);
    return fileOf(new Uint8Array(8), most);
  });

  const empty = await at.png(pageOf([shot(10, "")]));
  for (const src of [
    addressOf("/etc/passwd"),
    addressOf("/home/me/" + nameOf("a")),
    addressOf("/srv/../paseo-attachments/" + nameOf("a")),
    addressOf(kept + "/photo.png"),
    addressOf(kept + "/" + "a".repeat(64) + ".svg"),
    "/api/attachment?host=srv-far",
    "/api/health?path=" + encodeURIComponent(kept + "/" + nameOf("a")),
    "//copy.invalid" + addressOf(kept + "/" + nameOf("a")),
  ]) {
    expect(await at.png(pageOf([shot(10, src)])), src).toBe(empty);
  }
  expect(read).toEqual([]);
  await at.close();
}, 90_000);

test("a file that is no picture, a broken one, one the daemon has not, and too large ones stay empty boxes", async () => {
  const plain = await server(real);
  const red = Buffer.from(
    await plain.png(pageOf([box(10, "height:200px;background:rgb(200,0,0)")])),
    "base64",
  );
  await plain.close();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9" /></svg>';
  const large = (size: number) => Buffer.concat([red, Buffer.alloc(size - red.length)]);
  const megabyte = 1024 * 1024;
  const has = new Map<string, Uint8Array>([
    ["1", Buffer.from("root:x:0:0:root")],
    ["2", Buffer.from(svg)],
    ["3", Buffer.from("<!doctype html><p>hello</p>")],
    ["4", red.subarray(0, 40)],
    ["6", large(10 * megabyte + 1)],
    ["a", large(9 * megabyte)],
    ["b", large(9 * megabyte)],
    ["c", large(9 * megabyte)],
  ]);
  const at = await server(real, {}, undefined, async (_dir, path, most) => {
    const bytes = has.get(path.slice(0, 1));
    if (!bytes) throw new Error("no such file");
    return fileOf(bytes, most);
  });
  const src = (letter: string) => addressOf(kept + "/" + nameOf(letter));

  const empty = await at.png(pageOf([shot(10, "")]));
  for (const letter of ["1", "2", "3", "4", "5", "6"]) {
    expect(await at.png(pageOf([shot(10, src(letter))])), letter).toBe(empty);
  }

  // together they are held to a size too: the third of 9 MB stays empty
  const small = (id: number, from: string) => {
    const style = "display:block;width:300px;height:50px";
    return add(id, 3, "img", { style, ...(from ? { src: from } : {}) });
  };
  const inPage = "data:image/png;base64," + red.toString("base64");
  const two = await at.png(pageOf([small(10, inPage), small(11, inPage), small(12, "")]));
  expect(
    await at.png(pageOf([small(10, src("a")), small(11, src("b")), small(12, src("c"))])),
  ).toBe(two);
  await at.close();
}, 90_000);

test("pictures that use up all the room end the reads: none is asked for with no room left", async () => {
  const plain = await server(real);
  const red = Buffer.from(
    await plain.png(pageOf([box(10, "height:200px;background:rgb(200,0,0)")])),
    "base64",
  );
  await plain.close();

  // 10, 10 and 5 MB: all the room there is, to the byte; then a small one
  const megabyte = 1024 * 1024;
  const sized = (size: number) => Buffer.concat([red, Buffer.alloc(size - red.length)]);
  const has = new Map<string, Uint8Array>([
    ["a", sized(10 * megabyte)],
    ["b", sized(10 * megabyte)],
    ["c", sized(5 * megabyte)],
  ]);
  const asked: [string, number][] = [];
  const at = await server(real, {}, undefined, async (_dir, path, most) => {
    asked.push([path.slice(0, 1), most]);
    return fileOf(has.get(path.slice(0, 1)) ?? red, most);
  });

  const src = (letter: string) => addressOf(kept + "/" + nameOf(letter));
  const letters = ["a", "b", "c", "d"];
  await at.png(pageOf(letters.map((letter, at) => shot(10 + at, src(letter)))));
  expect(asked).toEqual([
    ["a", 10 * megabyte],
    ["b", 10 * megabyte],
    ["c", 5 * megabyte],
  ]);
  await at.close();
}, 60_000);

test("a daemon that does not answer holds no drawing up: its picture stays an empty box, the next one is there", async () => {
  const plain = await server(real);
  const red = Buffer.from(
    await plain.png(pageOf([box(10, "height:200px;background:rgb(200,0,0)")])),
    "base64",
  );
  await plain.close();
  const at = await server(real, {}, undefined, (_dir, path, most) =>
    path === nameOf("a") ? new Promise(() => undefined) : Promise.resolve(fileOf(red, most)),
  );

  const inPage = "data:image/png;base64," + red.toString("base64");
  const src = (letter: string) => addressOf(kept + "/" + nameOf(letter));
  expect(await at.png(pageOf([shot(10, src("a")), shot(11, src("b"))]))).toBe(
    await at.png(pageOf([shot(10, ""), shot(11, inPage)])),
  );
  await at.close();
}, 60_000);
