// Runs one command as the command line does. A command that only reads goes to the running plugin, which has the
// core loaded and a connection to the daemon. Each other command, and each command when no plugin answers, runs here.
import { isAbsolute } from "node:path";
import { halfWrite } from "../server/both-port.ts";
import { type Config, loadConfig } from "../server/core/config.ts";
import { readsOnly, type SocketClient, socketPort } from "../server/socket.ts";

type Env = Record<string, string | undefined>;
/** The plugin reads a path from its own folder, not from the folder of the caller: only full paths may go to it. */
const fullPaths = (cfg: Config): boolean => [cfg.ledgerDir, cfg.home, cfg.paseoHome, cfg.claudeHome, ...Object.values(cfg.projects)].every((p) => isAbsolute(p));

/** Gives the exit code. out and err get each piece of output as it comes. */
export async function runCommand(argv: string[], env: Env, out: (text: string) => void, err: (text: string) => void): Promise<number> {
  let close = async (): Promise<void> => {};
  try {
    // otherHome: the daemon beside this home while it runs; who.ts reads an agent's record there too (server/daemon-port.ts)
    const { besideRunning } = await import("../server/daemon-port.ts"), base = loadConfig(env), cfg: Config = { ...base, otherHome: besideRunning(env, base.paseoHome) };
    // MISSION_NOW (seconds since 1970) fixes the clock. It is for tests. MISSION_SOCKET=off: do not ask the plugin.
    const fixed = env.MISSION_NOW ? Number(env.MISSION_NOW) * 1000 : 0;
    let plugin: SocketClient | null = null, alone = cfg.socket === "off";
    const ask = async (): Promise<SocketClient | null> => {
      if (plugin || alone) return plugin;
      try { plugin = await socketPort(cfg.socket); close = plugin.close; } catch { alone = true; /* no plugin runs */ }
      return plugin;
    };
    let wrote = false;
    const o = (t: string): void => { wrote = true; out(t); }, e = (t: string): void => { wrote = true; err(t); };
    // only a real terminal, or MISSION_HUMAN=1 with no agent id, is the human (as cmds/mission.ts)
    const tty = process.stdin.isTTY === true || (env.MISSION_HUMAN === "1" && !env.PASEO_AGENT_ID);
    // a call of the stdio mission tools with no agent id gives keys, with no more rights (rename; as cmds/mission.ts).
    // The plugin does not know it, so such a call runs here.
    const keysOnly = env.MISSION_VIA === "mcp" && !env.PASEO_AGENT_ID;
    const who = { agentId: env.PASEO_AGENT_ID ?? "", taskActor: env.TASK_ACTOR ?? "", ...(keysOnly ? { keysOnly: true } : {}) };
    if (!fixed && !keysOnly && readsOnly(argv) && fullPaths(cfg) && (await ask())?.sameCode) {
      try { return await plugin!.run({ argv, cfg, ...who }, o, e); }
      catch (x) {
        if (wrote) throw x;
        // The plugin did not take it, went away or said nothing, and nothing is printed yet: the command runs here,
        // and without this plugin, whose socket may be dead.
        const shut = close;
        close = async () => {}; plugin = null; alone = true;
        await shut();
      }
    }
    // send, inbox, pin, unpin and profile are the app's (quiet-mail: held notes, --fyi and --now, no acks), and start, new and reporter
    // (tool-start) and doer start, as the bin and the mission tool run them (server/tools.ts runTool; codex round 5). At a terminal, or MISSION_HUMAN=1 with no agent id: the human
    // doer start is a start too (doer-start-app): the app picks its account, on daemons it opens itself
    const doerStart = argv[0] === "doer" && argv[1] === "start", starts = doerStart || ["start", "new", "reporter"].includes(argv[0] ?? "");
    if (starts || ["send", "inbox", "pin", "unpin", "profile"].includes(argv[0] ?? "")) {
      const [{ runOnApp }, dp, { runCheckProcess: check }, state] = await Promise.all([import("../server/send-app.ts"), import("../server/daemon-port.ts"), import("../server/core/check.ts"), import("../server/lead-state.ts")]);
      const r = await runOnApp(argv, { cfg, ...who, tty, check, controllerVersion: () => state.controllerVersion(cfg.ledgerDir), ...((doerStart || argv[0] === "profile") && env.MISSION_DOER_BOX ? { boxed: env.MISSION_DOER_BOX } : {}), ...(fixed ? { now: () => fixed } : {}),
        // a start never goes over the socket: it opens the daemons itself, as the installed command does, so it reads the
        // accounts of the one that holds the workspace, and it waits while the daemon beside does not answer (server/both-port.ts)
        paseo: async () => {
          const p = starts ? null : await ask();
          if (p) return p.port;
          let slow = false;
          const d = await dp.bothDaemons(cfg, cfg.otherHome ?? "", env, undefined, () => { slow = true; });
          close = d.close;
          const half = halfWrite(argv[0]!, slow ? cfg.otherHome! : "", d.double);
          if (half !== "") throw new Error(half);
          return d.port;
        },
        onOut: o, onErr: e }, { tool: false, ...(doerStart ? { oneMachine: true } : {}), ...(env.MISSION_FAR_SENDER ? { sender: env.MISSION_FAR_SENDER } : {}) });
      return r.code;
    }
    const [{ runCli }, { runCheckProcess }, { farLeadIdOf }, { controllerVersion }] = await Promise.all([import("../server/core/cli.ts"), import("../server/core/check.ts"), import("../server/lead-tokens.ts"), import("../server/lead-state.ts")]);
    const r = await runCli(argv, {
      cfg, ...who, tty, now: fixed ? () => fixed : undefined, check: runCheckProcess, ...(env.MISSION_DOER_BOX ? { boxed: env.MISSION_DOER_BOX } : {}),
      controllerVersion: () => controllerVersion(cfg.ledgerDir),
      // a mission whose lead is on another host (its token here), as the plugin tells it: the doctor and mission doer read it
      farLeadOf: farLeadIdOf(cfg.ledgerDir),
      // only a command that needs Paseo pays for a connection; the running plugin, when there is one, has it already
      paseo: async () => {
        const p = await ask();
        if (p) return p.port;
        // the home's daemon, and Mission's daemon (or the live one) beside it while both run (server/daemon-port.ts bothDaemons)
        const m = await import("../server/daemon-port.ts");
        const d = await m.bothDaemons(cfg, cfg.otherHome ?? "", env); close = d.close; return d.port;
      },
      onOut: o, onErr: e,
    });
    return r.code;
  } catch (x) {
    err(`mission: ${(x as Error).message}\n`);
    return 1;
  } finally { await close().catch(() => {}); }
}
