#!/usr/bin/env -S bun --no-env-file
// mission-setup: puts the mission tools of this plugin to work on this machine.
//   mission-setup [--bin-dir <folder>] [--settings <file>] [--checkout <folder>] [--no-launchers] [--no-hooks] [--no-skill] [--replace-bash] [--remove] [--dry-run] [--stop-hook | --no-stop-hook] [--hooks-again]
//   mission-setup --undo [--dry-run]
//   mission-setup --host <name> [--dry-run] [--remove] [--no-hooks] [--hooks-again]
// It writes two launchers, "mission" and "mission-hook", into a folder on your PATH (default ~/.local/bin), and it puts
// the lead hooks that Paseo has no hook for (the guard, the ledger after a compaction, the Stop hook) into the settings of Claude Code
// (default ~/.claude/settings.json), after it made a copy of that file, and into the settings.json of each other Claude account
// that the Paseo configs of this machine name (CLAUDE_CONFIG_DIR). With --settings only that one file changes. What it put
// where is in .claude-hooks.json beside the ledgers: a hook that a person took out later stays out, and is named;
// --hooks-again puts it back. A new account gets its hooks by the next run (mission doctor names it). --undo puts the
// settings files back as they were before the last run that changed one, byte for byte, but for one that was changed since. It writes the mission pointer skill into the
// skill folders of the agents (~/.agents/skills) and of Claude Code (<claudeHome>/skills), with a manifest.
// A file it did not write stays as it is, unless you say --replace-bash: then the bash "mission" is kept under a new
// name and the hooks of the bash tools leave the settings. --remove takes out what it put in. --dry-run only says.
// The Stop hook (the goal loop, the road nudge) goes in on each machine, also where Paseo loads the mission plugin: only
// the hook can hold a turn. There it is written as "stop --hold-only": the plugin sends the road nudge, the hook does not.
// --no-stop-hook leaves it out; --stop-hook is the old word for what is now the rule.
// The launchers name the folder as bin/mission-setup was called (MISSION_SETUP_DIR), so a release link stays a link.
// bun follows links in the path of a script it runs, so "bun <link>/bin/mission-setup.ts" cannot see the link: give it
// with --checkout <link> (it must be the same folder as this one).
// --host <name>: on that host of the config, through a Paseo terminal there (docs/research/mediator-2/far-hold.md): the
// mission command and its two launchers again (no token), and the far hooks (mission-hook stop, session-start) in each
// settings.json of Claude Code there, a copy first. --remove takes the hooks out; --dry-run says it and changes nothing.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../server/core/config.ts";
import { daemonHomes } from "../server/daemon-port.ts";
import { accountSettings, checkoutFor, hookListFile, missionPluginIn, oldClaude, setup, undoHooks } from "./setup-lib.ts";

const args = process.argv.slice(2), known = ["--bin-dir", "--settings", "--checkout", "--no-launchers", "--no-hooks", "--no-skill", "--replace-bash", "--remove", "--dry-run", "--stop-hook", "--no-stop-hook", "--host", "--hooks-again", "--undo"];
const USE = "use: mission-setup [--bin-dir <folder>] [--settings <file>] [--checkout <folder>] [--no-launchers] [--no-hooks] [--no-skill] [--replace-bash] [--remove] [--dry-run] [--stop-hook | --no-stop-hook] [--hooks-again]\n     mission-setup --undo [--dry-run]\n     mission-setup --host <name> [--dry-run] [--remove] [--no-hooks] [--hooks-again]";
const value = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const odd = args.find((a, i) => !known.includes(a) && !["--bin-dir", "--settings", "--checkout", "--host"].includes(args[i - 1] ?? ""));
const noValue = (n: string): boolean => args.includes(n) && (value(n) === undefined || value(n)!.startsWith("--"));
if (odd !== undefined || noValue("--bin-dir") || noValue("--settings") || noValue("--checkout") || noValue("--host")) {
  console.error(`mission-setup: ${odd !== undefined ? `unknown: ${odd}` : "a folder, a file or a host is missing"}\n${USE}`);
  process.exit(2);
}
const host = value("--host");
if (host !== undefined) {
  const not = args.find((a) => !["--host", host, "--dry-run", "--remove", "--no-hooks", "--hooks-again"].includes(a));
  if (not !== undefined || (args.includes("--remove") && args.includes("--no-hooks"))) {
    console.error(`mission-setup: ${not !== undefined ? `--host does not go with ${not}` : "--remove takes the hooks out: it does not go with --no-hooks"}\n${USE}`);
    process.exit(2);
  }
  let code = 1;
  try {
    const cfg = loadConfig(process.env);
    const [{ senderTerm }, { knownHosts }, { findHost }, { readLeadState }, { hostSetup }] = await Promise.all([
      import("../server/host-sender.ts"), import("../server/host-start.ts"), import("../server/host-list.ts"), import("../server/lead-mcp.ts"), import("../server/lead-shim.ts")]);
    const h = findHost(knownHosts(cfg.ledgerDir, configPath(process.env)), host, readLeadState(cfg.ledgerDir)?.paseo !== undefined);
    const t = await senderTerm(cfg as never, process.env)(h.serverId);
    try {
      const r = await hostSetup(t.run, { dryRun: args.includes("--dry-run"), remove: args.includes("--remove"), hooks: !args.includes("--no-hooks"), hooksAgain: args.includes("--hooks-again") });
      for (const l of r.lines) console.log(`host ${h.name}: ${l}`);
      code = r.code;
    } finally { await t.close(); }
  } catch (e) { console.error(`mission-setup: --host ${host}: ${(e as Error).message}`); }
  process.exit(code);
}
if (args.includes("--undo")) {
  const not = args.find((a) => a !== "--undo" && a !== "--dry-run");
  if (not !== undefined) { console.error(`mission-setup: --undo does not go with ${not}\n${USE}`); process.exit(2); }
  let code = 1;
  try {
    const r = undoHooks(hookListFile(loadConfig(process.env).ledgerDir), args.includes("--dry-run"));
    for (const l of r.lines) console.log(l);
    code = r.code;
  } catch (e) { console.error(`mission-setup: --undo: ${(e as Error).message}`); }
  process.exit(code);
}
let code = 1;
try {
  const cfg = loadConfig(process.env), checkout = checkoutFor(resolve(dirname(fileURLToPath(import.meta.url)), ".."), value("--checkout") !== undefined ? resolve(value("--checkout")!) : process.env.MISSION_SETUP_DIR ? resolve(process.env.MISSION_SETUP_DIR, "..") : undefined);
  if (value("--checkout") !== undefined && checkout !== resolve(value("--checkout")!)) throw new Error(`--checkout ${value("--checkout")} is not this checkout (${checkout})`);
  const stop = args.includes("--stop-hook") || !args.includes("--no-stop-hook"), plugin = missionPluginIn(cfg.paseoHome, checkout);
  const settings = value("--settings"), hooks = !args.includes("--no-hooks"), all = hooks && settings === undefined;
  let accounts: string[] = [], unread = "";
  if (all) {
    const { live, own } = daemonHomes(process.env);
    try { accounts = accountSettings([cfg.paseoHome, live, own], cfg.claudeHome, cfg.home); } catch (e) { unread = `NOT changed: the hooks of the other Claude accounts (${(e as Error).message})`; }
  }
  // what a later run needs to say again: where the launchers are, and what was left out
  const again = [join(checkout, "bin", "mission-setup"), "--no-launchers", ...(value("--bin-dir") === undefined ? [] : ["--bin-dir", resolve(value("--bin-dir")!)]), ...["--no-stop-hook", "--no-skill"].filter((a) => args.includes(a))].map((w) => (/^[\w./:@%+=-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`)).join(" ");
  const r = setup({
    list: hookListFile(cfg.ledgerDir), again, ...(all ? { accounts } : {}), hooksAgain: args.includes("--hooks-again"),
    checkout, bun: typeof Bun !== "undefined" ? process.execPath : undefined, binDir: resolve(value("--bin-dir") ?? join(cfg.home, ".local", "bin")), settings: resolve(settings ?? join(cfg.claudeHome, "settings.json")),
    launchers: !args.includes("--no-launchers"), hooks,
    skillDirs: args.includes("--no-skill") ? [] : [join(cfg.home, ".agents", "skills"), join(cfg.claudeHome, "skills")], replaceBash: args.includes("--replace-bash"), remove: args.includes("--remove"), dryRun: args.includes("--dry-run"), stop, holdOnly: plugin,
  });
  if (!args.includes("--no-hooks") && !args.includes("--remove")) console.log(stop
    ? (plugin ? `the Stop hook (goal loop) is in; the mission plugin of Paseo in ${cfg.paseoHome} sends the road nudge` : "the Stop hook (goal loop, road nudge) is in")
    : `no Stop hook (--no-stop-hook): no goal loop on this machine${plugin ? "; the mission plugin of Paseo sends the road nudge" : `, and no road nudge: no Paseo plugin of mission in ${cfg.paseoHome}`}`);
  for (const l of r.lines) console.log(l);
  if (unread !== "") console.log(unread);
  if (all && !args.includes("--remove")) { const old = oldClaude(spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 10_000 }).stdout ?? ""); if (old !== "") console.log(old); }
  if (!args.includes("--no-launchers") && !args.includes("--remove")) console.log(`the launchers run the bin in ${checkout}`);
  if (!existsSync(configPath(process.env))) console.log(`no config file yet: write ${configPath(process.env)} (the README shows one)`);
  code = unread !== "" ? 1 : r.code;
} catch (e) { console.error(`mission-setup: ${(e as Error).message}`); }
process.exit(code);
