// mission term: a lead opens a Paseo terminal that runs a command for the human, and waits for it. The human types in it
// (a password for sudo is one case) from the Paseo or the Mission app; the lead gets the output and the exit code.
// The human's ask, 12-14: "Mission need a proper cmd, so when the lead need user sudo it can orchestrate terminal from
// paseo", then "Just be terminal like paseo provided, sudo is just a case".
import { type Operation, operation } from "@tinkered/core";

import { callerMission } from "./ctx.ts";
import { caller, host, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { endTerminal, ownTerminal } from "./terms.ts";

export const TERM_USAGE = 'mission term [--name "<title>"] [--wait <minutes>] -- <command> [<arg>...]';

/** The escape codes of a terminal (colours, the cursor, a title): what is left is the text a person reads. */
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

/** The words before the command: a title for the terminal, and how long to wait for the human (15 minutes). */
export const termOptions = operation({
  label: "term.options",
  run: (_, { input: a }: Operation.Ctx<string[]>): { name: string; wait: number; cmd: string[] } => {
    const cut = a.indexOf("--");
    const opts = cut < 0 ? a : a.slice(0, cut), cmd = cut < 0 ? [] : a.slice(cut + 1);
    let name = "", wait = 15;
    for (let i = 0; i < opts.length; i++) {
      if (opts[i] === "--name") name = opts[++i] ?? "";
      else if (opts[i] === "--wait") wait = Number(opts[++i]);
      else throw new Die(`term: ${opts[i]} is not an option; give the command after --: ${TERM_USAGE}`);
    }
    if (cmd.length === 0) throw new Die(`give the command after --: ${TERM_USAGE}`);
    if (!(wait > 0)) throw new Die("--wait takes minutes, more than 0");
    return { name, wait, cmd };
  },
});

/** term [--name "<title>"] [--wait <minutes>] -- <command> [<arg>...]: opens a terminal in the caller's workspace that
 *  runs the command, tells the human (the lead's metadata says "terminal", and the Mission app sends a push), waits until
 *  the command ends, prints what the screen showed and exits with the command's code. 124: the human did not come in
 *  time; the terminal is ended. */
export const cmdTerm = operation({
  label: "cmd.term",
  depends: { caller, host: host.required, paseo: paseo.required, options: termOptions, callerMission, ownTerminal, endTerminal },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    const h = d.host.get(), me = d.caller.agentId, { name, wait, cmd } = d.options.run({ input: a });
    if (!me) throw new Die("run it as an agent: the terminal opens in your workspace, and PASEO_AGENT_ID is not set");
    const P = await d.paseo.get().open();
    const { openTerminal, followTerminal, killTerminal } = P;
    if (!openTerminal || !followTerminal || !killTerminal) throw new Die("this way to Paseo has no terminals: run the mission bin on the daemon");
    const self = (await P.agents("all")).find((x) => x.id === me);
    if (!self?.workspaceId) throw new Die(`agent ${me} has no workspace in Paseo`);
    // the command runs as given; then one line says its exit code, with a mark of this run, so its output cannot fake it.
    // The shell stays (10 minutes at most) until this command ends the terminal: one that is gone has no screen to read.
    const mark = `mission-term-${crypto.randomUUID().slice(0, 8)}`;
    const script = `"$@"; c=$?; printf '\\n[%s exit %s]\\n' '${mark}' "$c"; sleep 600; exit "$c"`;
    const title = (name || `For you: ${cmd.join(" ")}`).slice(0, 60);
    const id = await openTerminal.call(P, { cwd: self.cwd, workspaceId: self.workspaceId, name: title, command: "sh", args: ["-c", script, "sh", ...cmd] })
      .catch((e: unknown) => { throw new PaseoFail(e); });
    // its owner is the caller's mission, so a retire or a sweep ends it if this command cannot (mission/terminal)
    const owner = d.callerMission.run();
    const owned = /^[^/\n]+\/[^/\n]+$/.test(owner);
    const exit = new RegExp(`\\[${mark} exit (\\d+)\\]`);
    const late = AbortSignal.timeout(wait * 60_000), seen = new AbortController();
    let screen = "", ended = "";
    try {
      // in the try: an owner the record refuses still ends the terminal
      if (owned) d.ownTerminal.run({ input: { id, owner, name: title, made: true } });
      await P.setAgentMetadata(me, { terminal: { id, workspace: self.workspaceId, name: title } });
      h.err(`mission: terminal ${id} runs ${cmd.join(" ")} in your workspace; the human is told; waiting up to ${wait} min\n`);
      ended = await followTerminal.call(P, id, (piece) => {
        screen += piece;
        if (exit.test(screen.replace(ESCAPES, ""))) seen.abort();
      }, AbortSignal.any([late, seen.signal]));
    } finally {
      // the lead waits no more: the human is not asked, and the terminal goes (it has ended, or it waits on no one). Its
      // record ends only when it is gone: one Paseo could not end stays for a retire or a sweep
      await P.setAgentMetadata(me, { terminal: null }).catch(() => undefined);
      const gone = await killTerminal.call(P, id).then(() => true, () => false);
      if (owned && gone) d.endTerminal.run({ input: { id } });
    }
    const text = screen.replace(ESCAPES, "").replace(/\r/g, ""), hit = exit.exec(text);
    // the mark's line starts with a line break of its own
    const shown = hit ? text.slice(0, hit.index).replace(/\n$/, "") : text;
    if (shown) h.out(shown.endsWith("\n") ? shown : shown + "\n");
    if (hit) return Number(hit[1]);
    if (late.aborted) throw new Die(`the human did not finish in ${wait} min: terminal ${id} is ended`, 124);
    throw new Die(`terminal ${id} ended before the command did${ended && ended !== "stopped" ? `: ${ended}` : ""}`);
  },
});
