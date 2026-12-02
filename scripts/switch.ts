#!/usr/bin/env bun
// switch: puts the compiled mission bin in place of the bash CLI, or the bash CLI back. One command each way.
//   bun scripts/switch.ts to [<bin>]   the bin (default dist/mission) becomes <dir>/mission; the bash file is kept as
//                                      <dir>/mission.bash (only the first time: a bash file is never overwritten)
//   bun scripts/switch.ts back         <dir>/mission.bash becomes <dir>/mission again
//   bun scripts/switch.ts which        says which of the two <dir>/mission is now
// <dir> is MISSION_BIN_DIR, or ~/.local/bin. Each change is a copy, then a rename: a call of mission that runs at that
// moment gets the old file or the new one, never half of one. The way back without this script:
//   cp <dir>/mission.bash <dir>/mission.tmp && mv <dir>/mission.tmp <dir>/mission
import { chmodSync, copyFileSync, existsSync, openSync, readSync, closeSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const [what = "", arg] = process.argv.slice(2);
const dir = process.env.MISSION_BIN_DIR || join(homedir(), ".local", "bin"), live = join(dir, "mission"), kept = join(dir, "mission.bash");
// a bash file starts with "#!" and names bash; the compiled bin is an ELF file
const kind = (f: string): "bash" | "bin" | "none" | "other" => {
  if (!existsSync(f)) return "none";
  const fd = openSync(f, "r"), b = Buffer.alloc(64), n = readSync(fd, b, 0, 64, 0);
  closeSync(fd);
  const head = b.subarray(0, n);
  if (head[0] === 0x7f && head.subarray(1, 4).toString() === "ELF") return "bin";
  return head.toString().startsWith("#!") && head.toString().split("\n")[0]?.includes("bash") ? "bash" : "other";
};
const put = (from: string): void => { copyFileSync(from, live + ".tmp"); chmodSync(live + ".tmp", 0o755); renameSync(live + ".tmp", live); };
const fail = (m: string): never => { console.error(`switch: ${m}`); process.exit(1); };

if (what === "to") {
  const bin = resolve(arg ?? join(import.meta.dir, "..", "dist", "mission"));
  if (kind(bin) !== "bin") fail(`${bin} is no compiled mission bin (bun run build makes dist/mission)`);
  const now = kind(live);
  if (now === "bash") { if (kind(kept) === "none") copyFileSync(live, kept); else if (kind(kept) !== "bash") fail(`${kept} is there and is no bash file`); }
  else if (now !== "bin") fail(`${live} is ${now}: neither the bash CLI nor a mission bin`);
  if (kind(kept) !== "bash") fail(`no bash CLI kept at ${kept}: no way back, so no switch`);
  put(bin);
  console.log(`${live} is now the bin ${bin}\nthe bash CLI is kept at ${kept}\nway back: bun ${join(import.meta.dir, "switch.ts")} back`);
} else if (what === "back") {
  if (kind(kept) !== "bash") fail(`no bash CLI at ${kept}`);
  put(kept);
  console.log(`${live} is the bash CLI again (from ${kept})`);
} else if (what === "which") {
  console.log(`${live}: ${kind(live)}`);
} else fail("use: bun scripts/switch.ts to [<bin>] | back | which");
