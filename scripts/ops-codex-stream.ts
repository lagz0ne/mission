import { holdPing, type PingSignal } from "./ops-codex-tools.ts";

export type StreamReply = { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: unknown };

// Require a client reply to a fresh JSON-RPC ping sent inside the open
// tools/call stream. Otherwise a cut before headers could pass this test.
export function pingStream(withdraw?: () => void, waitMs = 15_000) {
  const challenge = "stream-" + crypto.randomUUID();
  let accept: (() => void) | undefined;
  let completed: Promise<void | Error> | undefined;
  const event = (message: object) => new TextEncoder().encode("event: message\ndata: " + JSON.stringify(message) + "\n\n");
  return {
    open(signal: PingSignal, id: unknown, result: object) {
      if (completed || signal.aborted) throw new Error("invalid scratch stream start");
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const acknowledged = new Promise<void>((resolve, reject) => {
            const finish = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", fail);
              accept = undefined;
            };
            const fail = () => { finish(); reject(new Error("missing stream acknowledgement")); };
            const timer = setTimeout(fail, waitMs);
            signal.addEventListener("abort", fail);
            accept = () => { finish(); resolve(); };
          });
          completed = acknowledged.then(async () => {
            await holdPing(signal, withdraw, waitMs);
            if (!withdraw) {
              controller.enqueue(event({ jsonrpc: "2.0", id, result }));
              controller.close();
            }
          }).catch(error => {
            controller.error(new Error("scratch stream failed"));
            return error instanceof Error ? error : new Error("scratch stream failed");
          });
          controller.enqueue(event({ jsonrpc: "2.0", id: challenge, method: "ping" }));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
    acknowledge(message: StreamReply) {
      const result = message.result;
      if (!accept || message.id !== challenge || message.jsonrpc !== "2.0" || message.error !== undefined ||
          !result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length !== 0) {
        throw new Error("invalid scratch stream acknowledgement");
      }
      accept();
    },
    async verify() {
      if (!completed) throw new Error("missing scratch stream");
      const error = await completed;
      if (error) throw error;
    },
  };
}
