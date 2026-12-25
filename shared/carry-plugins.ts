// What Mission's home keeps of the live Paseo's plugins when a start carries its config (cmds/daemon.ts): their settings, which the app
// changes in the running daemon, and the folder each plugin runs from. Pure: the files are read and written there.
import { createHash } from "node:crypto";

import { isObj } from "./carry-accounts.ts";

/** .carried-plugin-settings: for each settings file (its path under plugin-settings) that a start copied and that nobody changed here
 *  since, the prints of what was copied. Two prints: a start was cut between this record and the file, so the file is one of the two. */
export interface Copied { salt: string; files: Record<string, string[]> }
/** The print of a file's bytes; the salt is kept beside it, so that nobody finds a short value by its hash. */
export const printOf = (salt: string, bytes: Uint8Array): string => createHash("sha256").update(salt).update(bytes).digest("hex");
export const copiedText = (x: Copied): string => `${JSON.stringify({ version: 1, ...x })}\n`;
/** What that text says. One that is not there or does not read says nothing: then every file in this home is its own. */
export function copiedOf(raw: string): Copied {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { v = null; }
  const files: Record<string, string[]> = Object.create(null), known = isObj(v) && v.version === 1 && typeof v.salt === "string" && isObj(v.files) ? { salt: v.salt, files: v.files } : null;
  if (known === null) return { salt: crypto.randomUUID(), files };
  for (const [f, p] of Object.entries(known.files)) {
    // a path that leaves the folder is not one that a start wrote
    if (f !== "" && !f.split("/").some((n) => n === "" || n === "." || n === "..") && Array.isArray(p) && p.every((x) => typeof x === "string")) files[f] = p;
  }
  return { salt: known.salt, files };
}
/** A file that Paseo is writing (plugins/settings persist): it is renamed in a moment, or is what a crash left. */
export const HALF = /\.json\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;

/** The folder of an install: Paseo names it <home>/plugins/<id>/<uuid>, with 12 signs of the commit before it in an old one, and an update
 *  of the plugin makes a new one and removes this one (plugins/managed-source.js place, removeVersion). */
const INSTALL = /^([0-9a-f]{12}-)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Where a plugin of the live home runs from: the parts of its path under that home's plugins folder. install: its id and the folder of the
 *  install; rest: the plugin in it. Null for a path that is not in such a folder (a checkout of the human's). */
export function installOf(under: string): { install: string; rest: string } | null {
  const [id = "", version = "", ...rest] = under.split("/");
  return id === "" || id === "." || id === ".." || !INSTALL.test(version) || rest.includes("..") ? null : { install: `${id}/${version}`, rest: rest.join("/") };
}
