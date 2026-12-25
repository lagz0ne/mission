#!/usr/bin/env bun
// stamp: writes server/stamp.ts, the mark of the core code. The running plugin and the bin compare their marks: the
// bin passes a command to the plugin only when both run the same core. A test fails when the mark is old.
//   bun scripts/stamp.ts          writes the mark
//   bun scripts/stamp.ts --check  exit 1 when the mark is old
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
export const STAMP_FILE = join(ROOT, "server", "stamp.ts");
/** The mark of the core as it is on disk: a hash of each file of server/core, by name, and of the code it shares with the
 *  other core (shared/names.ts: the names step, rename). */
export function stampOf(root = ROOT): string {
  const dir = join(root, "server", "core"), h = createHash("sha256");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts")).sort()) h.update(f + "\0").update(readFileSync(join(dir, f))).update("\0");
  h.update("shared/names.ts\0").update(readFileSync(join(root, "shared", "names.ts"))).update("\0");
  h.update("server/names-file.ts\0").update(readFileSync(join(root, "server", "names-file.ts"))).update("\0");
  h.update("shared/provider-mode.ts\0").update(readFileSync(join(root, "shared", "provider-mode.ts"))).update("\0");
  h.update("shared/rotation-strategy.ts\0").update(readFileSync(join(root, "shared", "rotation-strategy.ts"))).update("\0");
  h.update("shared/doer-slots.ts\0").update(readFileSync(join(root, "shared", "doer-slots.ts"))).update("\0");
  h.update("shared/doer-brief.ts\0").update(readFileSync(join(root, "shared", "doer-brief.ts"))).update("\0");
  h.update("shared/project-chat.ts\0").update(readFileSync(join(root, "shared", "project-chat.ts"))).update("\0");
  h.update("shared/manager-send.ts\0").update(readFileSync(join(root, "shared", "manager-send.ts"))).update("\0");
  h.update("shared/review.ts\0").update(readFileSync(join(root, "shared", "review.ts"))).update("\0");
  h.update("shared/home-launch.ts\0").update(readFileSync(join(root, "shared", "home-launch.ts"))).update("\0");
  h.update("shared/far-lead.ts\0").update(readFileSync(join(root, "shared", "far-lead.ts"))).update("\0");
  h.update("shared/first-doer.ts\0").update(readFileSync(join(root, "shared", "first-doer.ts"))).update("\0");
  h.update("shared/crew.ts\0").update(readFileSync(join(root, "shared", "crew.ts"))).update("\0");
  h.update("shared/questions.ts\0").update(readFileSync(join(root, "shared", "questions.ts"))).update("\0");
  return h.digest("hex").slice(0, 16);
}
export const stampText = (stamp: string): string => `// The mark of the core code. Written by scripts/stamp.ts; do not change it by hand.\nexport const STAMP = "${stamp}";\n`;

if (import.meta.main) {
  const want = stampText(stampOf());
  let have = "";
  try { have = readFileSync(STAMP_FILE, "utf8"); } catch { /* no mark yet */ }
  if (process.argv.includes("--check")) { if (have !== want) { console.error("the mark of the core is old. Run: bun scripts/stamp.ts"); process.exit(1); } }
  else if (have !== want) { writeFileSync(STAMP_FILE, want); console.log("server/stamp.ts written"); }
}
