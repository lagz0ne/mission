// Home owns the (agent, mission) binding. Neither comes from the remote event.
import { linkedCommands, events, answers, checks, type Call } from "./mission-link.ts";
import { TOOLS, runTool } from "./tools.ts";
import type { Deps } from "./core/cli.ts";

type Binding = { agent: string; mission: string; plugin: string } & (
  Pick<Deps, "cfg" | "paseo"> | { dispatch(call: Call): Promise<{ text: string; isError: boolean }> }
);
type Client = {
  invokePluginRpc(plugin: string, method: string, input: unknown): Promise<unknown>;
  observePluginRpc(plugin: string, method: string, input: unknown): {
    ready: Promise<unknown>;
    subscribe(observer: { snapshot(): void; update(message: any): void; error(e: unknown): void }): () => void;
    release(): Promise<void>;
  };
};

export async function serveLead(client: Client, binding: Binding, onError: (e: unknown) => void) {
  const { agent, mission, plugin } = binding;
  const sub = client.observePluginRpc(plugin, events.name, { agent });
  async function answer(call: Call) {
    if ("dispatch" in binding) return binding.dispatch(call);
    const { cfg, paseo } = binding;
    const spec = TOOLS.find(t => t.name === call.tool && linkedCommands.has(t.command));
    if (!spec || call.input.mission !== mission) throw new Error("mission: tool or mission outside this link");
    const input = spec.input.parse(call.input);
    return runTool(spec, input, agent, {
      cfg, paseo, linkedMission: mission,
      async check(_dir, cmd, timeout) {
        if (spec.command !== "open" || cmd !== input.check) throw new Error("mission: no matching lead check");
        const request = checks.input.parse({ agent, id: call.id, seconds: timeout });
        return checks.output.parse(await client.invokePluginRpc(plugin, checks.name, request));
      },
    });
  }
  async function handle(event: unknown) {
    const call = events.event.parse(event);
    const result = await answer(call).catch(e => ({ text: String(e) + "\n", isError: true }));
    const accepted = await client.invokePluginRpc(plugin, answers.name, { agent, id: call.id, result });
    if (accepted !== true) throw new Error("mission: reply arrived after the call ended");
  }
  const off = sub.subscribe({
    snapshot() {},
    update(m) {
      if (m.type === "plugin.rpc.event") void handle(m.payload.event).catch(onError);
      if (m.type === "plugin.rpc.closed") onError(new Error(m.payload.error || "mission: link closed"));
    },
    error: onError,
  });
  const close = async () => { off(); await sub.release(); };
  try { await sub.ready; } catch (e) { await close(); throw e; }
  return close;
}
