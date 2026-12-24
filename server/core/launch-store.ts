import { closeSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LaunchStore } from "../../shared/home-launch.ts";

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
    const fd = openSync(path, "wx", 0o600);
    try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    const parent = openSync(dirname(path), "r");
    try { fsyncSync(parent); } finally { closeSync(parent); }
  },
  remove: unlinkSync,
};
