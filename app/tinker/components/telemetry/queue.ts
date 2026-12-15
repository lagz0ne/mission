import { resource } from "@tinkered/core";

import { abortReasons } from "~/components/errors";

import { consoleOutput } from "./console";
import { delivery } from "./delivery";
import { exportHealth } from "./health";
import type { Telemetry } from "./records";
import { pageHide, telemetrySide } from "./settings";

/**
 * Retains failed records within count and byte bounds; this resource owns every promise.
 * A tab batches as OpenTelemetry's BatchSpanProcessor does: a full batch (64 records, the route's
 * cap, or its bytes) goes at once, the rest waits for a 5 s window, and the page going hidden
 * sends all of it. So a busy tab sends a request per full batch, not one per second and a tail.
 * At most two requests are in flight: 2 x 32 KB fits the browser's 64 KB keepalive quota.
 */
export const queue = resource({
  label: "telemetry.queue",
  target: "scope",
  depends: {
    side: telemetrySide,
    health: exportHealth.controller,
    delivery,
    console: consoleOutput,
    hide: pageHide,
  },
  factory: ({ side, health, delivery, console, hide }, ctx) => {
    const encoder = new TextEncoder();
    let records: Telemetry.Record[] = [];
    const browser = side === "browser";
    const batchLimit = browser ? 32_000 : 48_000;
    /** Reserve the JSON envelope and one comma per browser record. */
    const recordLimit = browser ? batchLimit - 24 : batchLimit;
    const frameBytes = browser ? 23 : 0;
    const commaBytes = browser ? 1 : 0;
    const scratch = new Uint8Array(recordLimit + 4);
    /** OpenTelemetry's `scheduledDelayMillis` is 5 s; the server sides keep their 1 s. */
    const every = browser ? 5000 : 1000;
    /** A full batch: a tab sends full batches only, a server side all it holds. */
    const early = browser ? "full" : "all";
    /** The records of the requests in flight, their bytes, and the hides' sends. */
    const sending = new Set<Telemetry.Record>();
    let sendingBytes = 0;
    let requests = 0;
    const hides = new Set<Promise<void>>();

    const stdout = browser ? null : console;
    let consoleLines: string[] = [];
    let consoleBytes = 0;
    let queueBytes = 0;
    let dropped = 0;

    let timer: Promise<void> | undefined;
    let pending: Promise<void> | undefined;
    const stopTimer = new AbortController();
    const stopRequests = new AbortController();
    let state: "open" | "closing" | "closed" = "open";
    let publishing = true;
    /** A status write waits for the end of the task that queued it. */
    let statusDue = false;
    let failed = false;

    const owned = {
      ingest(batch: Telemetry.Batch) {
        for (let index = 0; index < batch.traces.length; index++) {
          const { side, ...value } = batch.traces[index]!;
          owned.add("trace", side, value);
        }
        for (let index = 0; index < batch.logs.length; index++) {
          const value = batch.logs[index]!;
          owned.add("log", value.side, value);
        }
        if (batch.traces.length + batch.logs.length) owned.publishQueued();
      },
      add(
        kind: Telemetry.Record["kind"],
        side: Telemetry.Side,
        value: Telemetry.SpanBody | Telemetry.Log,
      ) {
        if (state === "closed" || records.length >= 512) {
          dropped++;
          return;
        }

        const json = JSON.stringify(value);
        const { read, written } = encoder.encodeInto(json, scratch);
        const bytes = written + (kind === "trace" ? side.length + 10 : 0);
        const record = { kind, side, json, bytes };

        if (read < json.length || bytes > recordLimit || queueBytes + bytes > 1_048_576) {
          dropped++;
        } else {
          records.push(record);
          queueBytes += bytes;
        }

        return record;
      },
      writeConsole(encoded: Telemetry.Record | undefined, value: Telemetry.Log) {
        if (state === "closed" || consoleLines.length >= 512 || consoleBytes >= 48_000) {
          dropped++;
          return;
        }
        if (!encoded) {
          const json = JSON.stringify(value);
          const size = encoder.encodeInto(json, scratch);
          if (size.read < json.length) {
            dropped++;
            return;
          }
          encoded = { kind: "log", side: value.side, json, bytes: size.written };
        }
        owned.retainConsole(encoded);
      },
      retainConsole(record: Telemetry.Record) {
        if (record.bytes + 1 > 48_000 - consoleBytes) {
          dropped++;
          return;
        }
        consoleLines.push(record.json);
        consoleBytes += record.bytes + 1;
      },
      flushConsole() {
        if (!stdout || stdout.writableNeedDrain || !consoleLines.length) return;
        stdout.write(`${consoleLines.join("\n")}\n`);
        consoleLines = [];
        consoleBytes = 0;
      },
      /**
       * A span can end inside a resource read (a keyed build is a span), and a write there raises
       * `WriteInRead`; so the status goes after it, one write for all records queued till then.
       */
      publishQueued() {
        if (publishing && !statusDue) {
          statusDue = true;
          queueMicrotask(() => {
            // best-effort, as the export call itself: a refused write (a hook, a sealed owner) is not a crash
            try {
              owned.publishStatus();
            } catch {
              statusDue = false;
            }
          });
        }
        if (state === "open" && owned.full()) pending ??= owned.flush(early);
      },
      publishStatus() {
        statusDue = false;
        if (publishing) {
          const previous = health.get();
          health.set(
            previous.kind === "failed"
              ? { ...previous, pending: records.length, dropped }
              : {
                  kind: pending || requests > 0 ? "sending" : "queued",
                  pending: records.length,
                  dropped,
                },
          );
        }
      },
      /** A full batch waits that no request holds. */
      full() {
        return records.length - sending.size >= 64 || queueBytes - sendingBytes >= batchLimit;
      },
      /** Whether a send loop goes on after a batch: `full` while a full batch waits, `all` while any record does. */
      more(mode: "full" | "all") {
        if (records.length === sending.size || failed || requests >= 2) return false;
        return mode === "all" || owned.full();
      },
      start(flush: () => Promise<void>) {
        if (browser) hide(() => owned.hidden(), stopTimer.signal);
        if (side !== "ssr") {
          timer = Promise.resolve().then(async () => {
            while (!stopTimer.signal.aborted) {
              try {
                await ctx.clock.sleep(every, stopTimer.signal);
              } catch (error) {
                if (!stopTimer.signal.aborted) throw error;
                return;
              }
              if (!stopTimer.signal.aborted) await flush();
            }
          });
        }
      },
      /** The page went hidden: its sends are kept, so close waits for them. */
      hidden() {
        const send = owned.flushAll().catch(() => {
          failed = true;
        });
        hides.add(send);
        void send.finally(() => hides.delete(send));
      },
      /**
       * Starts up to two batches with no wait between them, as on an unload no answer comes; while
       * the page lives, the rest follows once they are answered.
       */
      async flushAll(): Promise<void> {
        owned.flushConsole();
        const started: Promise<void>[] = [];
        while (requests < 2 && !stopRequests.signal.aborted) {
          const batch = owned.takeBatch();
          if (!batch.length) break;

          started.push(owned.sendBatch(batch));
        }
        if (!started.length) return;

        await Promise.all(started);
        if (!failed) await owned.flushAll();
      },
      /** Up to 64 records that no request holds, within the batch's bytes. */
      takeBatch() {
        let bytes = frameBytes;
        const retained: typeof records = [];
        for (const record of records) {
          if (retained.length === 64) break;
          if (sending.has(record)) continue;

          const size = record.bytes + commaBytes;
          if (bytes + size > batchLimit) continue;

          bytes += size;
          retained.push(record);
        }
        return retained;
      },
      /** The window's flush and an early one: the mode is this call's, so no other call can change it. */
      flush(mode: "full" | "all" = "full"): Promise<void> {
        if (!records.length && !pending) {
          owned.flushConsole();
          return Promise.resolve();
        }
        return (pending ??= Promise.resolve().then(async () => {
          try {
            do {
              owned.flushConsole();
              const batch = owned.takeBatch();
              if (!batch.length || requests >= 2 || stopRequests.signal.aborted) return;
              await owned.sendBatch(batch);
            } while (owned.more(mode));
          } finally {
            pending = undefined;
          }
        }));
      },
      /** Marks a batch in flight before any await, so a second send takes other records. */
      hold(batch: Telemetry.Record[], held: boolean) {
        requests += held ? 1 : -1;
        for (const record of batch) {
          if (held) sending.add(record);
          else sending.delete(record);
          sendingBytes += held ? record.bytes : -record.bytes;
        }
      },
      async sendBatch(retained: Telemetry.Record[]) {
        owned.hold(retained, true);
        try {
          await owned.deliver(retained);
        } finally {
          owned.hold(retained, false);
        }
      },
      async deliver(retained: Telemetry.Record[]) {
        if (publishing) health.set({ kind: "sending", pending: records.length, dropped: dropped });

        const request = new AbortController();
        const deadline = new AbortController();
        const alarm = Promise.resolve().then(async () => {
          try {
            await ctx.clock.sleep(750, deadline.signal);
            request.abort(abortReasons.timeout);
          } catch (error) {
            if (!deadline.signal.aborted) throw error;
          }
        });

        let result: Telemetry.Delivery;
        try {
          result = await delivery.send(
            retained,
            AbortSignal.any([request.signal, stopRequests.signal]),
          );
        } finally {
          deadline.abort(abortReasons.done);
          await alarm;
        }

        const accepted = new Set(
          retained.filter((record) => (record.kind === "trace" ? result.traces : result.logs)),
        );
        records = records.filter((record) => !accepted.has(record));
        for (const record of accepted) queueBytes -= record.bytes;

        failed = !result.traces || !result.logs;
        if (publishing) {
          health.set(
            !failed
              ? {
                  kind: records.length ? "queued" : "idle",
                  pending: records.length,
                  dropped: dropped,
                }
              : {
                  kind: "failed",
                  failure: "Telemetry storage did not accept the batch",
                  pending: records.length,
                  dropped: dropped,
                },
          );
        }
      },
      /** The extension can write final data; a forced defer runs after its data owner is sealed. */
      async close(publishFinal: boolean) {
        if (state !== "open") return;

        state = "closing";
        publishing = false;
        stopTimer.abort(abortReasons.closed);

        const deadline = new AbortController();
        const alarm = Promise.resolve().then(async () => {
          try {
            await ctx.clock.sleep(1500, deadline.signal);
            stopRequests.abort(abortReasons.timeout);
          } catch (error) {
            if (!deadline.signal.aborted) throw error;
          }
        });

        try {
          await timer;
          await Promise.all(hides);
          if (pending) await pending;
          while (records.length && !stopRequests.signal.aborted) {
            await owned.flush();
            if (failed) break;
          }
        } finally {
          state = "closed";
          stopRequests.abort(abortReasons.closed);
          deadline.abort(abortReasons.done);
          await alarm;

          owned.flushConsole();
          dropped += records.length + consoleLines.length;
          consoleLines = [];
          consoleBytes = 0;
          records = [];
          queueBytes = 0;

          if (publishFinal) {
            health.set(
              failed
                ? {
                    kind: "failed",
                    failure: "Telemetry storage did not accept the batch",
                    pending: 0,
                    dropped,
                  }
                : { kind: "idle", pending: 0, dropped },
            );
          }
        }
      },
    };

    ctx.defer(() => owned.close(!ctx.signal.aborted));
    return owned;
  },
});
