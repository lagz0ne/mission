// An isolated materialized view. Record bodies stay intact, including fields the
// six-column queue does not know about. No writes back to the source.
export type Attachment = { name: string; size: number; digest: string; expired_at?: string };
export type Entry = {
  hub: string;
  revision: number;
  request: {
    id: string;
    title: string;
    status: "open" | "blocked" | "in_progress" | "closed";
    priority: number;
    created_at: string;
    created_by?: string;
    labels?: string[];
    attachments?: Attachment[];
    [field: string]: unknown;
  };
  objects: Map<string, Uint8Array>;
};

export const key = (entry: Entry) => JSON.stringify([entry.hub, entry.request.id]);

export function projection() {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let connected = true;
  function notify() {
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    connection(up: boolean) {
      connected = up;
      notify();
    },
    apply(batch: Entry[]) {
      let changed = false;
      for (const entry of batch) {
        const id = key(entry);
        const old = entries.get(id);
        if (old && old.revision >= entry.revision) continue;
        entries.set(id, structuredClone(entry));
        changed = true;
      }
      if (changed) notify();
    },
    snapshot: () => structuredClone([...entries.values()]),
    read(hub: string) {
      if (!connected) throw new Error("Hub unavailable");
      return [...entries.values()].filter(e => e.hub === hub && e.request.status !== "closed")
        .map(({ request: r }) => ({
          id: r.id, status: r.status, title: r.title, priority: r.priority, created_at: r.created_at,
          from: r.labels?.find(label => label.startsWith("from:"))?.slice(5) ?? r.created_by ?? "Unknown",
        }));
    },
  };
}
