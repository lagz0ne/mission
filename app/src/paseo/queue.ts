import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { QueueRow } from "./contract";

type Queue = { rows: QueueRow[]; loading: boolean; failed: boolean; updated: string };

export const queue = data<Queue>({
  label: "queue.list",
  initial: { rows: [], loading: false, failed: false, updated: "" },
});

export type Editor = { id: string; version: string; action: "note" | "unblock" };

export const queueEdit = data<{
  editor?: Editor;
  busy?: boolean;
  error?: string;
  message?: string;
}>({
  label: "queue.edit",
  initial: {},
});

// In this tab only. A new version requires review but keeps the note for the next Add note.
export const queueNotes = resource({
  label: "queue.notes",
  factory: () => {
    const drafts = new Map<string, string>();
    return {
      drafts,
      finish: (editor: Editor | undefined, result: string) => {
        if (editor?.action === "note" && (result === "cancel" || result === "saved")) {
          drafts.delete(editor.id);
        }
      },
    };
  },
});

export const editQueue = operation({
  label: "queue.choose",
  depends: { edit: queueEdit.controller, notes: queueNotes },
  run: ({ edit, notes }, { input }: { input: Editor | null }) => {
    const { editor, busy } = edit.get();
    if (busy) return;

    if (!input) notes.finish(editor, "cancel");
    edit.set({ editor: input ?? undefined });
  },
});

/** A tab opening Queue while the first read is underway joins that read. */
const queueReader = resource({
  label: "queue.reader",
  depends: { read: bridge.api["queue.read"] },
  factory: ({ read }, { clock }) => {
    const order = (items: QueueRow[]) =>
      [...items].sort(
        (a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at),
      );
    const request = async (preview: boolean) => {
      const answer = await read.run({ input: { preview } }).catch(() => null);
      if (!answer || answer.kind === "failed") return null;

      // The Hub takes open requests by priority, oldest first at the same priority.
      const rows = order(answer.rows);
      const cached = answer.kind === "cached";
      const at = cached ? answer.updated : clock.currentTimeMillis();
      return { cached, rows, updated: new Date(at).toISOString() };
    };

    const recent = (updated: string) => {
      const age = clock.currentTimeMillis() - Date.parse(updated);
      return age >= 0 && age < 15_000;
    };

    let first: ReturnType<typeof request> | undefined;
    return {
      order,
      skip: (last: Queue, busy: boolean | undefined, automatic?: boolean) =>
        last.loading || busy || (automatic && !last.failed && recent(last.updated)),
      recheck: (answer: Awaited<ReturnType<typeof request>>, automatic?: boolean) =>
        answer?.cached && !(automatic && recent(answer.updated)),
      open: (hasSnapshot: boolean) => {
        if (hasSnapshot) return request(false);
        first ??= request(true).finally(() => {
          first = undefined;
        });
        return first;
      },
      fresh: () => request(false),
    };
  },
});

/** One speculative read after the tab opens. Never replace a foreground refresh. */
export const warmQueue = operation({
  label: "queue.warm",
  depends: { reader: queueReader, list: queue.controller },
  run: async ({ reader, list }) => {
    const before = list.get();
    if (before.loading || before.updated) return;

    const answer = await reader.open(false);
    if (answer && list.get() === before) {
      list.set({ ...before, rows: answer.rows, updated: answer.updated });
    }
  },
});

/** A live delivery and an explicit refresh must apply the same editor and ordering rules. */
const acceptQueue = resource({
  label: "queue.accept",
  depends: { list: queue.controller, edit: queueEdit.controller },
  factory:
    ({ list, edit }) =>
    (rows: QueueRow[], updated: string) => {
      const { editor, busy } = edit.get();
      if (busy) return;
      if (editor && !rows.some((row) => row.id === editor.id && row.version === editor.version)) {
        edit.set({ error: "This request changed. Review it again before sending." });
      }
      list.set({ rows, updated, loading: false, failed: false });
    },
});

export const refreshQueue = operation({
  label: "queue.refresh",
  input: z.object({ automatic: z.optional(z.boolean()) }),
  depends: {
    reader: queueReader,
    list: queue.controller,
    edit: queueEdit.controller,
    accept: acceptQueue,
  },
  run: async ({ reader, list, edit, accept }, { input }) => {
    const last = list.get();
    if (reader.skip(last, edit.get().busy, input.automatic)) return;

    list.set({ ...last, loading: true });
    let waiting = list.get();
    let answer = await reader.open(Boolean(last.updated));
    if (waiting !== list.get()) return;
    if (answer && reader.recheck(answer, input.automatic)) {
      list.set({ rows: answer.rows, updated: answer.updated, loading: true, failed: false });
      waiting = list.get();
      answer = await reader.fresh();
      if (waiting !== list.get()) return;
    }

    if (!answer) {
      list.set({ ...list.get(), loading: false, failed: true });
      return;
    }

    accept(answer.rows, answer.updated);
  },
});

export const submitQueue = operation({
  label: "queue.submit",
  input: z.object({ note: z.string() }),
  depends: {
    write: bridge.api["queue.action"],
    notes: queueNotes,
    edit: queueEdit.controller,
    list: queue.controller,
    refreshQueue,
  },
  run: async ({ write, notes, edit, list, refreshQueue }, { input }) => {
    const { editor, busy } = edit.get();
    const { loading, failed } = list.get();
    if (!editor || busy || loading || failed) return;

    const note = input.note.trim();
    if (editor.action === "note" && !note) {
      edit.set({ editor, error: "Enter a note." });
      return;
    }

    edit.set({ editor, busy: true });
    const answer = await write
      .run({ input: { ...editor, note } })
      .catch(() => ({ kind: "failed" }) as const);
    const messages = {
      saved: {
        message: (editor.action === "note" ? "Note added to " : "Unblocked ") + editor.id + ".",
      },
      invalid: { editor, error: "Check the note and try again." },
      changed: { error: "This request changed. Review it again before sending." },
      failed: {
        editor,
        error: "The Hub did not confirm this change. Check the request before retrying.",
      },
    };

    notes.finish(editor, answer.kind);
    edit.set(messages[answer.kind]);
    await refreshQueue.run({ input: {} });
  },
});

export const queueLive = data({ label: "queue.live", initial: false });

/** One trailing read for a burst, even if an earlier read or a write is still pending. */
const changes = resource({
  label: "queue.changes",
  depends: { refreshQueue, list: queue.controller, edit: queueEdit.controller },
  factory:
    ({ refreshQueue, list, edit }) =>
    (signal: AbortSignal) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = () => {
        if (!timer && !signal.aborted) timer = setTimeout(flush, 150);
      };
      const flush = () => {
        timer = undefined;
        if (list.get().loading || edit.get().busy) return schedule();
        void refreshQueue.run({ input: {} });
      };
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      return schedule;
    },
});

const queueWatch = resource({
  label: "queue.watch",
  depends: {
    follow: bridge.api["queue.follow"],
    live: queueLive.controller,
    changes,
    reader: queueReader,
    accept: acceptQueue,
  },
  factory:
    ({ follow, live, changes, reader, accept }) =>
    (signal: AbortSignal) => {
      const schedule = changes(signal);
      let delay = 1000;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let stable: ReturnType<typeof setTimeout> | undefined;

      const listen = async () => {
        const stream = await follow.run({ input: { snapshots: true }, signal });
        for await (const event of stream) {
          if (signal.aborted) return;
          if (event !== "changed" && !live.get()) {
            live.set(true);
            stable = setTimeout(() => {
              delay = 1000;
            }, 30000);
          }
          if (typeof event === "string") schedule();
          else accept(reader.order(event.rows), new Date(event.updated).toISOString());
        }
      };

      const reconnect = () => {
        if (signal.aborted) return;
        clearTimeout(stable);
        if (live.get()) schedule();
        live.set(false);

        retry = setTimeout(connect, delay);
        delay = Math.min(30000, delay * 2);
      };

      const connect = () => void listen().then(reconnect, reconnect);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(stable);
          clearTimeout(retry);
          live.set(false);
        },
        { once: true },
      );
      connect();
    },
});

/** Only a visible Queue follows the Hub. Keep a slow repair read for deletes and missed events. */
export const queueKit = resource({
  label: "queue.kit",
  depends: { refreshQueue, queueWatch },
  factory: ({ refreshQueue, queueWatch }) => ({
    watch: (node: HTMLElement | null) => {
      if (!node) return;

      let active: AbortController | undefined;
      const read = () => {
        if (!document.hidden) void refreshQueue.run({ input: { automatic: true } });
      };
      const visible = () => {
        if (document.hidden) {
          active?.abort();
          active = undefined;
        } else if (!active) {
          active = new AbortController();
          queueWatch(active.signal);
          read();
        }
      };
      visible();
      const timer = setInterval(read, 60_000);
      document.addEventListener("visibilitychange", visible);
      return () => {
        active?.abort();
        clearInterval(timer);
        document.removeEventListener("visibilitychange", visible);
      };
    },
  }),
});
