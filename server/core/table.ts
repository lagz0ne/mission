// The tables the paseo CLI prints for send, archive and schedule pause. The bash CLI passes them on, so the core prints the same.
export interface Col { header: string; field: string; width?: number }
export const SEND: Col[] = [{ header: "AGENT ID", field: "agentId", width: 12 }, { header: "STATUS", field: "status", width: 12 }, { header: "MESSAGE", field: "message", width: 40 }];
export const ARCHIVE: Col[] = [{ header: "AGENT ID", field: "agentId" }, { header: "STATUS", field: "status" }, { header: "ARCHIVED AT", field: "archivedAt" }];
export const WS_ARCHIVE: Col[] = [{ header: "WORKSPACE ID", field: "workspaceId", width: 20 }, { header: "STATUS", field: "status", width: 10 }, { header: "ARCHIVED AT", field: "archivedAt", width: 26 }];
export const SCHEDULE: Col[] = [{ header: "ID", field: "id", width: 10 }, { header: "NAME", field: "name", width: 20 }, { header: "CADENCE", field: "cadence", width: 20 },
  { header: "TARGET", field: "target", width: 20 }, { header: "STATUS", field: "status", width: 12 }, { header: "NEXT RUN", field: "nextRunAt", width: 24 }];

/** A head line and one row: each cell as wide as its head, its value or its least width; two spaces between. */
export function table(cols: readonly Col[], row: object): string {
  const cells = cols.map((c) => String((row as Record<string, unknown>)[c.field] ?? ""));
  const w = cols.map((c, i) => Math.max(c.header.length, cells[i].length, c.width ?? 0));
  return cols.map((c, i) => c.header.padEnd(w[i])).join("  ") + "\n" + cells.map((x, i) => x.padEnd(w[i])).join("  ");
}
