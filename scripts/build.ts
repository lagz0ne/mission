#!/usr/bin/env bun
// build: the mission command and its controller as one binary, dist/mission.
//   bun run build                 machine code (Bun's --aot)
//   bun run build --bytecode      the way back: the build line as it was before AOT; both print and write the same
//   bun run build --out <file>    another file than dist/mission
// It builds with the Bun of "packageManager" in package.json and refuses another one: two Buns on one machine made two
// kinds of binary (1.4.4 and 1.5.0) that nobody could tell apart.
// A binary never reads .env of the folder it starts in: a project's .env could say who calls (PASEO_AGENT_ID), where the ledger
// is (MISSION_*) or which way the network goes. A check that needs its project's .env reads it itself. The AOT one never reads
// bunfig.toml there: a "preload" of a project would stop the command.
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { commandSha } from "../cmds/revision.ts";
import pkg from "../package.json";

const args = process.argv.slice(2), root = join(import.meta.dir, ".."), at = args.indexOf("--out");
const want = pkg.packageManager.replace(/^bun@/, "");
if (Bun.version !== want) {
  console.error(`build: this is Bun ${Bun.version}; package.json pins ${want}. Run it with that one: <bun ${want}> scripts/build.ts`);
  process.exit(1);
}
// the commit of the tag bun-v1.5.0: a canary can say 1.5.0 too. Change it with "packageManager"
const RELEASED = "9749a871ac9f4fec0bc51eea60116890314e5e37";
if (Bun.revision !== RELEASED) {
  console.error(`build: this Bun ${Bun.version} is build ${Bun.revision.slice(0, 9)}, not the released ${want} (${RELEASED.slice(0, 9)}): a canary? Install the release`);
  process.exit(1);
}
const out = resolve(at === -1 ? join(root, "dist", "mission") : args[at + 1] ?? "");
const known = ["--bytecode", ...(at === -1 ? [] : ["--out", args[at + 1] ?? ""])], odd = args.filter((a) => !known.includes(a));
if (odd.length > 0 || (at !== -1 && !args[at + 1])) { console.error("build: bun scripts/build.ts [--bytecode] [--out <file>]"); process.exit(1); }
mkdirSync(dirname(out), { recursive: true });
const kind = args.includes("--bytecode") ? "--bytecode" : "--aot", more = ["--no-compile-autoload-dotenv", ...(kind === "--aot" ? ["--no-compile-autoload-bunfig"] : [])];
const revision = commandSha() || process.env.MISSION_BUILD_SHA || "";
const sha = /^[0-9a-f]{40}$/.test(revision) ? revision : "";
const r = spawnSync(process.execPath, ["build", "--compile", kind, ...more, "--define", `MISSION_BUILD_SHA=${JSON.stringify(sha)}`, "--format", "esm", "--minify", join(root, "cmds", "mission.ts"), "--outfile", out], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (r.status !== 0) { console.error(r.stdout + r.stderr); process.exit(r.status || 1); }
console.log(`${out}: ${kind.slice(2)}, Bun ${Bun.version}, ${Math.round(statSync(out).size / 1e6)} MB`);
