// A binary carries its build revision even in another repo. Only the source launcher
// looks in its own checkout. A source archive has no .git and takes its SHA at build.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

declare const MISSION_BUILD_SHA: string;
export function commandSha(): string {
  if (typeof MISSION_BUILD_SHA !== "undefined") return MISSION_BUILD_SHA;
  const root = join(import.meta.dir, "..");
  if (!existsSync(join(root, ".git"))) return "";
  const r = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}
