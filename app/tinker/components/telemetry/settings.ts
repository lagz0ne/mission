import { LEVELS, tag } from "@tinkered/core";
import type { Observe } from "@tinkered/core";
import { z } from "zod/mini";

export const telemetrySide = tag({
  label: "telemetry.side",
  parse: z.enum(["server", "browser", "ssr", "worker"]),
});

export const telemetryService = tag({
  label: "telemetry.service",
  parse: z.string().check(z.minLength(1)),
});

/**
 * Calls `listener` when the page goes hidden or hides, until `stop` aborts. The tab's queue then
 * sends what it holds, as OpenTelemetry's browser SDK flushes on `visibilitychange` hidden and
 * `pagehide`: the last moments a page is sure to run. Its default is the real page, an effect
 * default on the seam as `httpBackend` has (ADR 0113); with no document it never calls.
 */
export const pageHide = tag<(listener: () => void, stop: AbortSignal) => void>({
  label: "telemetry.pageHide",
  default: (listener, stop) => {
    if (typeof document === "undefined") return;

    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") listener();
      },
      { signal: stop },
    );
    globalThis.addEventListener("pagehide", () => listener(), { signal: stop });
  },
});

export const tracesUrl = tag({ label: "telemetry.tracesUrl", parse: z.instanceof(URL) });
export const logsUrl = tag({ label: "telemetry.logsUrl", parse: z.instanceof(URL) });

/** Info and 80 saved spans are safe without an app choice. */
export const logLevel = tag<Observe.Level>({
  label: "telemetry.logLevel",
  default: LEVELS.info,
  parse: z.union([z.literal(20), z.literal(30), z.literal(40), z.literal(50)]),
});

export const spanHistory = tag<number>({
  label: "telemetry.spanHistory",
  default: 80,
  parse: z.int().check(z.minimum(0)),
});

/**
 * Whether a side writes each span's `core.span` line (a tab: its console; a server: stdout and a log
 * record). Off by default, as OpenTelemetry's
 * `ConsoleSpanExporter` is opt-in: with DevTools open, one line per span cost easel 4.4 s on
 * one socket message (#66), and on the server it was a journal line per span. Spans still go to the collector.
 */
export const logSpans = tag<boolean>({ label: "telemetry.logSpans", default: false });
