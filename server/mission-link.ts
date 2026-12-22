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
// a session without push lost its home link: its pending calls wait for home to dial again, each until its own timer
// ran: the check's one run; home asks again with the same id after a cut route and gets this run
type Pending = { finish(r: Result): void; check?: Check; call: Call; again: boolean; ran?: { key: string; run: ReturnType<Check> } };
type Session = { push?: Push; pending: Map<string, Pending> };
const lost: Result = { isError: true, text: "mission: link interrupted, result unknown. Read the ledger before retrying.\n" };

export function missionLink(timeoutMs = 120_000) {
  const sessions = new Map<string, Session>();
  function attach(agent: string, push: Push, signal: AbortSignal) {
    if (signal.aborted) return;
    const held = sessions.get(agent);
    if (held?.push) throw new Error("mission: lead already linked");
    const session: Session = held ?? { pending: new Map() };
    session.push = push;
    sessions.set(agent, session);
    // home dialed again: send each held call once more, with its own id; home's store runs it at most once
    for (const p of session.pending.values()) {
      p.again = true;
      try { void push(p.call).catch(() => {}); } catch { /* it waits for the next dial or its timer */ }
    }
    const close = () => {
      signal.removeEventListener("abort", close);
      if (sessions.get(agent) !== session || session.push !== push) return;
      delete session.push;
      // a stream's frames went to the old link: it cannot go on
      for (const p of session.pending.values()) if (p.call.tool.startsWith("mcp.")) p.finish(lost);
      if (session.pending.size === 0) sessions.delete(agent);
    };
    signal.addEventListener("abort", close, { once: true });
    return close;
  }
  function call(agent: string, tool: string, input: Call["input"], check?: Check,
    stream?: { refresh?: () => void }): Promise<Result> {
    const session = sessions.get(agent);
    if (!session?.push) return Promise.resolve({ isError: true, text: "mission: home disconnected, call not sent.\n" });
    const id = randomUUID();
    return new Promise(resolve => {
      const finish = (r: Result) => {
        clearTimeout(timer);
        if (stream) delete stream.refresh;
        session.pending.delete(id);
        if (!session.push && session.pending.size === 0 && sessions.get(agent) === session) sessions.delete(agent);
        resolve(r);
      };
      // Discovery runs inside agent.open.before. A stalled home must not hold up the whole launch.
      let timer = setTimeout(() => finish(lost), tool === "mcp.list" ? Math.min(timeoutMs, 3000) : timeoutMs);
      if (stream) stream.refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(lost), timeoutMs);
      };
      const sent: Call = { id, tool, input }, pending: Pending = { finish, check, call: sent, again: false };
      session.pending.set(id, pending);
      // a failed push is held like a call over a cut link: home's next dial gets it, or its timer ends it unknown.
      // The push may fail long before the drop is seen, so no shorter wait is safe.
      try { void session.push!(sent).catch(() => {}); }
      catch { /* held */ }
    });
  }
  function reply(agent: string, id: string, result: Result) {
    const finish = sessions.get(agent)?.pending.get(id)?.finish;
    if (!finish) return false;
    finish(result);
    return true;
  }
  // The caller supplies neither a command nor a folder. Run the original lead check at most once; the same request
  // again (home's route was cut) gets that one run.
  async function run({ agent, id, seconds, sha }: z.infer<typeof checks.input>) {
    const pending = sessions.get(agent)?.pending.get(id);
    const key = seconds + " " + (sha ?? "");
    if (pending?.ran) {
      if (pending.ran.key !== key) throw new Error("mission: no pending check");
      return pending.ran.run;
    }
    if (!pending?.check) throw new Error("mission: no pending check");
    const check = pending.check;
    delete pending.check;
    pending.ran = { key, run: check(seconds, sha) };
    return pending.ran.run;
  }
  return { attach, call, reply, run, connected: (agent: string) => !!sessions.get(agent)?.push };
}

export function registerLink(server: Pick<PluginServerContext, "handle">) {
  const link = missionLink();
  server.handle(events, ({ agent }, { push, signal }) => { link.attach(agent, push, signal); });
  server.handle(checks, link.run);
  server.handle(toolVersion, () => 1 as const);
  server.handle(answers, ({ agent, id, result }) => link.reply(agent, id, result));
  return link;
}
