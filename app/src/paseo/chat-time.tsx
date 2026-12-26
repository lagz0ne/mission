import { data, resource, tag } from "@tinkered/core";
import { useData } from "@tinkered/react";
import { memo } from "react";
import { z } from "zod/mini";

import { marksOf } from "./feed";
import { screen } from "./screen";

const instant = z.iso.datetime({ offset: true });

const calendar = data<Date | null>({ label: "paseo.chat.calendar", initial: null });

// One timer for the tab. Local midnight can be 23 or 25 hours from the last one.
const watchClock = resource({
  label: "paseo.chat.watchClock",
  depends: { screen, change: calendar.controller },
  factory: ({ screen, change }, { defer }) => {
    const initial = new Date();
    let stamp = "";
    let timer: ReturnType<typeof setTimeout>;

    const check = (now = new Date()) => {
      const next = now.toDateString() + "/" + Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (stamp && next !== stamp) change.set(now);
      stamp = next;

      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      clearTimeout(timer);
      timer = setTimeout(check, midnight.getTime() - now.getTime());
    };

    check(initial);
    defer(
      screen.watch(() => {
        if (screen.visible()) check();
      }),
    );
    defer(() => clearTimeout(timer));
    return initial;
  },
});

// One set of formatters per tab. Only the device knows its calendar, time zone and clock.
export const clock = resource({
  label: "paseo.chat.clock",
  config: {},
  depends: { calendar, watchClock },
  factory: ({ calendar, watchClock }) => ({
    today: calendar ?? watchClock,
    short: new Intl.DateTimeFormat([], { timeStyle: "short" }),
    day: new Intl.DateTimeFormat([], { month: "short", day: "numeric" }),
    full: new Intl.DateTimeFormat([], { dateStyle: "full", timeStyle: "long" }),
    date: new Intl.DateTimeFormat([], { dateStyle: "medium" }),
    instant: (time: string) => {
      // Date.parse accepts stray numbers as dates and guesses a zone for bare times.
      if (!instant.safeParse(time).success) return null;

      const date = new Date(time);
      return Number.isFinite(date.getTime()) ? date : null;
    },
  }),
});

// Compare neighbouring messages in timeline order, even across folded steps or a page boundary.
// A streamed chunk leaves the outline alone. Only a change of day needs a label.
export const chatDays = resource({
  label: "paseo.chat.days",
  config: { agent: tag<string>({ label: "paseo.chat.days.agent" }).required },
  depends: (c) => ({ marks: marksOf({ agent: c.agent }), device: clock({}) }),
  factory: ({ marks, device }) => {
    const clock = device.get();
    const days = new Map<string, string>();
    const today = clock.today;
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);

    // Start on today so a history page from another day names it above its first message.
    let last = today.toDateString();
    for (const mark of marks.get()) {
      const date = mark.time && clock.instant(mark.time);
      if (!date) continue;
      const day = date.toDateString();
      if (last !== day) {
        days.set(
          mark.id,
          day === today.toDateString()
            ? "Today"
            : day === yesterday.toDateString()
              ? "Yesterday"
              : clock.date.format(date),
        );
      }
      last = day;
    }

    return days;
  },
});

/** A separate tap target in the existing action line. The whole chat shares one native popover. */
export const ChatTime = memo(function ChatTime({ time }: { time: string }) {
  const device = useData(clock({}));
  const date = device.instant(time);
  if (!date) return null;
  return (
    <button
      type="button"
      data-chat-time
      className="shrink-0 cursor-pointer rounded-sm px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring min-h-6 max-sm:min-h-9 pointer-coarse:min-h-9"
      onClick={(event) => {
        event.preventDefault();
        const popup = event.currentTarget
          .closest("[data-chat-scroll]")
          ?.querySelector<HTMLElement>("[data-full-time]");
        if (!popup) return;
        popup.textContent = device.full.format(date);
        popup.showPopover();
      }}
    >
      <time dateTime={time}>{device.short.format(date)}</time>
    </button>
  );
});
