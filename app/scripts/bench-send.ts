// The send bench: tests/browser/send-bench.test.tsx in Chromium, against a fake daemon that answers after 50 ms and
// after 800 ms, CPU slowed 4x, a phone-sized page. Medians of N runs per delay, written as JSON.
//   bun scripts/bench-send.ts [--runs 7] [--out send-bench.json] [--label before]
// Run it through benchctl on a shared box (benchctl exec). Numbers on a shared box are rough.
import { resolve } from "node:path";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const out = resolve(flag("out", "send-bench.json"));

const run = Bun.spawn(
  [
    "node",
    "node_modules/.bin/vp",
    "test",
    "run",
    "--project",
    "browser",
    "tests/browser/send-bench.test.tsx",
  ],
  {
    cwd: resolve(import.meta.dir, ".."),
    env: {
      ...process.env,
      VITE_SEND_BENCH: "1",
      VITE_SEND_BENCH_RUNS: flag("runs", "7"),
      VITE_SEND_BENCH_LABEL: flag("label", ""),
    },
    stdout: "inherit",
    stderr: "inherit",
  },
);

const code = await run.exited;
if (code !== 0) process.exit(code);

const report = await Bun.file(resolve(import.meta.dir, "../.bench/send-bench.json")).json();
await Bun.write(out, JSON.stringify(report, null, 2));

for (const [delay, values] of Object.entries(report.medians ?? {})) {
  console.log(
    `reply ${delay} ms`,
    Object.entries(values ?? {})
      .map(([key, value]) => `${key} ${Math.round(Number(value) * 100) / 100}`)
      .join("  "),
  );
}
