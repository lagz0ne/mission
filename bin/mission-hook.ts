#!/usr/bin/env -S bun --no-env-file
// mission-hook: the lead hooks of Claude Code, on the core of the mission tools. Claude gives the event as JSON on stdin.
//   mission-hook guard          PreToolUse of Bash and of Paseo's send_terminal_keys, create_agent and get_agent_activity: no
//                               lead is made by hand, a lead types into a terminal only through mission terms --keys, and
//                               an agent of a mission reads no whole chat and starts others only through mission doer
//                               start (a chat for the human may start)
//   mission-hook session-start  SessionStart after a compaction: a lead gets its road, its ledger and its rules again
//   mission-hook stop           Stop: a lead with a ready leg and nothing to wait on goes on (the goal loop), and a
//                               WAITING report with no road goes back to the lead; one of them, once for a turn.
//                               With --hold-only: the goal loop alone (the mission plugin of Paseo sends the road nudge)
//   mission-hook prompt         UserPromptSubmit: a lead's held mail (mediator on) goes into the turn that starts now,
//                               whatever started it; a note never starts a turn of its own (quiet-mail)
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
    // keys to a terminal, a whole chat read, or an agent started past Mission: only then is the session asked what it is (the rest of
    // the guard loads nothing)
    const keys = g.keysAsked(input), chat = g.activityAsked(input), door = g.doorAsked(input);
    if (out === "" && (keys || chat || door)) {
      const [{ loadConfig }, { crewAgent, isLeadAgent }, { besideRunning }] = await Promise.all([import("../server/core/config.ts"), import("../server/core/hooks.ts"), import("../server/daemon-port.ts")]);
      // a lead of the daemon beside this home has its record there (otherHome, while that daemon runs)
      const base = loadConfig(process.env), who = [{ ...base, otherHome: besideRunning(process.env, base.paseoHome) }, process.env.PASEO_AGENT_ID ?? "", process.env.HOME ?? ""] as const;
      // each for itself, as one command may hold two. Keys: a lead's. An agent started past Mission: one that works for a mission. A
      // whole chat read: both, and the project's chat
      const lead = (keys || chat) && isLeadAgent(...who), crew = (chat || door) && crewAgent(...who);
      out = keys && lead ? g.keysDeny() : chat && (lead || crew) ? g.activityDeny() : door && crew ? g.doorDeny() : "";
    }
  }
  else if (event === "prompt") {
    const env = process.env, id = env.PASEO_AGENT_ID ?? "";
    // a session outside Paseo is no lead: nothing more is loaded for it
    if (id !== "") {
      const [{ loadConfig }, hooks, d] = await Promise.all([import("../server/core/config.ts"), import("../server/core/hooks.ts"), import("../server/daemon-port.ts")]);
      const cfg = loadConfig(env);
      if (cfg.mediator === "on") {
        // a lead of Mission's own daemon has its record in that daemon's home, read while that daemon runs (as the mission
        // command reads it: a stopped daemon's old records make no live lead the sole one: codex round 3)
        const other = d.besideRunning(env, cfg.paseoHome);
        const L = hooks.mailLeadIn(cfg, id, other === "" ? [cfg.paseoHome] : [cfg.paseoHome, other]);
        if (L) {
          const { mailForTurn } = await import("../server/mediator.ts");
          // the turn gets the block first, then the ledger says so (at least once: never a note marked and not given). A
          // write that fails (Claude closed its end) gives nothing, so nothing is marked (codex round 1)
          await mailForTurn({ ledgerDir: cfg.ledgerDir, project: L.project, mission: L.mission, give: (text) => new Promise<boolean>((ok) => {
            process.stdout.once("error", () => ok(false));
            process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } }), (e) => ok(e == null));
          }) });
        }
      }
    }
  }
  else if (event === "stop" || event === "session-start") {
    const env = process.env, id = env.PASEO_AGENT_ID ?? "";
    const [{ loadConfig }, hooks] = await Promise.all([import("../server/core/config.ts"), import("../server/core/hooks.ts")]);
    const cfg = loadConfig(env);
    if (event === "stop") {
      // a session outside Paseo is no lead: nothing more is loaded for it
      if (id !== "") {
        // an agent of Mission's own daemon has its record in that daemon's home: the hook reads that home too. The
        // workers of a home count only while its daemon runs: a daemon that stopped leaves records that say "running".
        const d = await import("../server/daemon-port.ts"), { live, own } = d.daemonHomes(env), other = d.otherHomeOf(cfg.paseoHome, live, own);
        out = hooks.stopHook(cfg, id, input, Date.now, { homes: other === "" ? [cfg.paseoHome] : [cfg.paseoHome, other], live: d.running, holdOnly: process.argv.slice(3).includes("--hold-only") });
      }
    }
    else {
      const [{ runCommand }, { besideRunning }] = await Promise.all([import("./run.ts"), import("../server/daemon-port.ts")]);
      // a lead of the daemon beside this home has its record there (otherHome, while that daemon runs)
      out = await hooks.sessionStartHook({ ...cfg, otherHome: besideRunning(env, cfg.paseoHome) }, id, async (argv) => { let stdout = ""; const code = await runCommand(argv, env, (t) => { stdout += t; }, () => {}); return { code, stdout }; });
    }
  }
} catch { out = ""; }
if (out !== "") await new Promise<void>((ok) => { process.stdout.write(out, () => ok()); });
process.exit(0);
