// Paseo 0.22.3 refuses to install a plugin whose client bundle reaches a server-only module, and it counts
// type-only imports too (12-22: client/inspect.ts imported a type from server/inspect.ts). This walks every
// relative import from the client entry (index.client.tsx) and client/, through shared/ and anything else it
// reaches, and fails on any file in server/ or any relative import it cannot resolve.
// It refuses one with a node module in shared/ too, whatever entry reaches it (12-25: shared/road-mark.ts took node:crypto, and
// 2380 tests were green with a plugin that does not load). And Paseo's own builder is asked, where its package is on this machine.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { isBuiltin } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

import { PIN } from "../cmds/daemon.ts";
import pkg from "../package.json";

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
const allImports = (text: string, name = "x.tsx") => {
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
  return found;
};
const importsOf = (text: string, name?: string) => allImports(text, name).filter((s) => s.startsWith("."));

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

/** Every import of a node module in shared/ or in what shared/ reaches, as "file: module", for what the two entries of the plugin
 *  reach. Paseo refuses such a plugin, a type import too, also when only the server entry reaches it. */
const nodeInShared = (starts: string[]) => {
  const seen = new Set<string>(), bad = new Set<string>(), shared = join(root, "shared") + sep, todo = starts.map((file) => ({ file, owned: false }));
  for (let next = todo.pop(); next; next = todo.pop()) {
    const { file } = next, owned = next.owned || file.startsWith(shared);
    if (seen.has(owned + file)) continue;
    seen.add(owned + file);
    for (const spec of allImports(readFileSync(file, "utf8"), file)) {
      if (owned && (isBuiltin(spec) || spec.startsWith("node:"))) bad.add(`${relative(root, file)}: ${spec}`);
      const to = spec.startsWith("mission-core/") ? join(root, "src/mission", spec.slice("mission-core/".length)) : spec.startsWith(".") ? asFile(resolve(dirname(file), spec)) : undefined;
      if (to !== undefined) todo.push({ file: to, owned });
    }
  }
  return { bad: [...bad].toSorted(), files: seen.size };
};
/** The Paseo server package of the version that is pinned here: named by hand, or where Mission's daemon keeps it. It is read only. */
const paseoServer = process.env.MISSION_TEST_PASEO_SERVER ?? join(homedir(), ".local/share/mission-daemon", "server-" + PIN), builder = join(paseoServer, "node_modules/@getpaseo/server/dist/server/server/plugins/compiler-build.js");

describe("the whole plugin", () => {
  test("nothing in shared/ that an entry reaches imports a node module", () => {
    const { bad, files } = nodeInShared([join(root, "index.server.ts"), join(root, "index.client.tsx")]);
    expect(bad).toEqual([]); expect(files).toBeGreaterThan(50);
  });
  // the files as a host gets them (paseo-plugin.json, scripts/linked-host.sh kit), with this checkout's packages
  test.skipIf(!existsSync(builder))(`the builder of Paseo ${PIN} takes it`, () => {
    const d = mkdtempSync(join(tmpdir(), "plugin-build-")), mods = join(d, "node_modules");
    try {
      for (const f of pkg.files) if (existsSync(join(root, f))) cpSync(join(root, f), join(d, f), { recursive: true });
      cpSync(join(root, "package.json"), join(d, "package.json")); mkdirSync(mods);
      for (const name of Object.keys(pkg.dependencies)) {
        mkdirSync(dirname(join(mods, name)), { recursive: true });
        if (name === "mission-core") cpSync(join(root, "src/mission"), join(mods, name), { recursive: true }); else symlinkSync(join(root, "node_modules", name), join(mods, name));
      }
      const r = spawnSync("node", ["--input-type=module", "-e", 'const [b, d, v] = process.argv.slice(1); try { const r = await (await import(b)).compileDirectoryPlugin(d, v); console.log("built", r.manifest.id, r.serverBundle.length > 0, r.clientBundle.length > 0); } catch (e) { console.log(e.message); } process.exit(0);', builder, d, PIN], { encoding: "utf8" });
      expect(r.stdout + r.stderr).toBe("built mission true true\n");
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 180_000);
});
