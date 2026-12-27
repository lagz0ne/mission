// Paseo 0.22.3 refuses to install a plugin whose client bundle reaches a server-only module, and it counts
// type-only imports too (12-22: client/inspect.ts imported a type from server/inspect.ts). This walks every
// relative import from the client entry (index.client.tsx) and client/, through shared/ and anything else it
// reaches, and fails on any file in server/ or any relative import it cannot resolve.
// It refuses a node module in shared/ and in client/ too (12-25: shared/road-mark.ts took node:crypto, and 2380 tests were green with
// a plugin that does not load). And Paseo's own builder is asked, where its package is on this machine.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
// TypeScript's own parser (JSX aware): static, type-only, re-exports, side-effect, import x = require(), require(), import(), and the
// reference lines at the top of a file (one that names types is their package)
const kinds: Record<string, ts.ScriptKind> = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".js": ts.ScriptKind.JS };
const allImports = (text: string, name = "x.tsx") => {
  const found: string[] = [];
  const named = (n: ts.Node | undefined) => n && ts.isStringLiteralLike(n) && found.push(n.text);
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) named(n.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) named(n.moduleReference.expression);
    else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) named(n.arguments[0]);
    else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) named(n.argument.literal);
    ts.forEachChild(n, visit);
  };
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, kinds[extname(name)] ?? ts.ScriptKind.TS);
  visit(source);
  return [...found, ...source.referencedFiles.map((r) => (r.fileName.startsWith(".") ? "" : "./") + r.fileName), ...source.typeReferenceDirectives.map((r) => "@types/" + r.fileName)];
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
      '/// <reference path="side-types.ts" />',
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
      'const r = require("../server/r.ts");',
    ].join("\n")).toSorted();
    expect(seen).toEqual(["../server/a.ts", "../server/after-jsx.ts", "../server/e.ts", "../server/r.ts", "../server/t.ts", "../server/x", "../server/y", "../shared/contracts.ts", "./order.ts", "./side-types.ts", "./side.ts"]);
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

/** What Paseo's builder refuses in a plugin's own files, as "file: what it takes", for all that the two entries in a folder reach, type
 *  imports too. Each file belongs to the entry that reaches it; what is in shared/, and what that reaches, to shared. Only the server
 *  entry's own may take a node module, and no file of one side takes one of the other. It does not look into packages: the builder does. */
const refused = (at: string) => {
  const seen = new Set<string>(), bad = new Set<string>(), name = (f: string) => relative(at, f);
  const side = (f: string) => /^(?:(client|server|shared)\/|index\.(client|server)\.tsx?$)/.exec(name(f))?.slice(1).find(Boolean);
  const todo = [{ file: join(at, "index.server.ts"), of: "server" }, { file: join(at, "index.client.tsx"), of: "client" }];
  for (let next = todo.pop(); next; next = todo.pop()) {
    const { file } = next, of = side(file) === "shared" ? "shared" : next.of;
    if (seen.has(of + file)) continue;
    seen.add(of + file);
    for (const spec of allImports(readFileSync(file, "utf8"), file)) {
      if (of !== "server" && (isBuiltin(spec) || /^node(:|$)|^@types\/node$/.test(spec))) bad.add(`${name(file)}: ${spec}`);
      const to = spec.startsWith("mission-core/") ? join(at, "src/mission", spec.slice("mission-core/".length)) : spec.startsWith(".") ? asFile(resolve(dirname(file), spec)) : undefined;
      if (to === undefined) continue;
      // a folder of its own beside them (bin/) is no part of a plugin. src/mission is its package mission-core
      const beside = side(to) === undefined && !name(to).startsWith("src/mission/");
      if (!beside && ["shared", of, undefined].includes(side(to))) todo.push({ file: to, of }); else bad.add(`${name(file)}: ${name(to)}`);
    }
  }
  return { bad: [...bad].toSorted(), files: seen.size };
};
/** The Paseo server package of the version that is pinned here: named by hand, or where Mission's daemon keeps it. It is read only.
 *  MISSION_TEST_NEED_PASEO=1 (a build that goes to a host): without it the tests here are red, not skipped. */
const paseoServer = process.env.MISSION_TEST_PASEO_SERVER ?? join(homedir(), ".local/share/mission-daemon", "server-" + PIN), builder = join(paseoServer, "node_modules/@getpaseo/server/dist/server/server/plugins/compiler-build.js");
const skip = !existsSync(builder) && process.env.MISSION_TEST_NEED_PASEO !== "1";
/** What the builder says of each plugin folder: "built <id> <a server bundle> <a client bundle>", or why not. */
const built = (...dirs: string[]): string[] => {
  if (!existsSync(builder)) throw new Error(`no builder of Paseo ${PIN}: ${builder} is not there (MISSION_TEST_PASEO_SERVER names its folder)`);
  const r = spawnSync("node", ["--input-type=module", "-e", 'const [b, v, ...dirs] = process.argv.slice(1), { compileDirectoryPlugin } = await import(b); for (const d of dirs) { try { const r = await compileDirectoryPlugin(d, v); console.log("built", r.manifest.id, r.serverBundle.length > 0, r.clientBundle.length > 0); } catch (e) { console.log(e.message.replaceAll("\\n", " ")); } } process.exit(0);', builder, PIN, ...dirs], { encoding: "utf8" });
  return (r.stdout + r.stderr).trim().split("\n");
};

/** Small plugins with one wrong import each: the file, what it has, and what is said of it. */
const WRONG: [file: string, text: string, says: string][] = [
  ["shared/s.ts", 'import { sep } from "node:path"; export const s = sep;', "shared/s.ts: node:path"],
  ["shared/s.ts", 'import type { Hash } from "crypto"; export const s = (h: Hash) => h;', "shared/s.ts: crypto"],
  ["shared/s.ts", 'export const s = require("node:os");', "shared/s.ts: node:os"],
  ["shared/s.ts", '/// <reference types="node" />\nexport const s = 1;', "shared/s.ts: @types/node"],
  ["shared/s.ts", 'import { only } from "../server/only.ts"; export const s = only;', "shared/s.ts: server/only.ts"],
  ["shared/s.ts", '/// <reference path="../server/only.ts" />\nexport const s = 1;', "shared/s.ts: server/only.ts"],
  ["shared/s.ts", 'import { c } from "../client/c.ts"; export const s = c;', "shared/s.ts: client/c.ts"],
  ["client/c.ts", 'import { sep } from "node:path"; export const c = sep;', "client/c.ts: node:path"],
  ["client/c.ts", 'export const c = require("os");', "client/c.ts: os"],
  ["client/c.ts", 'import type { Only } from "../server/only.ts"; export const c = (o: Only) => o;', "client/c.ts: server/only.ts"],
  ["server/a.ts", 'import { c } from "../client/c.ts"; export const a = c;', "server/a.ts: client/c.ts"],
  ["server/a.ts", 'import { b } from "../bin/b.ts"; export const a = b;', "server/a.ts: bin/b.ts"],
];
const small = (d: string, file = "", text = ""): string => {
  const files: Record<string, string> = {
    "package.json": '{"name":"small","type":"module"}', "paseo-plugin.json": readFileSync(join(root, "paseo-plugin.json"), "utf8"),
    "index.server.ts": 'import { a } from "./server/a.ts"; export default () => a;', "index.client.tsx": 'import { c } from "./client/c.ts"; export default () => c;',
    "server/a.ts": 'import { readFileSync } from "node:fs"; import { s } from "../shared/s.ts"; export const a = [readFileSync, s];', "server/only.ts": "export type Only = string; export const only = 1;",
    "client/c.ts": 'import { s } from "../shared/s.ts"; export const c = s;', "shared/s.ts": "export const s = 1;", "bin/b.ts": "export const b = 1;", ...(file ? { [file]: text } : {}),
  };
  for (const [n, t] of Object.entries(files)) { mkdirSync(dirname(join(d, n)), { recursive: true }); writeFileSync(join(d, n), t); }
  return d;
};

describe("the whole plugin", () => {
  test("no file of ours that an entry reaches takes what Paseo refuses", () => {
    const { bad, files } = refused(root);
    expect(bad).toEqual([]); expect(files).toBeGreaterThan(50);
  });
  test("each wrong import is named: a node module in shared/ or client/, as an import, a type, a require or a reference; a file of the other side", () => {
    const d = mkdtempSync(join(tmpdir(), "plugin-small-"));
    try {
      expect(refused(small(join(d, "good")))).toEqual({ bad: [], files: 5 });
      expect(WRONG.map(([file, text], i) => refused(small(join(d, String(i)), file, text)).bad)).toEqual(WRONG.map(([, , says]) => [says]));
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test.skipIf(skip)(`Paseo ${PIN} refuses each of those too, and takes the good one`, () => {
    const d = mkdtempSync(join(tmpdir(), "plugin-small-"));
    try {
      const [good, ...rest] = built(small(join(d, "good")), ...WRONG.map(([file, text], i) => small(join(d, String(i)), file, text)));
      expect(good).toBe("built mission true true");
      expect(rest.map((said) => /cannot be imported into the plugin (?:client|server|shared) bundle|Plugin modules belong in/.test(said) || said)).toEqual(WRONG.map(() => true));
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 180_000);
  test("with no Paseo server on the machine its tests are skipped, and red when MISSION_TEST_NEED_PASEO=1", () => {
    const run = (need: string) => { const r = spawnSync(process.execPath, ["test", import.meta.path, "-t", "takes it|takes the good one"], { cwd: root, encoding: "utf8", env: { ...process.env, MISSION_TEST_PASEO_SERVER: "/nowhere", MISSION_TEST_NEED_PASEO: need } }); return { code: r.status, out: r.stdout + r.stderr }; };
    const none = run(""), must = run("1");
    expect([none.code, none.out]).toEqual([0, expect.stringMatching(/^ 2 skip$/m)]);
    expect([must.code, must.out]).toEqual([1, expect.stringMatching(/^ 2 fail$/m)]);
    expect(must.out).toContain(`no builder of Paseo ${PIN}: /nowhere/`);
  }, 60_000);
  // the files as a host gets them (paseo-plugin.json, scripts/linked-host.sh kit), with this checkout's packages
  test.skipIf(skip)(`the builder of Paseo ${PIN} takes it`, () => {
    const d = mkdtempSync(join(tmpdir(), "plugin-build-")), mods = join(d, "node_modules");
    try {
      for (const f of pkg.files) if (existsSync(join(root, f))) cpSync(join(root, f), join(d, f), { recursive: true });
      cpSync(join(root, "package.json"), join(d, "package.json")); mkdirSync(mods);
      for (const name of Object.keys(pkg.dependencies)) {
        mkdirSync(dirname(join(mods, name)), { recursive: true });
        if (name === "mission-core") cpSync(join(root, "src/mission"), join(mods, name), { recursive: true }); else symlinkSync(join(root, "node_modules", name), join(mods, name));
      }
      expect(built(d)).toEqual(["built mission true true"]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 180_000);
});
