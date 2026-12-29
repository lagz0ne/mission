import { ContextMenu } from "@base-ui/react/context-menu";
import { data, operation, resource, tag } from "@tinkered/core";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronDown, ChevronRight, Pin, PinOff } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { z } from "zod/mini";

import { Age } from "@/board/mission-row";
import { pinsShown, type PinShown, undoUnpin, unpin } from "@/board/pins";
import { chatCard, chatChip } from "@/components/chat-chip";
import { Button } from "@/components/ui/button";
import { sheetSurface } from "@/components/ui/sheet";
import { openPanel } from "@/paseo/card-sends";
import { agents } from "@/paseo/chat";
import { CardText } from "@/paseo/chat-screen";

import { PinAnswer } from "./pin-answer";
import { swipe } from "./swipe";

// The pins of a chat (the human, 12-25), over its message box: one chip in the strip where the asks are, with the newest
// pin's line; it opens in place, as an ask does, to the card, drawn as the chat draws a message. An agent pins what the
// human must not lose; it stays until someone takes it off.

type Key = { project: string; slug: string };

const panelLead = tag<string>({ label: "chat.panelLead" });

/** Which panel is open in the chat of `lead`, "" for none. A card that sent something to it shut its panel. */
export const panelShown = resource({
  label: "chat.panelShown",
  config: { lead: panelLead.required },
  depends: { openPanel },
  factory: ({ openPanel }, { config }) => (openPanel.lead === config.lead ? openPanel.id : ""),
});

/** Opens a panel in the chat of `lead`, in place of the one open; "": shuts it. */
export const showPanel = operation({
  label: "chat.showPanel",
  input: z.object({ id: z.string(), lead: z.string(), ask: z.optional(z.string()) }),
  depends: { openPanel: openPanel.controller },
  run: ({ openPanel }, { input }) => openPanel.set(input),
});

/** Who wrote a pin, as its ledger line says it: a name of its agent ("paseo-" and the start of its id), or the human. */
function By({ by, lead }: { by: string; lead: string }) {
  const id = /^paseo-([^@]+)/.exec(by)?.[1] ?? "";
  const title = useData(
    agents,
    (all) => (id && all.find((one) => one.id.startsWith(id))?.title) || by,
  );
  if (by === "human") return <>you</>;
  return <>{id !== "" && lead.startsWith(id) ? "the lead" : title}</>;
}

/** What is under a pin: who wrote it and when, why it did not go, and the button that takes it off. */
function PinFoot({ project, slug, pin, lead }: Key & { pin: PinShown; lead: string }) {
  const off = useRun(unpin);
  return (
    <div data-pin-foot className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">
        Pinned by <By by={pin.by} lead={lead} /> · <Age at={pin.at} />
      </span>
      {pin.kept ? (
        <span role="alert" className="min-w-0 text-destructive">
          Not unpinned: {pin.kept}
        </span>
      ) : null}
      <Button
        type="button"
        variant="plain"
        size="sm"
        className="ml-auto max-sm:h-9"
        onClick={() => off.run({ input: { project, slug, pin: pin.pin, at: pin.at } })}
      >
        <PinOff />
        Unpin
      </Button>
    </div>
  );
}

/** A pin's card, as the chat draws a message; one whose file is gone says so. A changed pin is a new card. */
function PinCard({ project, slug, pin, lead }: Key & { pin: PinShown; lead: string }) {
  if (pin.gone) return <p className="text-sm text-muted-foreground">Its card is gone.</p>;
  if (pin.card === "") return null;
  return (
    <div data-pin-card className="flex flex-col gap-2 text-sm">
      <CardText
        agent={lead}
        id={`pin:${project}/${slug}/${pin.pin}@${pin.at}`}
        time={pin.at}
        text={pin.card}
      />
    </div>
  );
}

/** The chip of the pins in the strip: the newest one's line, and how many when more; held, Unpin. */
export function PinChip(props: Key & { pins: readonly PinShown[]; panel: string; lead: string }) {
  const { project, slug, pins, panel, lead } = props;
  const open = useData(panelShown({ lead }));
  const show = useRun(showPanel);
  const off = useRun(unpin);
  const [newest] = pins;
  if (!newest) return null;

  const many = pins.length > 1;
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger data-pin-chip className="flex min-w-0 shrink-0">
        <button
          type="button"
          id={panel + "-chip"}
          aria-expanded={open === panel}
          aria-controls={panel}
          aria-label={`Pinned: ${newest.text}${many ? `, ${pins.length} pins` : ""}`}
          onClick={() => show.run({ input: { id: open === panel ? "" : panel, lead } })}
          className={cn(chatChip, "max-w-64 min-w-0 aria-expanded:bg-muted max-sm:max-w-48")}
        >
          <Pin aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate text-foreground">{newest.text}</span>
          {many ? (
            <span data-pin-count className="shrink-0 tabular-nums">
              {pins.length}
            </span>
          ) : null}
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-none">
          <ContextMenu.Popup
            aria-label="Pin"
            className="min-w-48 origin-(--transform-origin) rounded-lg bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 duration-150 ease-out outline-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
          >
            <ContextMenu.Item
              className="flex h-10 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground"
              onClick={() => off.run({ input: { project, slug, pin: newest.pin, at: newest.at } })}
            >
              <PinOff />
              {many ? "Unpin the newest" : "Unpin"}
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** A pin the human took off, for the seconds Undo brings it back. */
export function PinUndo({ project, slug }: Key) {
  const { undo } = useData(pinsShown({ project, slug }));
  const back = useRun(undoUnpin);
  return (
    <>
      {undo.map(({ pin, at }) => (
        <div key={`${pin} ${at}`} data-pin-undo role="status" className={cn(chatCard, "gap-1.5")}>
          Unpinned
          <button
            type="button"
            className="cursor-pointer font-medium text-foreground underline underline-offset-2"
            onClick={() => back.run({ input: { project, slug, pin, at } })}
          >
            Undo
          </button>
        </div>
      ))}
    </>
  );
}

/** The pin open in the list of several, by its panel; none given: the newest, "": none. */
const openPin = data<Readonly<Record<string, string>>>({ label: "chat.openPin", initial: {} });

type PinsHere = Key & { pins: readonly PinShown[]; panel: string; lead: string };

/** A pin open: its line, its card, and what is under it. `line`: false where the line is over it already. */
export function PinOpen(props: Key & { pin: PinShown; lead: string; line?: boolean; askPanel?: string }) {
  const { line = true, askPanel, ...pin } = props;
  const panel = useController(openPanel);
  const key = JSON.stringify([pin.project, pin.slug, pin.lead, pin.pin.pin, pin.pin.at]);
  const mine = useCallback(() => {
    if (!askPanel || pin.pin.card === "") return;
    const now = panel.get();
    if (now.id === askPanel && now.pin !== key) panel.set({ ...now, pin: key });
  }, [panel, askPanel, key, pin.pin.card]);
  return (
    <div
      data-pin={pin.pin.pin}
      className="flex flex-col gap-2.5"
      onPointerDownCapture={mine}
      onKeyDownCapture={mine}
      onFocusCapture={mine}
      onClickCapture={mine}
    >
      {line ? <p className="text-sm font-medium break-words">{pin.pin.text}</p> : null}
      <PinCard {...pin} />
      <PinFoot {...pin} />
    </div>
  );
}

/** Several pins: a list, the newest first, one open at a time. */
function PinList({ project, slug, pins, panel, lead, at }: PinsHere & { at?: string }) {
  const choose = useController(openPin);
  return (
    <ol aria-label="Pins" className="divide-y">
      {pins.map((pin) => (
        <li key={pin.pin} data-pin-row={pin.pin}>
          <button
            type="button"
            aria-expanded={pin.pin === at}
            onClick={() =>
              choose.update((all) => ({ ...all, [panel]: pin.pin === at ? "" : pin.pin }))
            }
            className="group/pin flex min-h-9 w-full cursor-pointer items-center gap-2 text-left text-sm"
          >
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded/pin:rotate-90"
            />
            <span className="min-w-0 flex-1 truncate group-aria-expanded/pin:font-medium group-aria-expanded/pin:break-words group-aria-expanded/pin:whitespace-normal">
              {pin.text}
            </span>
            <Age at={pin.at} />
          </button>
          {pin.pin === at ? (
            <div className="pt-1 pb-3">
              <PinOpen project={project} slug={slug} pin={pin} lead={lead} line={false} />
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** The open pins under the strip: one, its line and its card; several, their list. */
export function PinPanel(props: PinsHere) {
  const { project, slug, pins, panel, lead } = props;
  const open = useData(panelShown({ lead }));
  const shown = open === panel && pins.length > 0;
  return (
    <div id={panel} data-pin-panel hidden={!shown} className="flex min-h-0 flex-col">
      {shown ? (
        <OpenPins project={project} slug={slug} pins={pins} panel={panel} lead={lead} />
      ) : null}
    </div>
  );
}

function OpenPins(props: PinsHere) {
  const { project, slug, pins, panel, lead } = props;
  const [only, ...more] = pins;
  const chosen = useData(openPin, (all) => all[panel]);
  const selected = () => {
    if (!more.length) return only;
    if (chosen === "") return undefined;
    return pins.find((one) => one.pin === chosen) ?? only;
  };

  const active = selected();
  const current = useController(openPanel);
  const key = active ? JSON.stringify([project, slug, lead, active.pin, active.at]) : "";
  // A card button and free text share the selected pin, including when the list changes while open.
  const select = useCallback(
    (node: HTMLDivElement | null) => {
      const now = current.get();
      if (node && now.id === panel && now.pin !== key) current.set({ ...now, pin: key });
    },
    [current, panel, key],
  );
  if (!only) return null;
  return (
    <>
      <div
        ref={select}
        data-question-scroll
        className="min-h-0 overflow-y-auto overscroll-contain px-6 py-3 max-sm:px-3"
      >
        {more.length > 0 ? (
          <PinList {...props} at={active?.pin} />
        ) : (
          <PinOpen project={project} slug={slug} pin={only} lead={lead} />
        )}
      </div>
      {active ? <PinAnswer id={key} panel={panel} lead={lead} pin={active} /> : null}
    </>
  );
}

/** A non-modal bottom sheet. Its height follows the chat inside the visual viewport, above the keyboard. */
export function QuestionSheet({
  active,
  lead,
  rail,
  children,
}: {
  active: string;
  lead: string;
  rail: ReactNode;
  children: ReactNode;
}) {
  /** The same strip stays mounted when it moves into the sheet, including the chip that gets focus back. */
  const enterSheet = useCallback((button: HTMLButtonElement | null) => {
    const sheet = button?.closest<HTMLElement>("[data-question-sheet]");
    if (!sheet) return;
    const chip = sheet.querySelector<HTMLElement>("button[aria-controls][aria-expanded=true]");
    sheet.focus({ preventScroll: true });
    return () => {
      if (sheet.contains(document.activeElement) || document.activeElement === document.body) {
        chip?.focus({ preventScroll: true });
      }
    };
  }, []);
  const show = useRun(showPanel);
  return (
    <div
      {...(active
        ? {
            "data-question-sheet": active,
            role: "region",
            "aria-labelledby": active + "-chip",
            tabIndex: -1,
          }
        : {})}
      className={
        active
          ? cn(
              sheetSurface,
              "absolute inset-x-0 bottom-0 z-10 mx-auto max-h-[calc(100%-0.5rem)] max-w-[30rem] overflow-hidden rounded-t-2xl border-t outline-none sm:border-x md:max-w-3xl motion-safe:animate-in motion-safe:slide-in-from-bottom-4 motion-safe:duration-150",
            )
          : "contents"
      }
    >
      <div
        className={
          active
            ? "flex shrink-0 items-center gap-1 border-b py-1 pr-2 [&_[data-chat-items]]:mt-0 [&_[data-chat-items]]:min-w-0 [&_[data-chat-items]]:flex-1 [&_[data-chat-items]]:bg-transparent"
            : "contents"
        }
      >
        {rail}
        {active ? (
          <Button
            key={active}
            ref={enterSheet}
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={() => show.run({ input: { id: "", lead } })}
          >
            <ChevronDown />
          </Button>
        ) : null}
      </div>
      {children}
      {active ? <ShutPanel lead={lead} /> : null}
    </div>
  );
}

/** What lies over the page: a press in it, or Esc while it shows, is its own. */
const over =
  "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [aria-modal=true], [data-find]";

/**
 * Escape, a tap on the chat behind the sheet or a swipe right closes it. The brief and menu stay free. What lies over the page (a card's dialog, a file it opened) comes first.
 */
function ShutPanel({ lead }: { lead: string }) {
  const swiper = useResource(swipe);
  const show = useRun(showPanel);
  return (
    <span
      hidden
      ref={(node) => {
        const strip = node?.closest("[data-over-box]");
        if (!node || !strip) return;

        const shut = () => show.run({ input: { id: "", lead } });
        const left = new AbortController();
        const how = { capture: true, signal: left.signal };
        const press = (event: MouseEvent) => {
          const target = event.target instanceof Element ? event.target : null;
          // a press on what went from the page meanwhile (a row that shut) says nothing
          if (!target?.isConnected || strip.contains(target) || target.closest(over)) return;

          if (!strip.closest("[data-chat-body]")?.contains(target)) return;
          // As before, a link beside an ordinary ask is still a link. Only an open pin takes the tap.
          shut();
          event.preventDefault();
          event.stopPropagation();
        };
        const key = (event: KeyboardEvent) => {
          if (event.key !== "Escape" || event.repeat || event.isComposing) return;
          const taken = [...document.querySelectorAll(over)].some((one) => one.checkVisibility());
          if (taken || event.defaultPrevented) return;

          event.preventDefault();
          event.stopPropagation();
          shut();
        };
        if (strip.querySelector("[data-pin], [data-question-open]")) {
          document.addEventListener("click", press, how);
        }
        window.addEventListener("keydown", key, how);
        const screen = node.closest<HTMLElement>("[data-swipe]");
        const still = screen ? swiper.away(screen, shut) : undefined;
        return () => {
          left.abort();
          still?.();
        };
      }}
    />
  );
}
