#!/usr/bin/env bun
// mission-hook: the lead hooks of Claude Code, on the core of the mission tools. Claude gives the event as JSON on stdin.
//   mission-hook guard          PreToolUse of Bash and of Paseo's send_terminal_keys: no lead is made by hand, and a lead
//                               types into a terminal only through mission terms --keys
//   mission-hook session-start  SessionStart after a compaction: a lead gets its road, its ledger and its rules again
//   mission-hook stop           Stop: a lead with a ready leg and nothing to wait on goes on (the goal loop), and a
//                               WAITING report with no road goes back to the lead; one of them, once for a turn
// A hook never stops a session by a fault of its own: each error ends with exit 0 and no output.
export {};  // a module, so it may wait at the top

const event = process.argv[2] ?? "";
let out = "";
try {
  let input = "";
  // Bun reads stdin in one call; the stream of node costs it three times the whole guard
  if (event === "guard" || event === "stop") input = typeof Bun !== "undefined" ? await Bun.stdin.text() : (await import("node:fs")).readFileSync(0, "utf8");
  // the guard runs before each shell command of each session: it loads one small file and nothing else
  if (event === "guard") {
    const g = await import("../server/core/guard.ts");
    out = g.guardHook(input);
    // keys to a terminal: only then is the session asked whether it is a lead (the rest of the guard loads nothing)
    if (out === "" && g.keysAsked(input)) {
      const [{ loadConfig }, { isLeadAgent }] = await Promise.all([import("../server/core/config.ts"), import("../server/core/hooks.ts")]);
      if (isLeadAgent(loadConfig(process.env), process.env.PASEO_AGENT_ID ?? "", process.env.HOME ?? "")) out = g.keysDeny();
    }
  }
  else if (event === "stop" || event === "session-start") {
    const env = process.env, id = env.PASEO_AGENT_ID ?? "";
    const [{ loadConfig }, hooks] = await Promise.all([import("../server/core/config.ts"), import("../server/core/hooks.ts")]);
    const cfg = loadConfig(env);
    if (event === "stop") {
      // an agent of Mission's own daemon has its record in that daemon's home: the hook reads that home too
      let homes = [cfg.paseoHome];
      if (id !== "") { const d = await import("../server/daemon-port.ts"), { live, own } = d.daemonHomes(env), other = d.otherHomeOf(cfg.paseoHome, live, own); if (other !== "") homes = [cfg.paseoHome, other]; }
      out = hooks.stopHook(cfg, id, input, Date.now, homes);
    }
    else {
      const { runCommand } = await import("./run.ts");
      out = await hooks.sessionStartHook(cfg, id, async (argv) => { let stdout = ""; const code = await runCommand(argv, env, (t) => { stdout += t; }, () => {}); return { code, stdout }; });
    }
  }
} catch { out = ""; }
if (out !== "") await new Promise<void>((ok) => { process.stdout.write(out, () => ok()); });
process.exit(0);
