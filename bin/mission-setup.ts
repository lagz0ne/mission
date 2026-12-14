#!/usr/bin/env bun
// mission-setup: puts the mission tools of this plugin to work on this machine.
//   mission-setup [--bin-dir <folder>] [--settings <file>] [--no-launchers] [--no-hooks] [--no-skill] [--replace-bash] [--remove] [--dry-run]
// It writes two launchers, "mission" and "mission-hook", into a folder on your PATH (default ~/.local/bin), and it puts
// the lead hooks that Paseo has no hook for (the guard, the ledger after a compaction) into the settings of Claude Code
// (default ~/.claude/settings.json), after it made a copy of that file. It writes the mission pointer skill into the
// skill folders of the agents (~/.agents/skills) and of Claude Code (<claudeHome>/skills), with a manifest.
// A file it did not write stays as it is, unless you say --replace-bash: then the bash "mission" is kept under a new
// name and the hooks of the bash tools leave the settings. --remove takes out what it put in. --dry-run only says.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../server/core/config.ts";
import { setup } from "./setup-lib.ts";

const args = process.argv.slice(2), known = ["--bin-dir", "--settings", "--no-launchers", "--no-hooks", "--no-skill", "--replace-bash", "--remove", "--dry-run"];
const value = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const odd = args.find((a, i) => !known.includes(a) && !["--bin-dir", "--settings"].includes(args[i - 1] ?? ""));
const noValue = (n: string): boolean => args.includes(n) && (value(n) === undefined || value(n)!.startsWith("--"));
if (odd !== undefined || noValue("--bin-dir") || noValue("--settings")) {
  console.error(`mission-setup: ${odd !== undefined ? `unknown: ${odd}` : "a folder or a file is missing"}\nuse: mission-setup [--bin-dir <folder>] [--settings <file>] [--no-launchers] [--no-hooks] [--no-skill] [--replace-bash] [--remove] [--dry-run]`);
  process.exit(2);
}
let code = 1;
try {
  const cfg = loadConfig(process.env), checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const r = setup({
    checkout, bun: typeof Bun !== "undefined" ? process.execPath : undefined, binDir: resolve(value("--bin-dir") ?? join(cfg.home, ".local", "bin")), settings: resolve(value("--settings") ?? join(cfg.claudeHome, "settings.json")),
    launchers: !args.includes("--no-launchers"), hooks: !args.includes("--no-hooks"),
    skillDirs: args.includes("--no-skill") ? [] : [join(cfg.home, ".agents", "skills"), join(cfg.claudeHome, "skills")], replaceBash: args.includes("--replace-bash"), remove: args.includes("--remove"), dryRun: args.includes("--dry-run"),
  });
  for (const l of r.lines) console.log(l);
  if (!existsSync(configPath(process.env))) console.log(`no config file yet: write ${configPath(process.env)} (the README shows one)`);
  code = r.code;
} catch (e) { console.error(`mission-setup: ${(e as Error).message}`); }
process.exit(code);
