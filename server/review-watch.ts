// Recovery for the mission lead, separate from Project chat. Keep the latest state of each leg only.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import type { Line, PortAgent } from "mission-core/types.ts";
import { dependencies, needsWatch } from "../shared/review.ts";
import type { MailPort } from "./mediator.ts";

export type WatchRow = { state: string; waits: string[]; worker: string; review: string; revision: number };
export type WatchRoad = Map<string, WatchRow>;
export function track(road: WatchRoad, line: Line) {
  if (line.kind !== "leg" || typeof line.leg !== "string" || typeof line.state !== "string") return;
  const old = road.get(line.leg);
  road.set(line.leg, { state: line.state, revision: (old?.revision ?? 0) + 1,
    waits: typeof line.waits === "string" ? dependencies(line.waits) : old?.state === "cut" ? [] : old?.waits ?? [],
    worker: typeof line.worker === "string" ? line.worker : "", review: typeof line.review === "string" ? line.review : "" });
}

function verified(rows: PortAgent[], key: string, role: string, worker: string) {
  const found = rows.filter(a => a.labels?.role === role && a.labels.project + "/" + a.labels.mission === key &&
    (!worker || a.id === worker) && a.status !== "archived");
  const a = found[0], tag = a?.metadata?.mission as Record<string, unknown> | undefined;
  if (!a || found.length !== 1 || tag?.key !== key || (tag.role ?? "lead") !== role ||
    (tag.workspace && tag.workspace !== a.workspaceId) || !["idle","running"].includes(a.status)) return;
  return a;
}

export function reviewWatch(now: () => number, say?: (s: string) => void) {
  const sent = new Map<string, string>(), due = new Map<string, number>();
  return async (key: string, file: string, offset: number, ino: number, road: WatchRoad, open: () => Promise<MailPort>) => {
    if (key.endsWith("/reporter") || !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key)) return 0;
    let count = 0;
    const groups = new Map<string, { slot: string; event: string; row: WatchRow }[]>();
    for (const [id, l] of road) {
      const cut = l.review === "cut" && l.state === "cut" && !!l.worker;
      const blocked = l.waits.some(w => !["done","cut"].includes(road.get(w)?.state ?? ""));
      if (!l.review || (!cut && !needsWatch(l.state, false, blocked))) continue;
      const slot = key + "/" + id, event = slot + "/" + l.revision;
      if (sent.get(slot) === event || (due.get(event) ?? 0) > now()) continue;
      const recipient = cut ? l.worker : "";
      const group = groups.get(recipient) ?? [];
      group.push({ slot, event, row: l });
      groups.set(recipient, group);
    }
    let roster: Promise<PortAgent[]> | undefined;
    for (const [worker, group] of groups) {
      for (const { event } of group) due.set(event, now() + 60000);
      try {
        const port = await open(), rows = await (roster ??= port.port.agents("all"));
        const cut = !!worker, role = cut ? "doer" : "lead";
        const target = verified(rows, key, role, worker);
        if (!target) continue;
        const host = port.owner(target.id), daemon = host && port.at(host);
        if (!daemon) continue;
        const same = verified(await daemon.agents("all"), key, role, worker);
        if (!same || same.id !== target.id) continue;
        const active = (a: PortAgent) => a.status === "running" || a.busy === true || !!a.asks?.length;
        if (!cut && active(same)) continue;
        const actionable = cut ? group : group.filter(({ row }) =>
          row.review === "ready" || !rows.some(a => a.id === row.worker && active(a) && !a.asks?.length));
        if (!actionable.length) continue;
        // A replacement may have taken the leg during the daemon reads. Never interrupt a changed assignment.
        const current = statSync(file);
        if (current.size !== offset || current.ino !== ino) continue;
        const event = actionable.map(x => x.event).join(",");
        const messageId = createHash("sha256").update(event + "/" + same.id).digest("hex");
        const text = cut ? "Mission control: a leg you owned was cut. Stop that work now. Read your road before any push. Continue only independent assigned work." :
          "Mission recovery: read your road, current corrections and evidence. Review returned work or recover an unowned leg. No human mandate. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.";
        await daemon.send(same.id, text, { steer: cut && !same.asks?.length, from: "", messageId });
        for (const { slot, event } of actionable) {
          sent.set(slot, event);
          due.delete(event);
        }
        count++;
      } catch (e) { say?.(`review watch for ${key} waits: ${String(e)}`); }
    }
    return count;
  };
}
