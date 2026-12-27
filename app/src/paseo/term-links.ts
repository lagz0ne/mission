import { resource } from "@tinkered/core";
import type { IBufferRange, ILink, Terminal } from "@xterm/xterm";

import { bareEnds } from "./links";

type Hit = { href: string; first: number; last: number; label: string; plain?: boolean };
type Point = { clientX: number; clientY: number };

/** Plain addresses are logical lines. Offsets in the match are UTF-16, while xterm ranges
 * count cells, including the second cell of a wide character. Never join across a hard return. */
const printed = resource({
  label: "paseo.terminals.printed",
  depends: { bareEnds },
  factory:
    ({ bareEnds }) =>
    (screen: Terminal, y: number) => {
      const buffer = screen.buffer.active;
      const cols = screen.cols;
      let start = y - 1;
      while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
      let text = "";
      const positions: number[] = [];

      const append = (row: number) => {
        const line = buffer.getLine(row);
        if (!line) return;
        for (let x = 0; x < cols; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          const part = cell.getChars() || " ";
          text += part;
          for (let i = 0; i < part.length; i++) positions.push(row * cols + x);
        }
      };
      let row = start;
      do {
        append(row++);
        if (positions.length > 16384) return [];
      } while (buffer.getLine(row)?.isWrapped);
      const point = (at: number) => ({ x: (at % cols) + 1, y: Math.floor(at / cols) + 1 });

      return [...text.matchAll(/https?:\/\/[^\s<>"«»]+/gi)].flatMap((match) => {
        const href = bareEnds.trim(match[0]);
        const first = positions[match.index];
        const last = positions[match.index + href.length - 1];
        if (first === undefined || last === undefined) return [];
        return [{ href, range: { start: point(first), end: point(last) } }];
      });
    },
});

/** Read the printed label for the question. xterm supplies the whole OSC 8 target but
 * only the range on the row under the pointer. Its linked cells are underlined. */
const labelOf = resource({
  label: "paseo.terminals.linkLabel",
  factory:
    () =>
    (screen: Terminal, href: string, range: IBufferRange, plain = false): Hit => {
      const { cols } = screen;
      const buffer = screen.buffer.active;
      const offset = ({ x, y }: IBufferRange["start"]) => (y - 1) * cols + x - 1;
      let first = offset(range.start);
      let last = offset(range.end);
      if (plain) return { href, first, last, label: href, plain };

      const line = (at: number) => buffer.getLine(Math.floor(at / cols));
      const cell = (at: number) => line(at)?.getCell(at % cols);
      const continues = (at: number) => cell(at)?.isUnderline();
      const wraps = (at: number) => at % cols !== 0 || line(at)?.isWrapped;
      // Only extend xterm's row range across a soft wrap.
      const before = () => first > 0 && wraps(first) && continues(first - 1);
      const after = () => wraps(last + 1) && continues(last + 1);
      if (first % cols === 0) while (before()) first--;
      if (last % cols === cols - 1) while (after()) last++;

      let label = "";
      const character = (i: number) => cell(i)?.getChars() ?? "";
      for (let i = first; i <= last; i++) label += character(i);
      return { href, first, last, label };
    },
});

const address = resource({
  label: "paseo.terminals.address",
  factory: () => (text: string) => {
    try {
      return new URL(text);
    } catch {
      return undefined;
    }
  },
});

const visit = resource({
  label: "paseo.terminals.visit",
  depends: { bareEnds, address },
  factory: ({ bareEnds, address }) => {
    const namedHost = (label: string) => {
      const named = label.match(
        /https?:\/\/[^\s<>"']+|\blocalhost(?=[:/?#\s]|$)|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[\p{L}\d-]{1,63}\.)+\p{L}{2,}/iu,
      )?.[0];
      if (!named) return;
      const text = bareEnds.trim(named);
      return address(text.includes("://") ? text : "https://" + text)?.hostname;
    };
    return ({ href, label }: Hit) => {
      if (!/^https?:\/\//i.test(href)) return;
      const url = address(href);
      if (!url) return;

      const host = href === label ? undefined : namedHost(label);
      if (host && host !== url.hostname && !window.confirm("Open this address?\n" + url.href)) {
        return;
      }
      window.open(href, "_blank", "noopener,noreferrer");
    };
  },
});

/** Use xterm's providers for both kinds of link. Touch can synthesize a mousemove on
 * the hidden textarea a row below the finger. Ask at the original point, locally on
 * the screen, so the mouse event never bubbles to the terminal's PTY mouse reporter. */
export const termLinks = resource({
  label: "paseo.terminals.links",
  depends: { printed, labelOf, visit },
  factory:
    ({ printed, labelOf, visit }) =>
    (screen: Terminal, signal: AbortSignal) => {
      const grid = screen.element?.querySelector<HTMLElement>(".xterm-screen");
      if (!grid) return;

      let over: Hit | undefined;
      const leave = () => {
        over = undefined;
      };
      const hover = (_: MouseEvent, href: string, range: IBufferRange) => {
        over = labelOf(screen, href, range);
      };
      // Let xterm reserve non-web OSC cells too, so the plain provider cannot open
      // their label. Only visit can open anything, after checking the scheme.
      // Activation belongs to pointerup only. A compatibility mouseup must never open a second tab.
      screen.options.linkHandler = {
        activate: leave,
        hover,
        leave,
        allowNonHttpProtocols: true,
      };
      const provider = screen.registerLinkProvider({
        provideLinks(y, reply) {
          reply(
            printed(screen, y).map(({ href, range }): ILink => ({
              text: href,
              range,
              activate: leave,
              leave,
              hover: () => {
                over = labelOf(screen, href, range, true);
              },
            })),
          );
        },
      });

      const cell = (p: Point) => {
        const r = grid.getBoundingClientRect();
        const x = Math.floor(((p.clientX - r.left) * screen.cols) / r.width);
        const y = Math.floor(((p.clientY - r.top) * screen.rows) / r.height);
        if (x < 0 || x >= screen.cols || y < 0 || y >= screen.rows) return;
        return (screen.buffer.active.viewportY + y) * screen.cols + x;
      };
      const probe = (at: number) => {
        const r = grid.getBoundingClientRect();
        const y = Math.floor(at / screen.cols) - screen.buffer.active.viewportY;
        const move = (x: number, row: number) =>
          grid.dispatchEvent(
            new MouseEvent("mousemove", {
              clientX: r.left + ((x + 0.5) * r.width) / screen.cols,
              clientY: r.top + ((row + 0.5) * r.height) / screen.rows,
            }),
          );

        // A redraw can replace the link in the same cell. Leave xterm's cached line first.
        move(0, y ? 0 : 1);
        move(at % screen.cols, y);
        return over;
      };
      // xterm can miss a single OSC cell at the end of a line. At a wrap
      // ask its neighbour too, before treating the label as a plain URL.
      const across = (at: number) => {
        const { cols, rows } = screen;
        const row = Math.floor(at / cols);
        const x = at % cols;
        const buffer = screen.buffer.active;
        if (!buffer.getLine(row)?.getCell(x)?.isUnderline()) return;

        if (x === 0 && row > buffer.viewportY) return at - 1;
        if (x === cols - 1 && row + 1 < buffer.viewportY + rows) return at + 1;
        return undefined;
      };
      const hit = (at: number) => {
        const direct = probe(at);
        if (direct && !direct.plain) return direct;
        const other = across(at);
        if (other === undefined) return direct;

        const link = probe(other);
        return link && !link.plain && link.first <= at && link.last >= at ? link : direct;
      };
      const release = (at: number, link: Hit) => {
        const current = hit(at);
        if (
          current?.href === link.href &&
          current.first === link.first &&
          current.label === link.label
        ) {
          visit(current);
        }
      };
      const select = (from: number, to: number) => {
        const start = Math.min(from, to);
        screen.select(
          start % screen.cols,
          Math.floor(start / screen.cols),
          Math.abs(from - to) + 1,
        );
      };

      let press:
        | { id: number; start: PointerEvent; at: number; link: Hit; selecting: boolean }
        | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const clear = () => {
        clearTimeout(timer);
        press = undefined;
      };
      const hold = () => {
        if (!press) return;
        press.selecting = true;
        select(press.link.first, press.link.last);
      };
      grid.addEventListener(
        "pointerdown",
        (e) => {
          if (!e.isPrimary || e.button !== 0) return;
          const at = cell(e);
          if (at === undefined) return;
          const link = hit(at);
          if (!link) return;

          e.preventDefault();
          e.stopPropagation();
          grid.setPointerCapture(e.pointerId);
          press = { id: e.pointerId, start: e, at, link, selecting: false };
          timer = setTimeout(hold, 480);
        },
        { signal },
      );
      grid.addEventListener(
        "touchstart",
        (e) => {
          if (press) e.preventDefault();
        },
        { signal, passive: false },
      );
      grid.addEventListener(
        "mousemove",
        (e) => {
          if (press || over) e.stopPropagation();
        },
        { signal },
      );
      grid.addEventListener(
        "contextmenu",
        (e) => {
          if (press) e.preventDefault();
        },
        { signal },
      );
      grid.addEventListener(
        "pointermove",
        (e) => {
          if (press?.id !== e.pointerId) return;
          const { start, at } = press;
          if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 5) return;

          if (e.pointerType === "touch" && !press.selecting) return clear();
          clearTimeout(timer);
          press.selecting = true;
          select(at, cell(e) ?? at);
        },
        { signal },
      );
      grid.addEventListener(
        "pointerup",
        (e) => {
          if (press?.id !== e.pointerId) return;
          const { link, selecting } = press;
          clear();
          if (selecting) return;

          const at = cell(e);
          if (at !== undefined) release(at, link);
        },
        { signal },
      );
      const cancel = (e: PointerEvent) => {
        if (press?.id === e.pointerId) clear();
      };
      grid.addEventListener("pointercancel", cancel, { signal });
      grid.addEventListener("lostpointercapture", cancel, { signal });
      signal.addEventListener(
        "abort",
        () => {
          clear();
          provider.dispose();
        },
        { once: true },
      );
    },
});
