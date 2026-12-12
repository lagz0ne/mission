// The server bench: builds of the server side by side, each started as the service starts it.
// Per run and build: start it from an empty folder (no daemon, no ledgers), time to its listening line and its memory
// then; `requests` GETs (the page, each file it links, /api/health), 16 at a time, with the CPU time and memory they
// cost; then the CPU it spends idle for 5 s. Each build lives in its own folder: its size is what a deploy writes.
//   bun scripts/bench-server.ts [--runs 7] [--requests 2000] [--out bench-server.json] <name>=<path to server> ...
// Numbers on a shared box are rough: read the median, and compare builds of the same run.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const options = {
  runs: Number(flag("runs", "7")),
  requests: Number(flag("requests", "2000")),
  out: flag("out", "bench-server.json"),
};

const builds = process.argv
  .slice(2)
  .filter((arg) => /^[\w-]+=/.test(arg))
  .map((arg) => ({ name: arg.slice(0, arg.indexOf("=")), path: arg.slice(arg.indexOf("=") + 1) }));

if (!builds.length) throw new Error("no builds: give <name>=<path to server>");

// The worker sends telemetry; a collector that takes it all keeps the run off the network.
// It counts what arrives: a build whose worker never started sends nothing.
let posts = 0;

const collector = Bun.serve({
  port: 0,
  fetch: () => (posts++, new Response(null, { status: 204 })),
});

/** Resident memory now and at its peak (kB), and CPU time so far (ms; Linux counts in 1/100 s). */
const probe = async (pid: number) => {
  const status = await Bun.file(`/proc/${pid}/status`).text();
  const kb = (key: string) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(status)?.[1] ?? NaN);
  const stat = (await Bun.file(`/proc/${pid}/stat`).text()).split(") ")[1]?.split(" ") ?? [];
  return { rss: kb("VmRSS"), peak: kb("VmHWM"), cpu: (Number(stat[11]) + Number(stat[12])) * 10 };
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? NaN;
};

const once = async (path: string) => {
  const sentBefore = posts;
  const started = performance.now();
  const child = Bun.spawn([path], {
    cwd: mkdtempSync(join(tmpdir(), "bench-server-")),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PORT: "0",
      OTEL_SERVICE_NAME: "bench-server",
      VICTORIA_TRACES_URL: `http://localhost:${collector.port}/traces`,
      VICTORIA_LOGS_URL: `http://localhost:${collector.port}/logs`,
      PASEO_URL: "ws://127.0.0.1:9/ws",
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let seen = "";
  let url = "";
  while (!url) {
    const next = await lines.read();
    if (next.done) throw new Error(`${path}: no listening line: ${seen}`);
    seen += next.value;
    url = /tinker: listening on (\S+)/.exec(seen)?.[1] ?? "";
  }
  const startup = performance.now() - started;
  void (async () => {
    while (!(await lines.read()).done);
  })();

  await Bun.sleep(1000);
  const ready = await probe(child.pid);

  const html = await fetch(new URL("/a/b", url)).then((reply) => reply.text());
  const paths = [
    "/a/b",
    "/api/health",
    ...[...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1] ?? "/"),
  ];
  let sent = 0;
  const load = performance.now();
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (sent < options.requests) {
        const reply = await fetch(new URL(paths[sent++ % paths.length] ?? "/", url));
        if (!reply.ok) throw new Error(`${path}: ${reply.status} for ${reply.url}`);
        await reply.arrayBuffer();
      }
    }),
  );
  const wall = performance.now() - load;
  const loaded = await probe(child.pid);
  await Bun.sleep(5000);
  const idle = await probe(child.pid);

  child.kill("SIGTERM");
  await child.exited;
  return {
    telemetryPosts: posts - sentBefore,
    startupMs: startup,
    rssReadyMb: ready.rss / 1024,
    startCpuMs: ready.cpu,
    reqPerSec: (options.requests / wall) * 1000,
    loadCpuMs: loaded.cpu - ready.cpu,
    rssLoadedMb: loaded.rss / 1024,
    peakMb: loaded.peak / 1024,
    idleCpuMsPer5s: idle.cpu - loaded.cpu,
  };
};

const results = [];

for (const build of builds) {
  const du = await Bun.$`du -sb ${dirname(build.path)}`.text();
  const runs: Awaited<ReturnType<typeof once>>[] = [];
  // one warm-up run each (page cache), not counted
  await once(build.path);

  for (let run = 0; run < options.runs; run++) runs.push(await once(build.path));
  const keys = [
    "telemetryPosts",
    "startupMs",
    "rssReadyMb",
    "startCpuMs",
    "reqPerSec",
    "loadCpuMs",
    "rssLoadedMb",
    "peakMb",
    "idleCpuMsPer5s",
  ] as const;

  results.push({
    name: build.name,
    sizeMb: Number(du.split("\t")[0]) / 1e6,
    median: Object.fromEntries(
      keys.map((key) => [key, Math.round(median(runs.map((r) => r[key])) * 10) / 10]),
    ),
    runs,
  });
}

await collector.stop();
await Bun.write(options.out, JSON.stringify({ options, results }, null, 2));

for (const result of results) {
  console.log(result.name, result.sizeMb.toFixed(1), "MB", JSON.stringify(result.median));
}
