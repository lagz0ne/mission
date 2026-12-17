// One home subscription per lead. Only the agent bound to that subscription can send calls on it.
import { randomUUID } from "node:crypto";
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

export const linkedCommands = new Set(["road", "log", "open", "rules"]);
const agent = z.string().min(1);
const result = z.object({
  text: z.string(), isError: z.boolean(),
  run: z.object({ out: z.string(), err: z.string(), exit: z.number().nullable() }).optional(),
});
export const events = defineSubscription({
  name: "mission.link",
  input: z.object({ agent }),
  event: z.object({ id: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()) }),
});
const toolVersion = defineRpc({
  name: "mission.tools", input: z.object({}), output: z.literal(1),
});
export const answers = defineRpc({
  name: "mission.reply",
  input: z.object({ agent, id: z.string(), result }),
  output: z.boolean(),
});
export type Call = z.infer<typeof events.event>;
export const checks = defineRpc({
  name: "mission.check",
  input: z.object({ agent, id: z.string(), sha: z.string().regex(/^[a-f0-9]{64}$/).optional(), seconds: z.string().regex(/^\d+(?:\.\d+)?[smhd]?$/) }),
  output: z.object({ rc: z.number(), out: z.string(), notRun: z.string().optional(),
    evidence: z.object({ path: z.string(), sha256: z.string().nullable() }).optional() }),
});
type Check = (seconds: string, sha?: string) => Promise<z.infer<typeof checks.output>>;
type Result = z.infer<typeof result>;
type Push = (call: Call) => Promise<void>;
type Session = { push: Push; pending: Map<string, { finish(r: Result): void; check?: Check }> };
const lost: Result = { isError: true, text: "mission: link interrupted, result unknown. Read the ledger before retrying.\n" };

export function missionLink(timeoutMs = 120_000) {
  const sessions = new Map<string, Session>();
  function attach(agent: string, push: Push, signal: AbortSignal) {
    if (signal.aborted) return;
    if (sessions.has(agent)) throw new Error("mission: lead already linked");
    const session: Session = { push, pending: new Map() };
    sessions.set(agent, session);
    const close = () => {
      signal.removeEventListener("abort", close);
      if (sessions.get(agent) !== session) return;
      sessions.delete(agent);
      for (const { finish } of session.pending.values()) finish(lost);
    };
    signal.addEventListener("abort", close, { once: true });
    return close;
  }
  function call(agent: string, tool: string, input: Call["input"], check?: Check,
    stream?: { refresh?: () => void }): Promise<Result> {
    const session = sessions.get(agent);
    if (!session) return Promise.resolve({ isError: true, text: "mission: home disconnected, call not sent.\n" });
    const id = randomUUID();
    return new Promise(resolve => {
      const finish = (r: Result) => {
        clearTimeout(timer);
        if (stream) delete stream.refresh;
        session.pending.delete(id);
        resolve(r);
      };
      // Discovery runs inside agent.open.before. A stalled home must not hold up the whole launch.
      let timer = setTimeout(() => finish(lost), tool === "mcp.list" ? Math.min(timeoutMs, 3000) : timeoutMs);
      if (stream) stream.refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(lost), timeoutMs);
      };
      session.pending.set(id, { finish, check });
      try { void session.push({ id, tool, input }).catch(() => finish(lost)); }
      catch { finish(lost); }
    });
  }
  function reply(agent: string, id: string, result: Result) {
    const finish = sessions.get(agent)?.pending.get(id)?.finish;
    if (!finish) return false;
    finish(result);
    return true;
  }
  // The caller supplies neither a command nor a folder. Run the original lead check at most once.
  async function run({ agent, id, seconds, sha }: z.infer<typeof checks.input>) {
    const pending = sessions.get(agent)?.pending.get(id);
    if (!pending?.check) throw new Error("mission: no pending check");
    const check = pending.check;
    delete pending.check;
    return check(seconds, sha);
  }
  return { attach, call, reply, run, connected: (agent: string) => sessions.has(agent) };
}

export function registerLink(server: Pick<PluginServerContext, "handle">) {
  const link = missionLink();
  server.handle(events, ({ agent }, { push, signal }) => { link.attach(agent, push, signal); });
  server.handle(checks, link.run);
  server.handle(toolVersion, () => 1 as const);
  server.handle(answers, ({ agent, id, result }) => link.reply(agent, id, result));
  return link;
}
