import { data, operation, resource } from "@tinkered/core";
import { useData } from "@tinkered/react";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import type { ReadyReply } from "@/paseo/contract";
import { hostList } from "@/paseo/hosts";

// A look may fetch or create a temporary workspace. Share even the pending
// answer in this tab. Only an explicit Check again bypasses the minute.
const recent = resource({
  label: "board.ready.recent",
  factory: () => new Map<string, { since: number; answer: Promise<ReadyReply> }>(),
});

export const machineWait = data({ label: "board.ready.wait", initial: { slow: false } });

export const checkMachine = operation({
  label: "board.ready",
  input: z.object({ project: z.string(), host: z.string(), again: z.boolean() }),
  depends: { recent, wait: machineWait.controller, read: bridge.api["ready.read"] },
  run: async (
    { recent, wait, read },
    { input: { project, host, again }, clock, signal },
  ): Promise<ReadyReply> => {
    const key = JSON.stringify([project, host]);
    const now = clock.currentTimeMillis();
    for (const [id, one] of recent) if (one.since + 60000 <= now) recent.delete(id);

    const last = recent.get(key);
    const check =
      last && !again
        ? last
        : {
            since: now,
            answer: read.run({ input: { project, host } }).catch(() => "unanswered" as const),
          };
    recent.set(key, check);
    if (!host) return check.answer;

    // The same pending look keeps its original fifteen seconds on a return to this server.
    const current = { slow: false };
    wait.set(current);
    const stop = new AbortController();
    const left = Math.max(0, check.since + 15_000 - now);
    void clock.sleep(left, AbortSignal.any([signal, stop.signal])).then(
      () => {
        if (wait.get() === current) wait.set({ slow: true });
      },
      () => undefined,
    );

    try {
      return await check.answer;
    } finally {
      stop.abort();
    }
  },
});

export function MachineNotice({
  host,
  ready,
}: {
  host: string;
  ready: ReadyReply | "checking" | "slow" | undefined;
}) {
  const name = useData(hostList, (list) => list.hosts.find((one) => one.serverId === host)?.label);
  const display = () => name || host || "Home";
  if (ready === "checking" || ready === "slow") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {ready === "slow"
          ? `Still checking ${display()}. You can start; Mission checks again first.`
          : `Checking ${display()}…`}
      </p>
    );
  }
  if (ready === "unanswered") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Could not check this server.
      </p>
    );
  }
  if (!Array.isArray(ready) || !ready.length) return null;
  const lines = ready;

  const draw = (line: string, i: number) => <p key={i}>{line}</p>;
  return (
    <div role="status" className="space-y-1 border-l-2 border-muted-foreground/50 pl-3 text-sm">
      {lines.slice(0, 3).map(draw)}
      {lines.length > 3 ? (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            and {lines.length - 3} more
          </summary>
          {lines.slice(3).map(draw)}
        </details>
      ) : null}
    </div>
  );
}
