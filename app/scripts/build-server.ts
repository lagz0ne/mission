// The server build: one binary, as `bun build --compile` makes it, with the one-core plugin
// (scripts/one-core.ts) so the mission tools of the repo root run on the app's Core.
// Args: --outfile <path> --metafile=<path>, so a test can build into its own folder.
import { oneCore } from "./one-core";

const args = process.argv.slice(2);
const outfile = args[args.indexOf("--outfile") + 1] ?? "dist/server";
const metafile = args.find((arg) => arg.startsWith("--metafile="))?.slice("--metafile=".length) ?? "dist/meta.json";

const built = await Bun.build({
  entrypoints: ["cmds/host.ts", "cmds/telemetry-worker.ts"],
  compile: { outfile },
  bytecode: true,
  format: "esm",
  minify: true,
  sourcemap: "linked",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  metafile: true,
  plugins: [oneCore],
});

for (const log of built.logs) console.error(log);
if (!built.success) process.exit(1);
await Bun.write(metafile, JSON.stringify(built.metafile ?? {}));
