// Reverse inspection of the Mission panel in Paseo's app: the operator asks on this machine, through a unix socket only
// this user can open (0600), and each open panel answers what it shows (client/inspect.ts). The same idea as the Mission
// app's inspection (app/src/inspect). Read only: a fixed list of asks, no code sent to the panel.
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { panelWhat } from "../shared/contracts.ts";

/** One ask pushed to a panel. */
export type PanelAsk = { id: string; what: z.infer<typeof panelWhat>; filter: string };
/** One panel's answer. */
export type PanelAnswer = { panel: string; body: unknown };

/** What the operator asks: what, of which panel ("*": each open one), narrowed by filter, waiting `wait` ms at most. */
export const panelAskInput = z.object({
  what: panelWhat,
  panel: z.string().min(1).default("*"),
  filter: z.string().max(400).default(""),
  wait: z.number().min(100).max(30_000).default(2_000),
});

/** The socket's path: MISSION_INSPECT_SOCKET, else mission-plugin/inspect.sock in XDG_RUNTIME_DIR; "" for none. */
export function panelSocketPath(env: Record<string, string | undefined>): string {
  if (env.MISSION_INSPECT_SOCKET) return env.MISSION_INSPECT_SOCKET;
  return env.XDG_RUNTIME_DIR ? `${env.XDG_RUNTIME_DIR}/mission-plugin/inspect.sock` : "";
}

export function panelInspect() {
  /** each open panel, by its id: how to push it an ask */
  const panels = new Map<string, (ask: PanelAsk) => Promise<void>>();
  /** the asks that wait, by id: the panels asked that have not answered yet */
  const open = new Map<string, { answers: PanelAnswer[]; first: boolean; owed: Set<string>; wake: () => void }>();

  /** A panel opens: it gets each ask for it until it closes. */
  const subscribe = (panel: string, push: (ask: PanelAsk) => Promise<void>, signal: AbortSignal): void => {
    panels.set(panel, push);
    signal.addEventListener("abort", () => { if (panels.get(panel) === push) panels.delete(panel); }, { once: true });
  };

  /** A panel's answer: kept while its ask waits. */
  const answer = (input: { panel: string; id: string; body: unknown }): { kind: "taken" | "late" } => {
    const one = open.get(input.id);
    // only a panel that was asked, once: another panel, or a second answer, is late
    if (!one || !one.owed.delete(input.panel)) return { kind: "late" };
    one.answers.push({ panel: input.panel, body: input.body });
    if (one.first || one.owed.size === 0) one.wake();
    return { kind: "taken" };
  };

  /** Asks the panels: the answers within the wait; none open, or none answered: silent. */
  const ask = async (input: z.infer<typeof panelAskInput>): Promise<{ kind: "answered"; answers: PanelAnswer[] } | { kind: "silent" }> => {
    const to = [...panels].filter(([panel]) => input.panel === "*" || panel === input.panel);
    if (to.length === 0) return { kind: "silent" };
    const id = crypto.randomUUID(), answers: PanelAnswer[] = [];
    await new Promise<void>((done) => {
      const timer = setTimeout(() => wake(), input.wait);
      const wake = (): void => { clearTimeout(timer); open.delete(id); done(); };
      open.set(id, { answers, first: input.panel !== "*", owed: new Set(to.map(([panel]) => panel)), wake });
      for (const [, push] of to) void push({ id, what: input.what, filter: input.filter }).catch(() => undefined);
    });
    return answers.length > 0 ? { kind: "answered", answers } : { kind: "silent" };
  };

  /** The operator's socket: POST an ask as JSON, get the answers. Resolves its close. */
  const serve = async (path: string): Promise<() => void> => {
    // a path only: a bare number would make Node listen on a TCP port
    if (!isAbsolute(path)) throw new Error(`the inspection socket needs an absolute path, not ${path}`);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // an old socket goes; any other file there stays, and this socket does not start
    const there = (() => { try { return lstatSync(path); } catch { return null; } })();
    if (there && !there.isSocket()) throw new Error(`${path} is not a socket: left as it is`);
    if (there) unlinkSync(path);
    const server: Server = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (d: string) => { body += d; if (body.length > 10_000) req.destroy(); });
      req.on("end", () => {
        let raw: unknown = null;
        try { raw = JSON.parse(body); } catch { /* read as invalid below */ }
        const read = panelAskInput.safeParse(raw);
        const reply = (status: number, v: unknown): void => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
        if (!read.success) return reply(400, { kind: "invalid", issues: read.error.issues });
        void ask(read.data).then((v) => reply(200, v), (err: unknown) => reply(500, { kind: "failed", error: String(err) }));
      });
    });
    // only this user: the folder is this user's (XDG_RUNTIME_DIR, or made 0700 here), and the socket is 0600
    await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen({ path }, () => ok()); });
    const close = (): void => { server.close(); try { if (lstatSync(path).isSocket()) unlinkSync(path); } catch { /* gone already */ } };
    try { chmodSync(path, 0o600); } catch (err) { close(); throw err; }
    return close;
  };

  return { subscribe, answer, ask, serve, open: () => [...panels.keys()] };
}
