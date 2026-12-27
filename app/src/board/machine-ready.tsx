import { operation, resource } from "@tinkered/core";
import { useData } from "@tinkered/react";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import type { ReadyReply } from "@/paseo/contract";
import { hostList } from "@/paseo/hosts";

// A look may fetch or create a temporary workspace. Share even the pending
// answer in this tab. Only an explicit Check again bypasses the minute.
const recent = resource({
  label: "board.ready.recent",
  factory: () => new Map<string, { until: number; answer: Promise<ReadyReply> }>(),
});

export const checkMachine = operation({
  label: "board.ready",
  input: z.object({ project: z.string(), host: z.string(), again: z.boolean() }),
  depends: { recent, read: bridge.api["ready.read"] },
  run: async (
    { recent, read },
    { input: { project, host, again }, clock },
  ): Promise<ReadyReply> => {
    const key = JSON.stringify([project, host]);
    const now = clock.currentTimeMillis();
    for (const [id, one] of recent) if (one.until <= now) recent.delete(id);

    const last = recent.get(key);
    if (last && !again) return last.answer;
    const answer = read.run({ input: { project, host } }).catch(() => "unanswered" as const);
    recent.set(key, { until: now + 60000, answer });
    return answer;
  },
});

export function MachineNotice({
  host,
  ready,
}: {
  host: string;
  ready: ReadyReply | "checking" | undefined;
}) {
  const name = useData(hostList, (list) => list.hosts.find((one) => one.serverId === host)?.label);
  if (ready === "checking") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Checking {host ? name || host : "Home"}…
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
