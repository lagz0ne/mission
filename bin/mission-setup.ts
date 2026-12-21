#!/usr/bin/env bun
// mission-setup: puts the mission tools of this plugin to work on this machine.
//   mission-setup [--bin-dir <folder>] [--settings <file>] [--checkout <folder>] [--no-launchers] [--no-hooks] [--no-skill] [--replace-bash] [--remove] [--dry-run] [--stop-hook | --no-stop-hook]
// It writes two launchers, "mission" and "mission-hook", into a folder on your PATH (default ~/.local/bin), and it puts
// the lead hooks that Paseo has no hook for (the guard, the ledger after a compaction, the Stop hook) into the settings of Claude Code
// (default ~/.claude/settings.json), after it made a copy of that file. It writes the mission pointer skill into the
// skill folders of the agents (~/.agents/skills) and of Claude Code (<claudeHome>/skills), with a manifest.
// A file it did not write stays as it is, unless you say --replace-bash: then the bash "mission" is kept under a new
// name and the hooks of the bash tools leave the settings. --remove takes out what it put in. --dry-run only says.
// The Stop hook (the goal loop, the road nudge) goes in on each machine, also where Paseo loads the mission plugin: only
// the hook can hold a turn. There it is written as "stop --hold-only": the plugin sends the road nudge, the hook does not.
// --no-stop-hook leaves it out; --stop-hook is the old word for what is now the rule.
// The launchers name the folder as bin/mission-setup was called (MISSION_SETUP_DIR), so a release link stays a link.
// bun follows links in the path of a script it runs, so "bun <link>/bin/mission-setup.ts" cannot see the link: give it
// with --checkout <link> (it must be the same folder as this one).
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../server/core/config.ts";
import { checkoutFor, missionPluginIn, setup } from "./setup-lib.ts";

const args = process.argv.slice(2), known = ["--bin-dir", "--settings", "--checkout", "--no-launchers", "--no-hooks", "--no-skill", "--replace-bash", "--remove", "--dry-run", "--stop-hook", "--no-stop-hook"];
const value = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const odd = args.find((a, i) => !known.includes(a) && !["--bin-dir", "--settings", "--checkout"].includes(args[i - 1] ?? ""));
const noValue = (n: string): boolean => args.includes(n) && (value(n) === undefined || value(n)!.startsWith("--"));
if (odd !== undefined || noValue("--bin-dir") || noValue("--settings") || noValue("--checkout")) {
  console.error(`mission-setup: ${odd !== undefined ? `unknown: ${odd}` : "a folder or a file is missing"}\nuse: mission-setup [--bin-dir <folder>] [--settings <file>] [--checkout <folder>] [--no-launchers] [--no-hooks] [--no-skill] [--replace-bash] [--remove] [--dry-run] [--stop-hook | --no-stop-hook]`);
  process.exit(2);
}
let code = 1;
try {
  const cfg = loadConfig(process.env), checkout = checkoutFor(resolve(dirname(fileURLToPath(import.meta.url)), ".."), value("--checkout") !== undefined ? resolve(value("--checkout")!) : process.env.MISSION_SETUP_DIR ? resolve(process.env.MISSION_SETUP_DIR, "..") : undefined);
  if (value("--checkout") !== undefined && checkout !== resolve(value("--checkout")!)) throw new Error(`--checkout ${value("--checkout")} is not this checkout (${checkout})`);
  const stop = args.includes("--stop-hook") || !args.includes("--no-stop-hook"), plugin = missionPluginIn(cfg.paseoHome, checkout);
  const r = setup({
    checkout, bun: typeof Bun !== "undefined" ? process.execPath : undefined, binDir: resolve(value("--bin-dir") ?? join(cfg.home, ".local", "bin")), settings: resolve(value("--settings") ?? join(cfg.claudeHome, "settings.json")),
    launchers: !args.includes("--no-launchers"), hooks: !args.includes("--no-hooks"),
    skillDirs: args.includes("--no-skill") ? [] : [join(cfg.home, ".agents", "skills"), join(cfg.claudeHome, "skills")], replaceBash: args.includes("--replace-bash"), remove: args.includes("--remove"), dryRun: args.includes("--dry-run"), stop, holdOnly: plugin,
  });
  if (!args.includes("--no-hooks") && !args.includes("--remove")) console.log(stop
    ? (plugin ? `the Stop hook (goal loop) is in; the mission plugin of Paseo in ${cfg.paseoHome} sends the road nudge` : "the Stop hook (goal loop, road nudge) is in")
    : `no Stop hook (--no-stop-hook): no goal loop on this machine${plugin ? "; the mission plugin of Paseo sends the road nudge" : `, and no road nudge: no Paseo plugin of mission in ${cfg.paseoHome}`}`);
  for (const l of r.lines) console.log(l);
  if (!args.includes("--no-launchers") && !args.includes("--remove")) console.log(`the launchers run the bin in ${checkout}`);
  if (!existsSync(configPath(process.env))) console.log(`no config file yet: write ${configPath(process.env)} (the README shows one)`);
  code = r.code;
} catch (e) { console.error(`mission-setup: ${(e as Error).message}`); }
process.exit(code);
