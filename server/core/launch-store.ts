import { closeSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LaunchStore } from "../../shared/home-launch.ts";

const flushed = (path: string, text: string, flag: "wx" | "w") => {
  const fd = openSync(path, flag, 0o600);
  try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
};
const flushDir = (path: string) => {
  const parent = openSync(dirname(path), "r");
  try { fsyncSync(parent); } finally { closeSync(parent); }
};

export const launchStore: LaunchStore = {
  read(path) {
    try { return readFileSync(path, "utf8"); }
    catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
      throw e;
    }
  },
  create(path, text) {
    // Never overwrite an outstanding attempt. Flush the record and directory
    // entry before dispatch. An interrupted or malformed record blocks retries.
    flushed(path, text, "wx");
    flushDir(path);
  },
  // Only under the mission lock, so a .tmp a crash left is nobody's.
  replace(path, text) {
    flushed(path + ".tmp", text, "w");
    renameSync(path + ".tmp", path);
    flushDir(path);
  },
  remove: unlinkSync,
  time(path) {
    try { return statSync(path).mtimeMs; }
    catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
      throw e;
    }
  },
};
