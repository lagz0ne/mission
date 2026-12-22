// Paseo 0.22.3 refuses to install a plugin whose client bundle reaches a server-only module, and it counts
// type-only imports too (12-22: client/inspect.ts imported a type from server/inspect.ts). This walks every
// relative import from the client entry (index.client.tsx) and client/, through shared/ and anything else it
// reaches, and fails on any file in server/ or any relative import it cannot resolve.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dir, "..");
const server = join(root, "server");
const inServer = (file: string) => {
  const to = relative(server, file);
  return to !== "" && to !== ".." && !to.startsWith(".." + sep) && !isAbsolute(to);
};
const isFile = (f: string) => existsSync(f) && statSync(f).isFile();
// how the bundler finds a relative import: as written, a .js/.jsx name for its .ts/.tsx source, no extension, a folder
const asFile = (base: string) => {
  const stem = base.replace(/\.(c|m)?jsx?$/, "");
  const tries = [base, `${stem}.ts`, `${stem}.tsx`, ...[".ts", ".tsx", ".js", ".jsx"].map((x) => base + x), ...["index.ts", "index.tsx", "index.js", "index.jsx"].map((i) => join(base, i))];
  return tries.find(isFile);
};
// TypeScript's own parser (JSX aware): static, type-only, re-exports, side-effect, import x = require(), import()
const kinds: Record<string, ts.ScriptKind> = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".js": ts.ScriptKind.JS };
const importsOf = (text: string, name = "x.tsx") => {
  const found: string[] = [];
  const named = (n: ts.Node | undefined) => n && ts.isStringLiteralLike(n) && found.push(n.text);
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) named(n.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) named(n.moduleReference.expression);
    else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) named(n.arguments[0]);
    else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) named(n.argument.literal);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, kinds[extname(name)] ?? ts.ScriptKind.TS));
  return found.filter((s) => s.startsWith("."));
};

// every file the client entry reaches, with the chain of imports that led there; unresolved imports apart
const reach = (starts: string[]) => {
  const seen = new Map<string, string[]>();
  const lost: string[] = [];
  const todo = starts.map((f) => ({ file: f, path: [relative(root, f)] }));
  for (let next = todo.shift(); next; next = todo.shift()) {
    if (seen.has(next.file)) continue;
    seen.set(next.file, next.path);
    if (inServer(next.file)) continue;
    for (const spec of importsOf(readFileSync(next.file, "utf8"), next.file)) {
      const to = asFile(resolve(dirname(next.file), spec));
      if (to) todo.push({ file: to, path: [...next.path, relative(root, to)] });
      else lost.push(`${relative(root, next.file)}: ${spec}`);
    }
  }
  return { seen, lost };
};
const starts = [
  join(root, "index.client.tsx"),
  ...readdirSync(join(root, "client"), { recursive: true }).map(String).filter((f) => /\.(ts|tsx|js|jsx)$/.test(f)).map((f) => join(root, "client", f)),
];

describe("client bundle", () => {
  test("the scan sees every import form, comments, odd spacing and JSX text too", () => {
    const seen = importsOf([
      'import type { A } from "../server/a.ts";',
      "import {\n  type B, // don't\n  c,\n} from '../shared/contracts.ts';",
      'export*from "./order.ts";',
      'import{X}from "../server/x";',
      'export type { /* don\'t */ Y } from "../server/y";',
      'const e = await import(/* lazy */ "../server/e.ts",);',
      'import"./side.ts";',
      'import { z } from "zod";',
      "const p = <p>don't</p>;",
      'import "../server/after-jsx.ts";',
      'type T = import("../server/t.ts").T;',
      'obj.require("./not-an-import");',
    ].join("\n")).toSorted();
    expect(seen).toEqual(["../server/a.ts", "../server/after-jsx.ts", "../server/e.ts", "../server/t.ts", "../server/x", "../server/y", "../shared/contracts.ts", "./order.ts", "./side.ts"]);
  });
  test("a .js name finds its .ts source, and server/ means inside server/ only", () => {
    expect(asFile(join(root, "shared", "contracts.js"))).toBe(join(root, "shared", "contracts.ts"));
    expect(inServer(join(root, "server", "inspect.ts"))).toBe(true);
    expect(inServer(join(root, "server-side", "x.ts"))).toBe(false);
    expect(inServer(join(root, "shared", "x.ts"))).toBe(false);
    expect(inServer(join(root, "server", "..hidden.ts"))).toBe(true);
  });
  test("nothing the client entry reaches is in server/, even by a type import; every relative import resolves", () => {
    expect(isFile(starts[0] ?? "")).toBe(true);
    const { seen, lost } = reach(starts);
    expect([...seen].filter(([file]) => inServer(file)).map(([, path]) => path.join(" -> "))).toEqual([]);
    expect(lost).toEqual([]);
  });
});
