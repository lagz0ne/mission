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

export const editQueue = operation({
  label: "queue.choose",
  depends: { edit: queueEdit.controller },
  run: ({ edit }, { input }: { input: Editor | null }) => {
    if (!edit.get().busy) edit.set({ editor: input ?? undefined });
  },
});

/** A tab opening Queue while the first read is underway joins that read. */
const queueReader = resource({
  label: "queue.reader",
  depends: { read: bridge.api["queue.read"] },
  factory: ({ read }, { clock }) => {
    const request = async (preview: boolean) => {
      const answer = await read.run({ input: { preview } }).catch(() => null);
      if (!answer || answer.kind === "failed") return null;

      // The Hub takes open requests by priority, oldest first at the same priority.
      const rows = [...answer.rows].sort(
        (a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at),
      );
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

export const refreshQueue = operation({
  label: "queue.refresh",
  input: z.object({ automatic: z.optional(z.boolean()) }),
  depends: { reader: queueReader, list: queue.controller, edit: queueEdit.controller },
  run: async ({ reader, list, edit }, { input }) => {
    const last = list.get();
    if (reader.skip(last, edit.get().busy, input.automatic)) return;

    list.set({ ...last, loading: true });
    let answer = await reader.open(Boolean(last.updated));
    if (answer && reader.recheck(answer, input.automatic)) {
      list.set({ rows: answer.rows, updated: answer.updated, loading: true, failed: false });
      answer = await reader.fresh();
    }

    if (!answer) {
      list.set({ ...list.get(), loading: false, failed: true });
      return;
    }

    const { rows, updated } = answer;
    const editor = edit.get().editor;
    if (editor && !rows.some((row) => row.id === editor.id && row.version === editor.version)) {
      edit.set({ error: "This request changed. Review it again before sending." });
    }

    list.set({ rows, updated, loading: false, failed: false });
  },
});

export const submitQueue = operation({
  label: "queue.submit",
  input: z.object({ note: z.string() }),
  depends: {
    write: bridge.api["queue.action"],
    edit: queueEdit.controller,
    list: queue.controller,
    refreshQueue,
  },
  run: async ({ write, edit, list, refreshQueue }, { input }) => {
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

    edit.set(messages[answer.kind]);
    await refreshQueue.run({ input: {} });
  },
});

/** Only a visible Queue page polls the Hub. */
export const queueKit = resource({
  label: "queue.kit",
  depends: { refreshQueue },
  factory: ({ refreshQueue }) => ({
    watch: (node: HTMLElement | null) => {
      if (!node) return;

      const read = () => {
        if (!document.hidden) void refreshQueue.run({ input: { automatic: true } });
      };
      read();
      const timer = setInterval(read, 60_000);
      document.addEventListener("visibilitychange", read);
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", read);
      };
    },
  }),
});
