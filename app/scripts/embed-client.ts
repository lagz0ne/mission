import { Glob } from "bun";

/**
 * After `vp build`: writes cmds/client-files.gen.ts, the path of each file of the client by its URL path. The built
 * server reads them once at start (cmds/pages.ts), from the folder `client` beside its bundle: dist/client beside
 * dist/host.js. Only the built server reads the table. With no client build yet it writes an empty table, so the host
 * still type checks.
 */
const root = new URL("../dist/client/", import.meta.url);
const exists = await Bun.file(new URL("index.html", root)).exists();
const names = exists ? [...new Glob("**/*").scanSync(Bun.fileURLToPath(root))].sort() : [];

const table = names.map(
  (n) => `  "/${n}": Bun.fileURLToPath(new URL("./client/${n}", import.meta.url)),`,
);

await Bun.write(
  new URL("../cmds/client-files.gen.ts", import.meta.url),
  [
    "// Written by scripts/embed-client.ts after `vp build`. Do not edit.",
    "",
    "/** Each built client file's path on disk, by its URL path. */",
    `const files: Record<string, string> = {${table.length ? `\n${table.join("\n")}\n` : ""}};`,
    "",
    "export default files;",
    "",
  ].join("\n"),
);

console.log(`listed ${names.length} client files`);
