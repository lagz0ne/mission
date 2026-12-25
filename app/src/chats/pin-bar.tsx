import { ContextMenu } from "@base-ui/react/context-menu";
import { data, operation, resource, tag } from "@tinkered/core";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight, Pin, PinOff } from "lucide-react";
import { useId } from "react";
import { z } from "zod/mini";

import { Age } from "@/board/mission-row";
import { pinsShown, type PinShown, undoUnpin, unpin } from "@/board/pins";
import { chatCard, chatChip } from "@/components/chat-chip";
import { Button } from "@/components/ui/button";
import { cardSends } from "@/paseo/card-sends";
import { agents } from "@/paseo/chat";
import { CardText } from "@/paseo/chat-screen";
import { Working, type Work } from "@/paseo/working";

import { swipe } from "./swipe";

// The pins of a chat (the human, 12-25), over its message box: one chip in the strip where the asks are, with the newest
// pin's line; it opens in place, as an ask does, to the card, drawn as the chat draws a message. An agent pins what the
// human must not lose; it stays until someone takes it off.

type Key = { project: string; slug: string };

/** The panel open over the box: one at a time, a pin's or an ask's. sent: what the cards had sent when it opened. */
const openPanel = data<{ id: string; sent: number }>({
  label: "chat.openPanel",
  initial: { id: "", sent: 0 },
});

const panelLead = tag<string>({ label: "chat.panelLead" });

/** Which panel is open in the chat of `lead`, "" for none. A card that sent something to it shut its panel. */
export const panelShown = resource({
  label: "chat.panelShown",
  config: { lead: panelLead.required },
  depends: { openPanel, cardSends },
  factory: ({ openPanel, cardSends }, { config }) =>
    openPanel.sent === (cardSends[config.lead] ?? 0) ? openPanel.id : "",
});

/** Opens a panel in the chat of `lead`, in place of the one open; "": shuts it. */
export const showPanel = operation({
  label: "chat.showPanel",
  input: z.object({ id: z.string(), lead: z.string() }),
  depends: { openPanel: openPanel.controller, cardSends: cardSends.controller },
  run: ({ openPanel, cardSends }, { input: { id, lead } }) =>
    openPanel.set({ id, sent: cardSends.get()[lead] ?? 0 }),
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
export function PinOpen(props: Key & { pin: PinShown; lead: string; line?: boolean }) {
  const { line = true, ...pin } = props;
  return (
    <div data-pin={pin.pin.pin} className="flex flex-col gap-2.5">
      {line ? <p className="text-sm font-medium break-words">{pin.pin.text}</p> : null}
      <PinCard {...pin} />
      <PinFoot {...pin} />
    </div>
  );
}

/** Several pins: a list, the newest first, one open at a time. */
function PinList({ project, slug, pins, panel, lead }: PinsHere) {
  const chosen = useData(openPin, (all) => all[panel]);
  const choose = useController(openPin);
  const known = chosen === "" || pins.some((one) => one.pin === chosen);
  const at = known ? chosen : pins[0]?.pin;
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
  const [only, ...more] = pins;
  const shown = open === panel && only !== undefined;
  return (
    <div
      id={panel}
      data-pin-panel
      hidden={!shown}
      className="flex max-h-[50dvh] flex-col gap-2.5 overflow-y-auto overscroll-contain px-6 pt-1 pb-3 max-sm:px-3"
    >
      {shown ? (
        <>
          <ShutPanel lead={lead} />
          {more.length > 0 ? (
            <PinList {...props} />
          ) : (
            <PinOpen project={project} slug={slug} pin={only} lead={lead} />
          )}
        </>
      ) : null}
    </div>
  );
}

/** What lies over the page: a press in it, or Esc while it shows, is its own. */
const over =
  "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [aria-modal=true], [data-find]";

/**
 * While a pin is open: Esc, a tap outside it, or a swipe right on the screen shuts it, and does nothing else. A tap in
 * the message box shuts it and still counts there. What lies over the page (a card's dialog, a file it opened) comes first.
 */
export function ShutPanel({ lead }: { lead: string }) {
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

          shut();
          if (target.closest("[data-composer]")) return;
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
        document.addEventListener("click", press, how);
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

/** The strip over the box of a chat with pins and no asks: a project's chat. */
export function PinDock({ project, slug, lead, work }: Key & { lead: string; work: Work }) {
  const { pins } = useData(pinsShown({ project, slug }));
  const panel = useId();
  return (
    <div data-over-box className="min-w-0 shrink-0">
      <Working {...work}>
        <PinChip project={project} slug={slug} pins={pins} panel={panel} lead={lead} />
        <PinUndo project={project} slug={slug} />
      </Working>
      <div className="mx-auto max-w-[30rem] md:max-w-3xl">
        <PinPanel project={project} slug={slug} pins={pins} panel={panel} lead={lead} />
      </div>
    </div>
  );
}
