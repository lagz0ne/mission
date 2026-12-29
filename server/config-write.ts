import { randomUUID } from "node:crypto";
import { chmodSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

import { configLock } from "../shared/config-lock.ts";
import { flock } from "./core/lock.ts";

/** The watch edits an existing file only. Hold the same lock as page.config.put across comparison and rename. */
export async function writeWatchedConfig(file: string, was: string, text: string): Promise<void> {
  const real = realpathSync(file);
  const release = await flock(configLock(real), 20, () => { throw new Error("the config file is busy"); });
  try {
    if (realpathSync(file) !== real || readFileSync(real, "utf8") !== was) throw new Error("the config file changed during the look");
    const temp = real + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
      chmodSync(temp, statSync(real).mode & 0o777);
      renameSync(temp, real);
    } finally { rmSync(temp, { force: true }); }
  } finally { await release(); }
}
