#!/usr/bin/env -S bun --no-env-file
// mission: the command line of the mission tools. It runs the same core as the plugin (see run.ts).
import { quit } from "../server/quit.ts";
import { runCommand } from "./run.ts";

// Cloudflare uses the installed command's local caller checks and never goes to the plugin.
if (process.argv[2] === "cloudflare") await import("../cmds/mission.ts");
else await quit(await runCommand(process.argv.slice(2), process.env, (t) => { process.stdout.write(t); }, (t) => { process.stderr.write(t); }));
