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

/** The Hub takes open requests by priority, oldest first at the same priority. */
export const refreshQueue = operation({
  label: "queue.refresh",
  input: z.object({}),
  depends: { read: bridge.api["queue.read"], list: queue.controller, edit: queueEdit.controller },
  run: async ({ read, list, edit }, { clock }) => {
    const last = list.get();
    if (last.loading || edit.get().busy) return;

    list.set({ ...last, loading: true });
    const answer = await read.run({ input: {} }).catch(() => null);
    if (answer?.kind !== "read") {
      list.set({ ...last, failed: true });
      return;
    }

    const rows = [...answer.rows].sort(
      (a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at),
    );

    const editor = edit.get().editor;
    if (editor && !rows.some((row) => row.id === editor.id && row.version === editor.version)) {
      edit.set({ error: "This request changed. Review it again before sending." });
    }

    list.set({
      rows,
      loading: false,
      failed: false,
      updated: new Date(clock.currentTimeMillis()).toISOString(),
    });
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
        if (!document.hidden) void refreshQueue.run({ input: {} });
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
