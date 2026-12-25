// The copy bench: tests/browser/copy-bench.test.tsx in Chromium. A mission page with a long chat is asked for a picture;
// how long the tab takes no turn meanwhile, at the CPU's speed and slowed 4x. Medians of N runs, written as JSON.
//   bun scripts/bench-copy.ts [--runs 7] [--out copy-bench.json] [--label before]
// Run it through benchctl on a shared box (benchctl exec). Numbers on a shared box are rough.
import { resolve } from "node:path";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const test = "tests/browser/copy-bench.test.tsx";

const run = Bun.spawn(
  ["node", "node_modules/.bin/vp", "test", "run", "--project", "browser", test],
  {
    cwd: resolve(import.meta.dir, ".."),
    env: {
      ...process.env,
      VITE_COPY_BENCH: "1",
      VITE_COPY_BENCH_RUNS: flag("runs", "7"),
      VITE_COPY_BENCH_LABEL: flag("label", ""),
    },
    stdout: "inherit",
    stderr: "inherit",
  },
);

const code = await run.exited;
if (code !== 0) process.exit(code);

const report = await Bun.file(resolve(import.meta.dir, "../.bench/copy-bench.json")).json();
await Bun.write(resolve(flag("out", "copy-bench.json")), JSON.stringify(report, null, 2));

for (const [cpu, values] of Object.entries<Record<string, number>>(report.medians)) {
  const said = Object.entries(values).map(([key, value]) => `${key} ${Math.round(value)} ms`);
  console.log(`CPU slowed ${cpu}x`, said.join("  "));
}
