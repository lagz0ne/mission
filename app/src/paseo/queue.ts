import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { QueueRow } from "./contract";

type Queue = { rows: QueueRow[]; loading: boolean; failed: boolean; updated: string };

export const queue = data<Queue>({
  label: "queue.list",
  initial: { rows: [], loading: false, failed: false, updated: "" },
});

/** The Hub takes open requests by priority, oldest first at the same priority. */
export const refreshQueue = operation({
  label: "queue.refresh",
  input: z.object({}),
  depends: { read: bridge.api["queue.read"], list: queue.controller },
  run: async ({ read, list }, { clock }) => {
    const last = list.get();
    if (last.loading) return;

    list.set({ ...last, loading: true });
    const answer = await read.run({ input: {} }).catch(() => null);
    if (answer?.kind !== "read") {
      list.set({ ...last, failed: true });
      return;
    }

    const rows = [...answer.rows].sort(
      (a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at),
    );
    list.set({
      rows,
      loading: false,
      failed: false,
      updated: new Date(clock.currentTimeMillis()).toISOString(),
    });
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
