import { data, operation, resource } from "@tinkered/core";
import { useData } from "@tinkered/react";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import type { ReadyReply } from "@/paseo/contract";
import { hostList } from "@/paseo/hosts";

// A look may fetch or create a temporary workspace. Share even the pending
// answer in this tab. Only an explicit Check again bypasses the minute.
export const recentMachines = resource({
  label: "board.ready.recent",
  factory: () => new Map<string, { since: number; answer: Promise<ReadyReply> }>(),
});

export const leastBusy = ":least";

type Status = ReadyReply | "checking" | "slow";

export const machineReady = data<{ project: string; host: string; value: Status } | null>({
  label: "board.ready.wait",
  initial: null,
});

export const checkMachine = operation({
  label: "board.ready",
  input: z.object({ project: z.string(), host: z.string(), again: z.boolean() }),
  depends: {
    recent: recentMachines,
    wait: machineReady.controller,
    read: bridge.api["ready.read"],
  },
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

    // Only the same selection can update its notice. A start clears the
    // notice too, so a later reply cannot overrule the command's own gate.
    let current: { project: string; host: string; value: Status } = {
      project,
      host,
      value: "checking",
    };
    wait.set(current);
    const show = (value: Status) => {
      if (wait.get() !== current) return;
      current = { project, host, value };
      wait.set(current);
    };

    const stop = new AbortController();
    const left = Math.max(0, check.since + 15_000 - now);
    if (host) {
      void clock.sleep(left, AbortSignal.any([signal, stop.signal])).then(
        () => show("slow"),
        () => undefined,
      );
    }

    try {
      const answer = await check.answer;
      show(answer);
      return answer;
    } finally {
      stop.abort();
    }
  },
});

export function MachineNotice({ host, ready }: { host: string; ready: Status | undefined }) {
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
