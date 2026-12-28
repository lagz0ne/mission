// The compiled command carries its revision. The source launcher loads this
// module only for the role read. An archive without .git gets its SHA at build.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

declare const MISSION_BUILD_SHA: string;
const embedded = typeof MISSION_BUILD_SHA === "undefined" ? undefined : MISSION_BUILD_SHA;
const root = join(import.meta.dir, "..");
const git = embedded === undefined && existsSync(join(root, ".git"))
  ? spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }) : undefined;
export const commandSha = embedded ?? (git?.status === 0 ? git.stdout.trim() : "");
