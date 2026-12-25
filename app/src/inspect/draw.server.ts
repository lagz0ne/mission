import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { childModule } from "@/paseo/profile-cli.server";

import { copyAsk, inspectApi, type Drawn } from "./contract";
import { copyMost, type CopyLine, type CopyView } from "./copy-contract";

// The server draws the copy a tab wrote of its view (copy.ts): a Chrome with no window opens an empty page, builds the
// copy in it with this build's own styles and fonts, and takes the picture. The copy came from outside, so it is
// treated so: no script of it runs, the page gets nothing but the app's own files and the pictures of its chat that this
// server read before, Chrome keeps its sandbox, and
// each one gets a profile of its own, a time limit, and is closed after its one picture.

/** The server's env. APP_CHROME: the Chrome that draws; else one is looked for. */
export const env = tag<Readonly<Record<string, string | undefined>>>({
  label: "inspect.env",
  default: {},
});

/** The files of the app's own page, by their paths (/assets/…): all that a drawing may load. */
export const files = tag<Readonly<Record<string, string>>>({ label: "inspect.files", default: {} });

/** A file as Chrome gets it. */
type Served = { type: string; body: Uint8Array };

/**
 * The slot that reads a picture a chat shows, by the path in its address (paseo/attachment.server.ts): null for one it
 * may not read, that is no picture, or is larger than `most` bytes. A server without it draws an empty box.
 */
export const chatPicture = tag<
  Operation.Handle<Promise<Served | null>, { path: string; host?: string; most: number }>
>({ label: "inspect.picture.read" });

/** The pictures of a chat in one drawing: how many, how large one is and all are (bytes), how long one and all may take (ms). */
const pictureMost = {
  count: 40,
  one: 10 * 1024 * 1024,
  all: 25 * 1024 * 1024,
  wait: 3_000,
  waits: 6_000,
};

/** How long one picture may take, Chrome's start with it. */
export const drawWait = tag<number>({ label: "inspect.draw.wait", default: 15_000 });

/** A copy waits `kept` ms at most; all that wait are held to a count (an ask to every tab) and to a size together. */
const most = {
  copies: 64,
  size: copyMost.size * 8,
  kept: 60_000,
  waiting: 3,
  pixels: 24_000_000,
  scale: 3,
};

/** The copies that came in pieces and wait to be drawn, for a minute; the oldest go when there is too much. */
export const copies = resource({
  label: "inspect.copies",
  factory: (_, { defer }) => {
    type Kept = {
      pieces: Map<number, CopyLine[]>;
      lines: number;
      size: number;
      timer: ReturnType<typeof setTimeout>;
    };
    const open = new Map<string, Kept>();
    const drop = (copy: string) => {
      clearTimeout(open.get(copy)?.timer);
      open.delete(copy);
    };
    /** makes room beside this copy: the oldest others go while there are too many, or too much of them */
    const room = (copy: string) => {
      for (const other of open.keys()) {
        const size = open.values().reduce((sum, one) => sum + one.size, 0);
        if (open.size <= most.copies && size <= most.size) return;
        if (other !== copy) drop(other);
      }
    };
    const fresh = (copy: string) => {
      const timer = setTimeout(() => drop(copy), most.kept);
      const kept: Kept = { pieces: new Map(), lines: 0, size: 0, timer };
      open.set(copy, kept);
      return kept;
    };

    defer(() => [...open.keys()].forEach(drop));
    return {
      /** Keeps a piece; false when the copy got larger than one may be, and none of it stays. */
      keep: (copy: string, at: number, lines: CopyLine[]) => {
        const kept = open.get(copy) ?? fresh(copy);
        kept.lines += lines.length;
        kept.size += JSON.stringify(lines).length;
        kept.pieces.set(at, lines);

        // written as JSON a copy is about twice its texts
        const fits = kept.lines <= copyMost.lines && kept.size <= copyMost.size * 2;
        if (!fits) drop(copy);
        room(copy);
        return fits;
      },
      /** The whole copy, in order, once: it is not kept after. Null when a piece is missing. */
      take: (copy: string, pieces: number) => {
        const kept = open.get(copy);
        drop(copy);
        if (!kept || kept.pieces.size !== pieces) return null;

        return [...kept.pieces].sort(([a], [b]) => a - b).flatMap(([, lines]) => lines);
      },
    };
  },
});

/** Playwright's own Chrome in its folder, the newest; null for none. */
const playwrightChrome = operation({
  label: "inspect.chrome.playwright",
  depends: { env },
  run: async ({ env }) => {
    const own = env.HOME ? join(env.HOME, ".cache/ms-playwright") : "";
    const cwd = env.PLAYWRIGHT_BROWSERS_PATH || own;
    if (!cwd) return null;

    const inside = "chromium_headless_shell-*/*/{chrome-headless-shell,headless_shell}";
    const scan = new Bun.Glob(inside).scan({ cwd, absolute: true });
    const found = await Array.fromAsync(scan).catch(() => []);
    // by the build number in its folder's name
    return found.toSorted((a, b) => b.localeCompare(a, "en", { numeric: true }))[0] ?? null;
  },
});

/** What a Chrome is called on a PATH. */
const names = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "chrome-headless-shell",
];

/** The Chrome of this machine: the one the env names, one on the PATH, or Playwright's; null for none. */
export const findChrome = operation({
  label: "inspect.chrome.find",
  depends: { env, playwrightChrome },
  run: async ({ env, playwrightChrome }) => {
    if (env.APP_CHROME) return (await Bun.file(env.APP_CHROME).exists()) ? env.APP_CHROME : null;

    const PATH = env.PATH ?? "";
    const found = names.map((name) => Bun.which(name, { PATH })).find((path) => path !== null);
    return found ?? playwrightChrome.run();
  },
});

/** Where the copy is built: no server is there, each file it asks for is answered here. */
const origin = "http://copy.invalid";

/** The address of a chat's picture in a line of a copy, as the tab wrote it; "" for any other line. */
const addressIn = operation({
  label: "inspect.draw.address",
  input: z.custom<CopyLine>((line) => line instanceof Object),
  run: (_, { input: line }) => {
    const src = line.op === "add" && line.tag === "img" ? (line.attrs.src ?? "") : "";
    return src.startsWith("/api/attachment?") ? src : "";
  },
});

/**
 * Reads the pictures of a copy's chat, before Chrome starts: Chrome asks no one for them. By their address; one that is
 * not there was not read, is no picture, came too late, or is one too many: its box stays empty.
 */
export const readPictures = operation({
  label: "inspect.draw.pictures",
  input: z.object({ lines: z.custom<CopyLine[]>(Array.isArray) }),
  depends: { read: chatPicture.optional, addressIn },
  run: async ({ read, addressIn }, { input, clock }) => {
    const got = new Map<string, Served>();
    if (!read.present) return got;

    const wanted = [...new Set(input.lines.map((line) => addressIn.run({ input: line })))].filter(
      (address) => address !== "",
    );
    const end = clock.currentTimeMillis() + pictureMost.waits;
    let left = pictureMost.all;
    for (const address of wanted.slice(0, pictureMost.count)) {
      const wait = Math.min(pictureMost.wait, end - clock.currentTimeMillis());
      // Paseo takes a limit of 0 for none
      if (wait <= 0 || left <= 0) break;

      const asked = new URL(address, origin).searchParams;
      const host = asked.get("host") ?? undefined;
      const most = Math.min(pictureMost.one, left);
      const timer = new AbortController();
      const file = await Promise.race([
        read.value
          .run({ input: { path: asked.get("path") ?? "", host, most }, signal: timer.signal })
          .catch(() => null),
        clock.sleep(wait, timer.signal).then(
          () => null,
          () => null,
        ),
      ]);
      timer.abort();
      if (!file) continue;

      left -= file.body.length;
      got.set(address, file);
    }
    return got;
  },
});

/** The empty page: it may show the app's styles, fonts and pictures, and those written in it; nothing else. */
const blank = {
  type: "text/html; charset=utf-8",
  body: new TextEncoder().encode("<!doctype html><html><head></head><body></body></html>"),
};

const policy =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'";

/**
 * Builds the copy in the empty page, run by Chrome's debugger (a page's own scripts are off). Text, not a function: the
 * server's build may rename or compile a function. It makes elements, never HTML from text; what could load or run
 * something is a plain box. It gives the scrolled elements a way back to their places (window.placed).
 */
const builder = String.raw`((lines, touch) => {
  const spaces = { svg: "http://www.w3.org/2000/svg", math: "http://www.w3.org/1998/Math/MathML" };
  const box = /^(script|meta|iframe|frame|frameset|object|embed|base|portal|applet)$/i;
  const drop = /^(on.*|srcset|srcdoc|action|formaction|ping|background|loading)$/i;
  const made = new Map([[0, document]]);
  const scrolled = [];
  document.documentElement.remove();
  for (const line of lines) {
    const into = made.get(line.in);
    if (!into) continue;
    if (line.op === "text") { if (into !== document) into.append(line.text); continue; }
    const style = line.tag !== "link" || (line.attrs.rel === "stylesheet" && /^\/(?!\/)/.test(line.attrs.href));
    const tag = box.test(line.tag) || !style ? "div" : line.tag;
    const element = line.ns ? document.createElementNS(spaces[line.ns], tag) : document.createElement(tag);
    for (const name of Object.keys(line.attrs)) {
      if (drop.test(name)) continue;
      try { element.setAttribute(name, line.attrs[name]); } catch {}
    }
    made.set(line.id, element);
    if (line.scroll) scrolled.push([element, line.scroll]);
    try { into.append(element); } catch {}
  }
  const still = document.createElement("style");
  still.textContent = "*,*::before,*::after{animation-delay:-100000s!important;animation-play-state:paused!important;transition:none!important;caret-color:transparent!important}";
  document.head.append(still);
  if (touch) {
    const view = document.createElement("meta");
    view.name = "viewport";
    view.content = "width=device-width, initial-scale=1";
    document.head.prepend(view);
  }
  window.placed = () => {
    for (const [element, [left, top]] of scrolled) { element.scrollLeft = left; element.scrollTop = top; }
    const pictures = [...document.images].filter((one) => one.hasAttribute("src"));
    // one that cannot be drawn goes for a new one with no address: its mark of a broken picture stays on the old one
    const shown = pictures.map((one) => one.decode().catch(() => {
      const empty = document.createElement("img");
      for (const { name, value } of one.attributes) if (name !== "src") empty.setAttribute(name, value);
      one.replaceWith(empty);
    }));
    return Promise.all([document.fonts.ready, ...shown]).then(() => true);
  };
  return true;
})`;

const said = z.looseObject({
  id: z.optional(z.number()),
  method: z.optional(z.string()),
  params: z.optional(z.looseObject({})),
  result: z.optional(z.looseObject({})),
  error: z.optional(z.looseObject({ message: z.string() })),
});

const paused = z.looseObject({
  requestId: z.string(),
  request: z.looseObject({ url: z.string() }),
});

/**
 * A Chrome with no window, spoken to through two pipes of its own (no port is open): `call` asks it one thing, `on`
 * hears what it tells. It is killed when `close` is called, and its profile goes.
 */
export const chrome = resource({
  label: "inspect.chrome",
  depends: { child: childModule },
  factory: async ({ child }, { defer }) => {
    const running = new Set<() => Promise<void>>();
    defer(async () => void (await Promise.all([...running].map((close) => close()))));
    return {
      open: async (path: string) => {
        await mkdir(tmpdir(), { recursive: true });
        const home = await mkdtemp(join(tmpdir(), "mission-draw-"));
        const flags = [
          "--headless",
          "--remote-debugging-pipe",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-gpu",
          "--disable-extensions",
          "--hide-scrollbars",
          "--user-data-dir=" + home,
          "--host-resolver-rules=MAP * ~NOTFOUND",
          "about:blank",
        ];
        // nothing of the server's env reaches it
        const clean = { HOME: home, PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: tmpdir() };
        const run = child.spawn(path, flags, {
          env: clean,
          stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
        });

        const waits = new Map<number, (one: z.infer<typeof said> | null) => void>();
        const hears = new Set<(method: string, params: unknown) => void>();
        const heard = (text: string) => {
          const one = said.parse(JSON.parse(text));
          if (one.id === undefined) {
            return hears.forEach((hear) => hear(one.method ?? "", one.params));
          }

          waits.get(one.id)?.(one);
          waits.delete(one.id);
        };
        let parts: Buffer[] = [];
        const read = (data: Buffer) => {
          let from = 0;
          for (let end = data.indexOf(0); end >= 0; end = data.indexOf(0, from)) {
            heard(Buffer.concat([...parts, data.subarray(from, end)]).toString());
            parts = [];
            from = end + 1;
          }
          parts.push(data.subarray(from));
        };

        const gone = new Promise<void>((done) => {
          const end = () => {
            for (const wait of waits.values()) wait(null);
            waits.clear();
            done();
          };
          run.once("exit", end);
          run.once("error", end);
        });
        const [, , , to, from] = run.stdio;
        from?.on("data", read);
        for (const pipe of [to, from]) pipe?.on("error", () => undefined);

        let last = 0;
        const call = (method: string, params: object, sessionId?: string) =>
          new Promise<Record<string, unknown>>((done, fail) => {
            const id = ++last;
            waits.set(id, (one) =>
              one?.result
                ? done(one.result)
                : fail(new Error(method + ": " + (one?.error?.message ?? "Chrome ended"))),
            );
            if (run.exitCode === null && run.pid && to && "write" in to) {
              return void to.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
            }
            waits.get(id)?.(null);
          });
        const close = async () => {
          run.kill("SIGKILL");
          if (run.pid) await gone;
          running.delete(close);
          await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        };
        running.add(close);
        return {
          call,
          on: (hear: (method: string, params: unknown) => void) => void hears.add(hear),
          close,
        };
      },
    };
  },
});

const value = z.looseObject({ result: z.looseObject({ value: z.unknown() }) });

/** Draws a copy in an open Chrome: the PNG in base64. pictures: those of its chat, by their address (readPictures). */
export const drawIn = operation({
  label: "inspect.draw.in",
  input: z.object({
    path: z.string(),
    lines: z.custom<CopyLine[]>(Array.isArray),
    pictures: z.instanceof(Map<string, Served>),
    view: copyAsk.shape.view,
  }),
  depends: { chrome, files, wait: drawWait, addressIn },
  run: async ({ chrome, files, wait, addressIn }, { input }): Promise<Drawn> => {
    const { width, height, touch, dark, clip } = input.view satisfies CopyView;
    // the picture is as large as the part when one is asked for, and that can be larger than the view
    const points = Math.max(width * height, clip ? clip.width * clip.height : 0);
    const scale = Math.min(input.view.scale, most.scale, Math.sqrt(most.pixels / points));
    const at = await chrome.open(input.path);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Drawn>((done) => {
      timer = setTimeout(
        () => done({ kind: "none", why: "The picture took too long to draw." }),
        wait,
      );
    });

    // a picture that was not read is an empty box, as any other the copy has no address for
    const { pictures } = input;
    const lines = input.lines.map((line) => {
      const address = addressIn.run({ input: line });
      if (line.op !== "add" || !address || pictures.has(address)) return line;

      const { src: _, ...attrs } = line.attrs;
      return { ...line, attrs };
    });
    const missing: string[] = [];
    const draw = async (): Promise<Drawn> => {
      const { targetId } = await at.call("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await at.call("Target.attachToTarget", { targetId, flatten: true });
      const page = (method: string, params: object = {}) =>
        at.call(method, params, String(sessionId));
      const run = async (expression: string) => {
        const asked = { expression, awaitPromise: true, returnByValue: true };
        return value.parse(await page("Runtime.evaluate", asked)).result.value;
      };

      const fileOf = async (path: string, address: string): Promise<Served | null> => {
        const picture = pictures.get(address);
        if (picture) return picture;

        const file = Object.hasOwn(files, path) ? files[path] : undefined;
        return file ? { type: Bun.file(path).type, body: await Bun.file(file).bytes() } : null;
      };
      // each thing the page asks for: the empty page, a file of the app, or nothing
      const answer = async (params: unknown) => {
        const { requestId, request } = paused.parse(params);
        const own = request.url.startsWith(origin + "/");
        const { pathname: path, search } = own
          ? new URL(request.url)
          : { pathname: "", search: "" };
        const file = path === "/" ? blank : await fileOf(path, path + search);
        if (!file) {
          if (path) missing.push(path);
          return page("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        }

        const responseHeaders = [
          { name: "content-type", value: file.type },
          { name: "content-security-policy", value: policy },
        ];
        const body = Buffer.from(file.body).toString("base64");
        return page("Fetch.fulfillRequest", {
          requestId,
          responseCode: 200,
          responseHeaders,
          body,
        });
      };
      at.on((method, params) => {
        if (method === "Fetch.requestPaused") void answer(params).catch(() => undefined);
      });
      await page("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      await page("Emulation.setScriptExecutionDisabled", { value: true });
      await page("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: scale,
        mobile: touch,
      });
      await page("Emulation.setTouchEmulationEnabled", { enabled: touch });
      const scheme = { name: "prefers-color-scheme", value: dark ? "dark" : "light" };
      await page("Emulation.setEmulatedMedia", { features: [scheme] });

      await page("Page.navigate", { url: origin + "/" });
      const until = async (expression: string) => {
        while (!(await run(expression))) await Bun.sleep(20);
      };
      await until('location.origin === "' + origin + '" && document.readyState === "complete"');
      await run(builder + "(" + JSON.stringify(lines) + "," + touch + ")");
      await until(
        "[...document.querySelectorAll('link')].every((one) => one.sheet) || " +
          "performance.now() > 4000",
      );
      const styles = missing.some((path) => path.endsWith(".css"));
      if (styles) {
        return { kind: "none", why: "This tab runs an older build. Update it, then try again." };
      }

      await run("window.placed()");
      const shot = await page("Page.captureScreenshot", {
        format: "png",
        ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
      });
      return { kind: "drawn", png: String(shot.data) };
    };

    try {
      const failed = (): Drawn => ({
        kind: "none",
        why: "Chrome on the server could not draw it.",
      });
      return await Promise.race([draw().catch(failed), late]);
    } finally {
      clearTimeout(timer);
      await at.close();
    }
  },
});

/** One drawing at a time; a few may wait their turn. */
const turns = resource({
  label: "inspect.draw.turns",
  factory: () => {
    const state = { waiting: 0, last: Promise.resolve() };
    return async <T>(work: () => Promise<T>) => {
      if (state.waiting >= most.waiting) return null;

      state.waiting++;
      const mine = state.last.then(work);
      state.last = mine.then(
        () => undefined,
        () => undefined,
      );
      return mine.finally(() => state.waiting--);
    };
  },
});

/** A piece of a copy, from a tab. */
export const piece = operation({
  label: "inspect.piece.take",
  input: inspectApi["inspect.piece"].input,
  depends: { copies },
  run: ({ copies }, { input }) =>
    copies.keep(input.copy, input.at, input.lines)
      ? ({ kind: "taken" } as const)
      : ({ kind: "full" } as const),
});

/** The picture of a copy that came; or why there is none, in plain words. */
export const draw = operation({
  label: "inspect.draw",
  input: copyAsk,
  depends: { copies, findChrome, readPictures, drawIn, turns },
  run: async ({ copies, findChrome, readPictures, drawIn, turns }, { input }): Promise<Drawn> => {
    const lines = copies.take(input.copy, input.pieces);
    if (!lines) return { kind: "none", why: "The copy of the page did not arrive whole." };

    const path = await findChrome.run();
    if (!path) return { kind: "none", why: "There is no Chrome on the server to draw it." };

    const { view } = input;
    const drawn = await turns(async () => {
      const pictures = await readPictures.run({ input: { lines } });
      return drawIn.run({ input: { path, lines, pictures, view } });
    });
    return drawn ?? { kind: "none", why: "The server draws other pictures now. Try again." };
  },
});
