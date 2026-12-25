import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { copyMost, type CopyLine, type CopyView } from "./copy-contract";
import { inspect } from "./index";

// The tab writes down what is in its view, and draws nothing (the human, 12-25: "the current 8s hang the whole
// browser"): each element in view with its class names and attributes, its texts, where it is scrolled. The server draws
// it with the same build's styles (draw.server.ts). Own code, about 2 KB: rrweb-snapshot writes the whole page in one
// go, with the rows out of view, and gives the browser no turn meanwhile.

/** How long it writes before the browser gets a turn, and about how many characters go in one piece. */
const slice = 8;
const full = 24_000;

/** Attributes that load or run something, or name where to: the picture needs none of them. */
const dropped = /^(on.*|src|srcset|srcdoc|action|formaction|nonce|integrity|ping|poster|data)$/i;

/** What the page draws by itself, not from its elements: its place stays, empty. */
const boxes = new Set(["canvas", "video", "iframe", "object", "embed", "img"]);

/** Head and body parts that show nothing. */
const silent = new Set(["script", "noscript", "template", "meta", "title", "base"]);

/** The namespaces a page draws with, besides HTML's. */
const spaces = new Map<string | null, "svg" | "math">([
  ["http://www.w3.org/2000/svg", "svg"],
  ["http://www.w3.org/1998/Math/MathML", "math"],
]);

/** One element as it is written, and the nodes in it to write next. */
type Row = {
  line: Omit<Extract<CopyLine, { op: "add" }>, "id" | "in" | "op">;
  kids: readonly Node[];
};

const one = z.object({ element: z.instanceof(Element) });

/** The attributes that decide how an element looks; of a link only that it is one, not where to. */
const attrsOf = operation({
  label: "inspect.copy.attrs",
  input: one,
  run: (_, { input }) => {
    const kept: Record<string, string> = {};
    for (const { name, value } of input.element.attributes) {
      if (dropped.test(name)) continue;

      const link = name === "href" || name === "xlink:href";
      kept[name] = link && !value.startsWith("#") ? "#" : value;
    }
    return kept;
  },
});

/** What a field shows now: a password as dots, a hidden one and a file's name not at all. */
const fieldOf = operation({
  label: "inspect.copy.field",
  input: one,
  run: (_, { input: { element } }): Record<string, string> => {
    if (element.matches("option:checked")) return { selected: "" };
    if (!(element instanceof HTMLInputElement)) return {};

    const { type, value, checked } = element;
    const other = new Map([
      ["password", "•".repeat(value.length)],
      ["hidden", ""],
      ["file", ""],
    ]);
    return { value: other.get(type) ?? value, ...(checked ? { checked: "" } : {}) };
  },
});

/**
 * Does it show, or what is in it? A wrapper of display: contents has no box, so the browser never calls it visible: the
 * nearest element around it that has one says it.
 */
const showsOf = operation({
  label: "inspect.copy.shows",
  input: one,
  run: (_, { input: { element } }) => {
    let at: Element | null = element;
    while (at && !at.checkVisibility() && getComputedStyle(at).display === "contents") {
      at = at.parentElement;
    }
    return at !== null && at.checkVisibility();
  },
});

/** Is it a box out of the view? A wrapper with no size can hold what shows (a dialog, a menu): that is not. */
const outOf = operation({
  label: "inspect.copy.out",
  input: one,
  run: (_, { input: { element } }) => {
    const { width, height, top, bottom, left, right } = element.getBoundingClientRect();
    const inside = right > 0 && left < innerWidth && bottom > 0 && top < innerHeight;
    if (inside || width * height === 0) return false;

    const { display } = getComputedStyle(element);
    return display !== "inline" && display !== "contents" && !element.closest("svg");
  },
});

/** Is a picture on the screen now: loaded, in the view, and not hidden? */
const seenOf = operation({
  label: "inspect.copy.seen",
  input: z.object({ element: z.instanceof(HTMLImageElement) }),
  run: (_, { input }) => {
    const { element } = input;
    const loaded = element.complete && element.naturalWidth > 0;
    const shows = element.checkVisibility({ visibilityProperty: true, opacityProperty: true });

    // its own box, as outOf lets an inline one pass
    const { top, bottom, left, right } = element.getBoundingClientRect();
    const inside = right > 0 && left < innerWidth && bottom > 0 && top < innerHeight;
    return loaded && shows && inside;
  },
});

/**
 * A picture of the build, a small one written in the page, or one a chat shows now (/api/attachment: the server reads
 * that file itself, by the same rules); any other stays an empty box.
 */
const sourceOf = operation({
  label: "inspect.copy.source",
  input: one,
  depends: { seenOf },
  run: ({ seenOf }, { input: { element } }): Record<string, string> => {
    if (!(element instanceof HTMLImageElement)) return {};

    const src = element.currentSrc || element.src;
    if (src.startsWith(location.origin + "/assets/")) return { src: new URL(src).pathname };
    if (src.startsWith(location.origin + "/api/attachment?")) {
      return seenOf.run({ input: { element } }) ? { src: src.slice(location.origin.length) } : {};
    }

    return src.startsWith("data:image/") && src.length < 200_000 ? { src } : {};
  },
});

/** An element written empty, at the size it has now, so what is beside it keeps its place. */
const emptied = operation({
  label: "inspect.copy.empty",
  input: one,
  depends: { sourceOf },
  run: ({ sourceOf }, { input: { element } }): Record<string, string> => {
    const { width, height } = getComputedStyle(element);
    const free = "min-width:0;min-height:0;max-width:none;max-height:none;flex:none";
    const own = element.getAttribute("style") ?? "";
    const style = `${own};width:${width};height:${height};${free}`;
    return { style, ...sourceOf.run({ input: { element } }) };
  },
});

/** A style: its text, or its rules when code put them in. */
const styleRow = operation({
  label: "inspect.copy.style",
  input: z.object({ element: z.instanceof(HTMLStyleElement) }),
  run: (_, { input: { element } }): Row => {
    const rules = element.textContent ? [] : [...(element.sheet?.cssRules ?? [])];
    const text = rules.map(({ cssText }) => cssText).join("\n") || element.textContent;
    return { line: { tag: "style", attrs: {} }, kids: [document.createTextNode(text)] };
  },
});

/** What the head gives: its styles only. */
const headRow = operation({
  label: "inspect.copy.head",
  input: one,
  run: (_, { input: { element } }): Row | null => {
    if (element === document.head) {
      return { line: { tag: "head", attrs: {} }, kids: [...element.childNodes] };
    }
    if (!(element instanceof HTMLLinkElement) || element.rel !== "stylesheet") return null;

    const href = new URL(element.href, location.href).pathname;
    return { line: { tag: "link", attrs: { rel: "stylesheet", href } }, kids: [] };
  },
});

/** How an element of the body is written: as it shows, or as an empty box; and the nodes in it. */
const bodyRow = operation({
  label: "inspect.copy.body",
  input: one,
  depends: { attrsOf, fieldOf, showsOf, outOf, emptied },
  run: ({ attrsOf, fieldOf, showsOf, outOf, emptied }, { input }): Row => {
    const { element } = input;
    const tag = element.localName;
    const ns = spaces.get(element.namespaceURI);
    const attrs = { ...attrsOf.run({ input }), ...fieldOf.run({ input }) };
    const line = { tag, attrs, ...(ns ? { ns } : {}) };
    if (!showsOf.run({ input })) return { line, kids: [] };
    if (boxes.has(tag) || outOf.run({ input })) {
      return { line: { ...line, attrs: { ...attrs, ...emptied.run({ input }) } }, kids: [] };
    }

    const { scrollLeft, scrollTop } = element;
    const at: { scroll?: [number, number] } =
      scrollLeft || scrollTop ? { scroll: [scrollLeft, scrollTop] } : {};
    const typed = element instanceof HTMLTextAreaElement;
    const kids = typed ? [document.createTextNode(element.value)] : [...element.childNodes];
    return { line: { ...line, ...at }, kids };
  },
});

/** How an element is written; null when it is left out. */
const rowOf = operation({
  label: "inspect.copy.row",
  input: one,
  depends: { styleRow, headRow, bodyRow },
  run: ({ styleRow, headRow, bodyRow }, { input }) => {
    const { element } = input;
    if (element instanceof HTMLStyleElement) return styleRow.run({ input: { element } });
    if (document.head.contains(element)) return headRow.run({ input });

    const leftOut = silent.has(element.localName) || element.hasAttribute("data-left-out");
    return leftOut ? null : bodyRow.run({ input });
  },
});

/** A copy as it is written: the lines that wait to go, how much there is, and what is only an empty box, by its tag. */
export const copySheet = resource({
  label: "inspect.copy.sheet",
  depends: { rowOf },
  factory:
    ({ rowOf }) =>
    () => {
      const todo: { node: Node; in: number }[] = [{ node: document.documentElement, in: 0 }];
      const count = { lines: 0, size: 0 };
      const left: Record<string, number> = {};
      const waits: { lines: CopyLine[]; size: number } = { lines: [], size: 0 };
      const put = (line: CopyLine, size: number) => {
        waits.lines.push(line);
        waits.size += size;
        count.lines++;
        count.size += size;
      };

      const element = (one: Element, into: number) => {
        const row = rowOf.run({ input: { element: one } });
        if (!row) return;

        const id = count.lines + 1;
        const { tag, attrs } = row.line;
        if (boxes.has(tag) && !attrs.src) left[tag] = (left[tag] ?? 0) + 1;

        const size = Object.entries(attrs).reduce(
          (sum, [name, value]) => sum + name.length + value.length,
          80,
        );
        put({ op: "add", id, in: into, ...row.line }, size);
        for (const kid of row.kids.toReversed()) todo.push({ node: kid, in: id });
      };
      return {
        count,
        left,
        /** writes the next node; false when there is none */
        next: () => {
          const next = todo.pop();
          if (next?.node instanceof Element) element(next.node, next.in);
          else if (next?.node instanceof Text) {
            const { data } = next.node;
            put({ op: "text", id: count.lines + 1, in: next.in, text: data }, data.length + 40);
          }
          return next !== undefined;
        },
        /** the lines that wait, when they fill a piece (or all of them) */
        piece: (all: boolean) => {
          if (waits.lines.length === 0 || (!all && waits.size < full)) return null;

          const { lines } = waits;
          waits.lines = [];
          waits.size = 0;
          return lines;
        },
      };
    },
});

/** What is around the writing: the page's view, a turn for the browser, the page's changes, the server's word. */
export const copyPage = resource({
  label: "inspect.copy.page",
  factory: () => ({
    /** the whole view, or with the box of a part in it; null: none of that part is in the view */
    view: (part?: Element): CopyView | null => {
      const view = {
        width: innerWidth,
        height: innerHeight,
        scale: devicePixelRatio,
        touch: matchMedia("(pointer: coarse)").matches,
        dark: matchMedia("(prefers-color-scheme: dark)").matches,
      };
      if (!part) return view;

      const box = part.getBoundingClientRect();
      const [x, y] = [Math.max(0, box.x), Math.max(0, box.y)];
      const width = Math.min(innerWidth, box.right) - x;
      const height = Math.min(innerHeight, box.bottom) - y;
      return width >= 1 && height >= 1 ? { ...view, clip: { x, y, width, height } } : null;
    },
    /** why the pieces did not all go: the server refuses a copy that is too large, of lines or of size; "": they did */
    refusal: async (sent: Promise<{ kind: string }>[]) => {
      const said = await Promise.all(sent).catch(() => null);
      if (!said) return "The server did not answer.";

      return said.every((one) => one.kind === "taken") ? "" : "The server could not take the copy.";
    },
    /** a message, not a timer: a hidden tab's timers wait a second each */
    turn: () =>
      new Promise<void>((done) => {
        const { port1, port2 } = new MessageChannel();
        port1.addEventListener("message", () => {
          port1.close();
          done();
        });
        port1.start();
        port2.postMessage(0);
      }),
    /** counts the changes to the page from now on */
    changes: () => {
      const seen = { changes: 0 };
      const watcher = new MutationObserver((all) => (seen.changes += all.length));
      const all = { subtree: true, childList: true, characterData: true, attributes: true };
      watcher.observe(document, all);
      return {
        stop: () => {
          seen.changes += watcher.takeRecords().length;
          watcher.disconnect();
          return seen.changes;
        },
      };
    },
  }),
});

/**
 * Writes the view down and sends it to the server in pieces, a slice at a time: the browser takes its turn (a tap, a
 * frame) between two. It says how long that took, and whether the page changed meanwhile: then the copy can hold two
 * moments. left: what is only an empty box in it, by its tag.
 */
export const writeCopy = operation({
  label: "inspect.copy",
  input: z.object({ clip: z.optional(z.instanceof(Element)) }),
  depends: { sheet: copySheet, page: copyPage, send: inspect.api["inspect.piece"] },
  run: async ({ sheet, page, send }, { input }) => {
    const view = page.view(input.clip);
    if (!view) return { kind: "failed", why: "It is not in the view." } as const;

    const copy = crypto.randomUUID();
    const paper = sheet();
    const sent: Promise<{ kind: string }>[] = [];
    const post = (all: boolean) => {
      const lines = paper.piece(all);
      if (lines) sent.push(send.run({ input: { copy, at: sent.length, lines } }));
    };

    const started = performance.now();
    const watch = page.changes();
    let since = started;
    while (paper.next() && paper.count.lines <= copyMost.lines) {
      post(false);
      if (performance.now() - since < slice) continue;

      await page.turn();
      since = performance.now();
    }
    post(true);

    const took = Math.round(performance.now() - started);
    const changed = watch.stop() > 0;
    const why = await page.refusal(sent);
    if (why) return { kind: "failed", why } as const;

    const wrote = { took, changed, ...paper.count };
    return { kind: "written", copy, pieces: sent.length, view, wrote, left: paper.left } as const;
  },
});
