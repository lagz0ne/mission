#!/usr/bin/env bun
// stamp: writes server/stamp.ts, the mark of the core code. The running plugin and the bin compare their marks: the
// bin passes a command to the plugin only when both run the same core. A test fails when the mark is old.
//   bun scripts/stamp.ts          writes the mark
//   bun scripts/stamp.ts --check  exit 1 when the mark is old
import "./build-lock.ts";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
export const STAMP_FILE = join(ROOT, "server", "stamp.ts");
/** The files of shared/ that the two cores run: what server/core and src/mission import from there, and what those import in turn. */
export function sharedOf(root = ROOT): string[] {
  const found = new Set<string>(), left = ["server/core", "src/mission"].flatMap((d) => readdirSync(join(root, d)).filter((n) => n.endsWith(".ts")).map((n) => `${d}/${n}`));
  for (let f = left.pop(); f !== undefined; f = left.pop())
    for (const m of readFileSync(join(root, f), "utf8").matchAll(/(?:from|import)\s*\(?\s*(["'])(\.[^"']+\.ts)\1/g)) {
      const to = relative(root, join(root, dirname(f), m[2]!));
      if (to.startsWith("shared/") && !found.has(to)) { found.add(to); left.push(to); }
    }
  return [...found].sort();
}
/** The mark of the core as it is on disk: a hash of each file of server/core, by name, and of the code it shares with the
 *  other core (server/names-file.ts: the names step, rename). */
export function stampOf(root = ROOT): string {
  const h = createHash("sha256"), add = (name: string, file: string): void => { h.update(name + "\0").update(readFileSync(join(root, file))).update("\0"); };
  for (const f of readdirSync(join(root, "server", "core")).filter((n) => n.endsWith(".ts")).sort()) add(f, `server/core/${f}`);
  for (const f of ["server/names-file.ts", ...sharedOf(root)]) add(f, f);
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
