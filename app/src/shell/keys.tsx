import { useNavigate, useParams } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { lazy, Suspense, type ReactNode } from "react";

import { pagesOf } from "@/chats/pages";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { TooltipProvider } from "@/components/ui/tooltip";

import { briefOpen, keySheet, panel, setBrief, setKeySheet, setMenu, setPanel } from "./state";

// The desktop's keys (the human, 12-14: "shortcuts needed"), written once: what runs them (Keys), what the tooltips
// and the palette show, and the sheet of every key (?) all read this table. As VS Code, Linear and Slack have them:
// the command menu, the sidebar on B, the next item on Alt and an arrow, a sheet on ?. A key in a text field is the
// text's: none of these runs while typing (⌘K is the palette's own, src/shell/index.ts; ⌘F the chat's).

/** Every key: what it is called, and its keys ("mod" is ⌘ on a Mac, Ctrl elsewhere). */
export const keymap = {
  palette: { keys: ["mod", "k"], label: "Command menu" },
  find: { keys: ["mod", "f"], label: "Find in the chat" },
  menu: { keys: ["mod", "b"], label: "Show or fold the missions" },
  brief: { keys: ["mod", "."], label: "Fold or open the brief" },
  legs: { keys: ["mod", "i"], label: "All legs" },
  previous: { keys: ["alt", "ArrowUp"], label: "The mission above" },
  next: { keys: ["alt", "ArrowDown"], label: "The mission below" },
  create: { keys: ["c"], label: "New mission" },
  settings: { keys: ["mod", ","], label: "Settings" },
  help: { keys: ["?"], label: "Every key" },
  close: { keys: ["Escape"], label: "Close what is on top" },
} as const;

export type KeyName = keyof typeof keymap;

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
    return {
      /** The names in the table's order. */
      names: Object.keys(keymap).filter((name): name is KeyName => name in keymap),
      caps: (name: KeyName): string[] => keymap[name].keys.map((one) => caps.get(one) ?? one.toUpperCase()),
      is: (event: KeyboardEvent, name: KeyName): boolean => {
        const parts: readonly string[] = keymap[name].keys;
        const key = parts.at(-1) ?? "";
        return (
          (event.metaKey || event.ctrlKey) === parts.includes("mod") &&
          event.altKey === parts.includes("alt") &&
          event.key.toLowerCase() === key.toLowerCase()
        );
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
  const legs = useData(panel);
  const sheet = useData(keySheet);
  const fold = useRun(setMenu);
  const brief = useRun(setBrief);
  const show = useRun(setPanel);
  const help = useRun(setKeySheet);

  const at = pages.findIndex((one) => one.project === here.project && one.slug === here.slug);
  const [above, below] = at < 0 ? [] : [pages[at - 1], pages[at + 1]];
  const actions: Partial<Record<KeyName, () => void>> = {
    menu: () => {
      const list = document.querySelector("[aria-label='Missions menu']");
      const folded = !list || getComputedStyle(list).display === "none";
      fold.run({ input: folded ? "open" : "shut" });

      if (!list) void navigate({ to: "/" });
    },
    brief: () => {
      // stacked (narrow), the brief lies under the chat: its bar button shows it; wide, it folds to the right
      const stacked = document.querySelector<HTMLElement>("[aria-label='The brief']");
      if (stacked?.checkVisibility()) return stacked.click();
      brief.run({ input: !open });
    },
    legs: () => show.run({ input: !legs }),
    previous: () => above && void navigate({ to: "/m/$project/$slug", params: above }),
    next: () => below && void navigate({ to: "/m/$project/$slug", params: below }),
    create: () => document.querySelector<HTMLElement>("button[aria-label='New mission']")?.click(),
    settings: () => void navigate({ to: "/settings" }),
    help: () => help.run({ input: true }),
  };
  return (
    <>
      <span
        hidden
        ref={() => {
          const onKey = (event: KeyboardEvent) => {
            const typing =
              event.target instanceof Element &&
              event.target.closest("input, textarea, select, [contenteditable='true']");
            const name = typing ? undefined : all.names.find((one) => actions[one] && all.is(event, one));
            if (!name) return;

            event.preventDefault();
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

/** The desktop's frame: the keys, and one tooltip group (half a second before the first, then at once, as Base UI's). */
export function Desk({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider delay={500}>
      <Keys />
      {children}
    </TooltipProvider>
  );
}
