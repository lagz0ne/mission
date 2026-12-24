import { useNavigate, useParams } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { lazy, Suspense, type ReactNode } from "react";

import { pickNewFor } from "@/board/new-for";
import { pagesOf } from "@/chats/pages";
import { Kbd, KbdGroup } from "@/components/ui/kbd";

import {
  briefOpen,
  flipPalette,
  keySheet,
  setBrief,
  setKeySheet,
  setMenu,
  setTip,
  tip,
  tipSides,
} from "./state";

// The desktop's keys (the human, 12-14: "shortcuts needed"), written once: what runs them (Keys), what the tooltips
// and the palette show, and the sheet of every key (?) all read this table. As VS Code, Linear and Slack have them:
// the command menu, the sidebar on B, the next item on Alt and an arrow, a sheet on ?. While typing, ⌘B
// and ⌘. still run: they type nothing, and VS Code's, Slack's and Linear's run from a text field too (the
// human, 12-15: "in the main chat box ... ctrl - B, I expect it to work"). The rest is the text's there:
// c, ?, Esc, Alt and an arrow type or move the caret, and ⌘, would leave a draft. "mod" is ⌘ on a Mac only
// (Ctrl+B is the caret's key there), Ctrl elsewhere, and a key wants no other: ⌃C on a Mac is not C. A
// terminal (xterm) keeps every key. Held, only Alt and an arrow go on (mission after mission); a toggle
// runs once. ⌘K runs here too; ⌘F is the chat's (src/chats/mission-chat.tsx), through pressed().

/** Every key: what it is called, and its keys ("mod" is ⌘ on a Mac, Ctrl elsewhere). */
export const keymap = {
  palette: { keys: ["mod", "k"], label: "Command menu" },
  find: { keys: ["mod", "f"], label: "Find in the chat" },
  menu: { keys: ["mod", "b"], label: "Show or fold the missions" },
  brief: { keys: ["mod", "."], label: "Fold or open the brief" },
  previous: { keys: ["alt", "ArrowUp"], label: "The mission above" },
  next: { keys: ["alt", "ArrowDown"], label: "The mission below" },
  create: { keys: ["c"], label: "New mission" },
  settings: { keys: ["mod", ","], label: "Settings" },
  help: { keys: ["?"], label: "Every key" },
  close: { keys: ["Escape"], label: "Close what is on top" },
} as const;

export type KeyName = keyof typeof keymap;

/** The keys that run from a text field too: they type nothing, and lose nothing typed. */
const whileTyping: readonly KeyName[] = ["palette", "find", "menu", "brief"];

/** The keys that go on while held: the next mission, and the next. */
export const repeating: readonly KeyName[] = ["previous", "next"];

/** Reads the table: a key's caps as this machine shows them, and whether a key press is it. */
export const keys = resource({
  label: "shell.keys",
  factory: () => {
    const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
    const caps = new Map<string, string>([
      ["mod", mac ? "⌘" : "Ctrl"],
      ["alt", mac ? "⌥" : "Alt"],
      ["ArrowUp", "↑"],
      ["ArrowDown", "↓"],
      ["Escape", "Esc"],
    ]);
    const inTerminal: readonly KeyName[] = mac ? ["palette"] : [];
    const is = (event: KeyboardEvent, name: KeyName): boolean => {
      const parts: readonly string[] = keymap[name].keys;
      const key = parts.at(-1) ?? "";
      const mod = parts.includes("mod");
      // this machine's mod, and never the other one: ⌃ on a Mac, the Windows key elsewhere
      const [own, other] = mac ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
      return (
        own === mod &&
        !other &&
        !(mod && event.shiftKey) &&
        event.altKey === parts.includes("alt") &&
        event.key.toLowerCase() === key.toLowerCase()
      );
    };
    return {
      /** The names in the table's order. */
      names: Object.keys(keymap).filter((name): name is KeyName => name in keymap),
      caps: (name: KeyName): string[] =>
        keymap[name].keys.map((one) => caps.get(one) ?? one.toUpperCase()),
      is,
      /**
       * Which of `among` a key press is, if any: none in an IME's composition; in a terminal (xterm keeps the
       * shell's keys) only ⌘K on a Mac, no shell key there (Ctrl+K elsewhere is the shell's kill-line); in a text
       * field, only the keys that type nothing and lose nothing (whileTyping).
       */
      pressed: (event: KeyboardEvent, among: readonly KeyName[]): KeyName | undefined => {
        if (event.isComposing) return undefined;

        const target = event.target instanceof Element ? event.target : null;
        const allowed = target?.closest(".xterm")
          ? inTerminal
          : target?.closest("input, textarea, select, [contenteditable='true']")
            ? whileTyping
            : among;
        return among.find((one) => allowed.includes(one) && is(event, one));
      },
    };
  },
});

/** A key's caps, as the tooltips, the palette and the sheet show them. */
export function KeyCaps({ name }: { name: KeyName }) {
  const all = useResource(keys);
  return (
    <KbdGroup>
      {all.caps(name).map((one) => (
        <Kbd key={one}>{one}</Kbd>
      ))}
    </KbdGroup>
  );
}

// The sheet is not start code: its file loads on the first ?.
const KeySheet = lazy(() => import("./key-sheet").then((m) => ({ default: m.KeySheet })));

/**
 * Runs the keys: a listener on the window, set again at each render so it reads the screen as it is now. On a
 * mission's screen, the next mission is the menu's order (pagesOf); the missions and the brief fold as their buttons do.
 */
function Keys() {
  const all = useResource(keys);
  const navigate = useNavigate();
  const here = useParams({ strict: false });
  const pages = useData(pagesOf({}));
  const open = useData(briefOpen);
  const sheet = useData(keySheet);
  const fold = useRun(setMenu);
  const brief = useRun(setBrief);
  const help = useRun(setKeySheet);
  const flip = useRun(flipPalette);
  const pick = useRun(pickNewFor);

  const at = pages.findIndex((one) => one.project === here.project && one.slug === here.slug);
  const [above, below] = at < 0 ? [] : [pages[at - 1], pages[at + 1]];
  const actions: Partial<Record<KeyName, () => void>> = {
    palette: () => flip.run(),
    menu: () => {
      const list = document.querySelector("[aria-label='Missions menu'], [data-place-menu]");
      const folded = !list || getComputedStyle(list).display === "none";
      // over the chat only below lg (state.ts, menu); from lg a column
      const shown = window.matchMedia("(min-width: 64rem)").matches ? "open" : "over";
      fold.run({ input: folded ? shown : "shut" });

      if (!list) void navigate({ to: "/" });
    },
    brief: () => {
      // stacked (narrow), the brief lies under the chat: its bar button shows it; wide, it folds to the right
      const stacked = document.querySelector<HTMLElement>("[aria-label='The brief']");
      if (stacked?.checkVisibility()) return stacked.click();
      brief.run({ input: !open });
    },
    previous: () => above && void navigate({ to: "/m/$project/$slug", params: above }),
    next: () => below && void navigate({ to: "/m/$project/$slug", params: below }),
    create: () => {
      const trigger = document.querySelector<HTMLElement>("button[aria-label='New mission']");
      if (!trigger) return;
      pick.run({ input: null });
      trigger.click();
    },
    settings: () => void navigate({ to: "/settings" }),
    help: () => help.run({ input: true }),
  };
  const live = all.names.filter((one) => actions[one]);
  return (
    <>
      <span
        hidden
        ref={() => {
          const onKey = (event: KeyboardEvent) => {
            const name = all.pressed(event, live);
            if (!name) return;

            // the browser's own key goes on a held key's repeats too (Firefox's bookmarks on Ctrl+B)
            event.preventDefault();
            if (event.repeat && !repeating.includes(name)) return;
            actions[name]?.();
          };
          window.addEventListener("keydown", onKey);
          return () => window.removeEventListener("keydown", onKey);
        }}
      />
      {sheet ? (
        <Suspense fallback={null}>
          <KeySheet />
        </Suspense>
      ) : null}
    </>
  );
}

/**
 * What the tips' watch holds between renders (a run of setTip draws TipWatch again, and its listener with it): the
 * timer of a tip to come, the control it is on, whether its tip shows, and when the last one went.
 */
const tipWatch = resource({
  label: "shell.tipWatch",
  depends: {},
  factory: (_, { closing }) => {
    const at: {
      timer: number;
      on: Element | null;
      shown: boolean;
      gone: number;
      closing: AbortSignal;
    } = {
      timer: 0,
      on: null,
      shown: false,
      gone: 0,
      closing,
    };
    // a tip still to come when the scope closes comes no more: its setTip would run on a closed scope
    closing.addEventListener("abort", () => window.clearTimeout(at.timer), { once: true });
    return at;
  },
});

/**
 * Watches the mouse and the keyboard's focus for a control with a tip (data-tip, src/components/tip.tsx), as Base UI's
 * tooltips do: half a second on the first, at once on the next one within 0.4 s; a press, a scroll or leaving takes it
 * away. A touch shows none. The tip says what the control says, and where it is (TipLayer places it).
 */
function TipWatch() {
  const show = useRun(setTip);
  const at = useResource(tipWatch);
  return (
    <span
      hidden
      ref={() => {
        const quit = new AbortController();
        const options = { capture: true, signal: quit.signal };
        document.addEventListener(
          "pointerover",
          (event) => {
            const target =
              event.target instanceof Element ? event.target.closest("[data-tip]") : null;
            if (event.pointerType !== "mouse" || !target || target === at.on) return;

            window.clearTimeout(at.timer);
            at.on = target;
            const wait = Date.now() - at.gone < 400 ? 0 : 500;
            at.timer = window.setTimeout(() => {
              // a timer that got past the clear as the scope closed shows nothing
              if (at.closing.aborted) return;

              at.shown = true;
              show.run({
                input: {
                  label: target.getAttribute("data-tip"),
                  keys: target.getAttribute("data-tip-keys"),
                  side: target.getAttribute("data-tip-side"),
                  instant: wait === 0,
                  box: target.getBoundingClientRect(),
                },
              });
            }, wait);
          },
          options,
        );
        document.addEventListener(
          "focusin",
          (event) => {
            const target =
              event.target instanceof Element ? event.target.closest("[data-tip]") : null;
            if (!target?.matches(":focus-visible")) return;

            window.clearTimeout(at.timer);
            at.on = target;
            at.shown = true;
            show.run({
              input: {
                label: target.getAttribute("data-tip"),
                keys: target.getAttribute("data-tip-keys"),
                side: target.getAttribute("data-tip-side"),
                instant: true,
                box: target.getBoundingClientRect(),
              },
            });
          },
          options,
        );
        for (const name of ["pointerout", "pointerdown", "focusout", "scroll"] as const) {
          document.addEventListener(
            name,
            (event) => {
              const to =
                "relatedTarget" in event && event.relatedTarget instanceof Element
                  ? event.relatedTarget.closest("[data-tip]")
                  : null;
              if (!at.on || to === at.on) return;

              window.clearTimeout(at.timer);
              if (at.shown) at.gone = Date.now();

              at.on = null;
              at.shown = false;
              show.run({ input: null });
            },
            options,
          );
        }

        // a tip to come stays set: this runs again at each draw (a run of setTip draws it), and the timer is the watch's
        return () => quit.abort();
      }}
    />
  );
}

/** Where a tip lies from its point, by its side. */
const tipPlaces = {
  top: "-translate-x-1/2 -translate-y-full origin-bottom",
  bottom: "-translate-x-1/2 origin-top",
  left: "-translate-x-full -translate-y-1/2 origin-right",
  right: "-translate-y-1/2 origin-left",
} as const;

/** The one tip on screen: its words and its key, 6px from its control on its side, kept inside the window. */
function TipLayer() {
  const shown = useData(tip);
  const all = useResource(keys);
  if (!shown) return null;

  const { box } = shown;
  const side = tipSides.find((one) => one === shown.side) ?? "bottom";
  const [x, y] = {
    top: [box.left + box.width / 2, box.top - 6] as const,
    bottom: [box.left + box.width / 2, box.bottom + 6] as const,
    left: [box.left - 6, box.top + box.height / 2] as const,
    right: [box.right + 6, box.top + box.height / 2] as const,
  }[side];
  const name = all.names.find((one) => one === shown.keys);
  return (
    <div
      key={`${shown.label} ${x} ${y}`}
      role="tooltip"
      data-slot="tooltip-content"
      data-side={side}
      data-instant={shown.instant ? "" : undefined}
      ref={(layer) => {
        if (!layer) return;

        layer.style.marginLeft = "";
        const edge = layer.getBoundingClientRect();
        const shift =
          edge.left < 8 ? 8 - edge.left : Math.min(0, window.innerWidth - 8 - edge.right);
        layer.style.marginLeft = `${shift}px`;
      }}
      style={{ left: x, top: y }}
      className={cn(
        "pointer-events-none fixed z-50 inline-flex w-max max-w-xs items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background transition-[opacity,scale] duration-150 ease-out has-data-[slot=kbd]:pr-1.5 data-instant:transition-none starting:scale-95 starting:opacity-0",
        tipPlaces[side],
      )}
    >
      {shown.label}
      {name ? <KeyCaps name={name} /> : null}
    </div>
  );
}

/** The desktop's frame: the keys, and the tips. */
export function Desk({ children }: { children: ReactNode }) {
  return (
    <>
      <Keys />
      <TipWatch />
      {children}
      <TipLayer />
    </>
  );
}
