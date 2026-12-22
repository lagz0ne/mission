// Paseo 0.22.3 refuses to install a plugin whose client bundle reaches a server-only module, and it counts
// type-only imports too (12-22: client/inspect.ts imported a type from server/inspect.ts). This walks every
// relative import from client/ (through shared/ and anything else it reaches) and fails on any file in server/.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const server = join(root, "server");
const specs = /(?:import|export)\s[^"';]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;
const asFile = (base: string) =>
  [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((f) => existsSync(f) && statSync(f).isFile());
const importsOf = (file: string, text: string) =>
  [...text.matchAll(specs)].map((m) => m[1] ?? m[2] ?? m[3] ?? "").filter((s) => s.startsWith("."))
    .map((s) => ({ spec: s, to: asFile(resolve(dirname(file), s)) ?? resolve(dirname(file), s) }));

// every file client/ reaches, with the path of imports that led there
const reach = (starts: string[]) => {
  const seen = new Map<string, string[]>();
  const todo = starts.map((f) => ({ file: f, path: [relative(root, f)] }));
  for (let next = todo.shift(); next; next = todo.shift()) {
    if (seen.has(next.file)) continue;
    seen.set(next.file, next.path);
    if (next.file.startsWith(server + "/") || !existsSync(next.file)) continue;
    for (const one of importsOf(next.file, readFileSync(next.file, "utf8"))) todo.push({ file: one.to, path: [...next.path, relative(root, one.to)] });
  }
  return seen;
};
const clientFiles = readdirSync(join(root, "client"), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => join(root, "client", f));

describe("client bundle", () => {
  test("the import scan sees type imports, dynamic imports and re-exports", () => {
    const seen = importsOf(join(root, "client", "x.ts"), [
      'import type { A } from "../server/a.ts";',
      "import {\n  type B,\n  c,\n} from '../shared/contracts.ts';",
      'export { d } from "./order.ts";',
      'const e = await import("../server/e.ts");',
      'import "./side.ts";',
      'import { z } from "zod";',
    ].join("\n")).map((i) => i.spec);
    expect(seen).toEqual(["../server/a.ts", "../shared/contracts.ts", "./order.ts", "../server/e.ts", "./side.ts"]);
  });
  test("no file in client/ reaches server/, even by a type import", () => {
    expect(clientFiles.length).toBeGreaterThan(0);
    const bad = [...reach(clientFiles)].filter(([file]) => file.startsWith(server + "/")).map(([, path]) => path.join(" -> "));
    expect(bad).toEqual([]);
  });
});
