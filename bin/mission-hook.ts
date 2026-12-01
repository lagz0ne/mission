#!/usr/bin/env bun
// mission-hook: the lead hooks of Claude Code, on the core of the mission tools. Claude gives the event as JSON on stdin.
//   mission-hook guard          PreToolUse of Bash: no lead is made by hand
//   mission-hook session-start  SessionStart after a compaction: a lead gets its road, its ledger and its rules again
//   mission-hook stop           Stop: a WAITING report with no road goes back to the lead, once
// A hook never stops a session by a fault of its own: each error ends with exit 0 and no output.
export {};  // a module, so it may wait at the top

const event = process.argv[2] ?? "";
let out = "";
try {
  let input = "";
  // Bun reads stdin in one call; the stream of node costs it three times the whole guard
  if (event === "guard" || event === "stop") input = typeof Bun !== "undefined" ? await Bun.stdin.text() : (await import("node:fs")).readFileSync(0, "utf8");
  // the guard runs before each shell command of each session: it loads one small file and nothing else
  if (event === "guard") out = (await import("../server/core/guard.ts")).guardHook(input);
  else if (event === "stop" || event === "session-start") {
    const env = process.env, id = env.PASEO_AGENT_ID ?? "";
    const [{ loadConfig }, hooks] = await Promise.all([import("../server/core/config.ts"), import("../server/core/hooks.ts")]);
    const cfg = loadConfig(env);
    if (event === "stop") out = hooks.stopHook(cfg, id, input);
    else {
      const { runCommand } = await import("./run.ts");
      out = await hooks.sessionStartHook(cfg, id, async (argv) => { let stdout = ""; const code = await runCommand(argv, env, (t) => { stdout += t; }, () => {}); return { code, stdout }; });
    }
  }
} catch { out = ""; }
if (out !== "") await new Promise<void>((ok) => { process.stdout.write(out, () => ok()); });
process.exit(0);
