import type { PaseoAgentHandle } from "@getpaseo/client";

type Entry = { type: string; name: string; namespace?: string; call_id?: string; output?: unknown; tools?: Entry[] };
type Input = { tools: Entry[]; input: Entry[] };

const road = "mission_road", ping = "probe_ping";
function call(namespace: string, name: string, args: object) {
  return { type: "function_call", id: "fc_" + crypto.randomUUID(), call_id: "call_" + crypto.randomUUID(),
    namespace, name, arguments: JSON.stringify(args), status: "completed" };
}

// Bun's incoming request signal and Node's AbortSignal share these operations.
export type PingSignal = {
  readonly aborted: boolean;
  addEventListener(event: "abort", fn: () => void): void;
  removeEventListener(event: "abort", fn: () => void): void;
};

// Hold the scratch POST before response headers. The granted control spans
// the entire withdrawal window. Only a peer disconnect can pass withdrawal.
export async function holdPing(signal: PingSignal, withdraw?: () => void, waitMs = 15_000) {
  if (signal.aborted) throw new Error("ping already closed");
  const start = performance.now();
  const closed = await new Promise<boolean>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => { cleanup(); resolve(true); };
    const timer = setTimeout(() => { cleanup(); resolve(false); }, waitMs);
    signal.addEventListener("abort", onAbort);
    try { withdraw?.(); }
    catch (error) { cleanup(); reject(error); }
  });
  if (withdraw && (!closed || performance.now() - start > waitMs)) throw new Error("revoked ping stayed open");
  if (!withdraw && closed) throw new Error("granted ping closed early");
}

// A separate exchange per turn. Only the current call's output can advance it.
export function toolExchange(access: "control" | "granted" | "interrupted" | "stream-cut" | "revoked", roadMarker: string) {
  const control = access === "control";
  const calls = control ? [] : [call("mcp__paseo", road, { mission: "ops/probe" }), call("mcp__probe_mcp", ping, {})];
  // Exercise the cached tool first, then prove the lead can still read home's road.
  if (access === "revoked" || access === "interrupted" || access === "stream-cut") calls.reverse();
  const servers = control ? ["mcp__paseo"] : ["mcp__paseo", "mcp__probe_mcp"];
  let step = 0, receipt = "", approved = -1;
  return {
    next(request: unknown): ReturnType<typeof call> | undefined {
      const { tools, input } = request as Input;
      if (step > calls.length) throw new Error("unexpected extra Codex request");
      const listed = (server: string, tool: string) => tools.some(t =>
        t.type === "namespace" && t.name === server && t.tools?.some(f => f.name === tool));
      const visible = tools.filter(t => t.type === "namespace" && t.name.startsWith("mcp__")).map(t => t.name).sort();
      if (visible.join() !== servers.join() || !listed("mcp__paseo", road) || !listed("mcp__paseo", "mission_rules") ||
          listed("mcp__probe_mcp", ping) === control) {
        throw new Error("unexpected native MCP tools");
      }
      const last = calls[step - 1];
      if (last) {
        const matches = input.filter(t => t.call_id === last.call_id);
        const [sent, result] = matches;
        const expected = last.name === road ? roadMarker : receipt;
        const output = result?.output;
        const parts = typeof output === "string" ? [output] : Array.isArray(output) ? output.flatMap(part =>
          part?.type === "input_text" && typeof part.text === "string" ? [part.text as string] : []) : [];
        const failed = (status: RegExp) => parts.some(text => /\btool call error\b/i.test(text) && status.test(text)) &&
          !parts.some(text => text.includes("pong-"));
        let found = !!expected && parts.some(text => text.includes(expected));
        if (last.name === ping && access === "revoked") found = failed(/\bHTTP 403\b/);
        if (last.name === ping && access === "interrupted") found = !!receipt && failed(/\bHTTP 502\b/);
        if (last.name === ping && access === "stream-cut") found = !!receipt && failed(/\btransport closed\b/i);
        if (matches.length !== 2 || sent.type !== "function_call" || sent.namespace !== last.namespace || sent.name !== last.name ||
            result.type !== "function_call_output" || !found) {
          throw new Error(last.name + " did not return its expected result");
        }
      }
      return calls[step++];
    },
    ping(name: unknown) {
      if (access === "revoked" || receipt || name !== ping || calls[step - 1]?.name !== ping) throw new Error("unexpected MCP ping");
      receipt = "pong-" + crypto.randomUUID();
      return receipt;
    },
    async approve(agent: Pick<PaseoAgentHandle, "pendingPermissions" | "respondToPermission">) {
      const current = calls[step - 1];
      const requests = agent.pendingPermissions ?? [];
      const request = requests[0];
      const server = current?.name === road ? "paseo" : "probe-mcp";
      // A scratch agent on a private loopback network. No other tool or persistent permission.
      if (!current || approved === step || requests.length !== 1 || request.provider !== "codex" ||
          request.kind !== "tool" || request.mcp?.server !== server || request.mcp.tool !== current.name) {
        throw new Error("unexpected permission during scratch Codex turn");
      }
      approved = step;
      await agent.respondToPermission({ requestId: request.id, response: { behavior: "allow" } });
      return current.name;
    },
    complete() { return step === calls.length + 1; },
  };
}
