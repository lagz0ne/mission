// The server build: a JS bundle for the installed Bun, with the one-core plugin (scripts/one-core.ts) so the mission
// tools of the repo root run on the app's Core. Not `bun build --compile`: a binary carries the Bun runtime, 140 MB
// written to the host's disks on each deploy; the bundle is a few MB. <outfile> is a small launcher that runs the
// bundle with the Bun it finds, so the service runs the same path as before.
// Args: --outfile <path> --metafile=<path>, so a test can build into its own folder.
import { chmod } from "node:fs/promises";
import { dirname, join } from "node:path";

import { oneCore } from "./one-core";

const args = process.argv.slice(2);
const outfile = args[args.indexOf("--outfile") + 1] ?? "dist/server";

const metafile =
  args.find((arg) => arg.startsWith("--metafile="))?.slice("--metafile=".length) ??
  "dist/meta.json";

const outdir = dirname(outfile);

const built = await Bun.build({
  entrypoints: ["cmds/host.ts", "cmds/telemetry-worker.ts"],
  outdir,
  naming: "[name].js",
  target: "bun",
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

// The launcher: the Bun on PATH, else where its installers put it (a service's PATH often has neither).
await Bun.write(
  outfile,
  [
    "#!/bin/sh",
    "# Mission's server: host.js beside this file, run by the installed Bun (scripts/build-server.ts).",
    'here=$(dirname "$(readlink -f "$0")")',
    'for bun in "$(command -v bun)" "$HOME/.bun/bin/bun" "$HOME/.local/bin/bun"; do',
    '  if [ -x "$bun" ]; then exec "$bun" "$here/host.js" "$@"; fi',
    "done",
    'echo "mission server: no bun found" >&2',
    "exit 127",
    "",
  ].join("\n"),
);

await chmod(outfile, 0o755);
console.log(`server: ${join(outdir, "host.js")}, run by ${outfile}`);
