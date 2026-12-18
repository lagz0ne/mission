import { strict as assert } from "node:assert";
// From app/: bun tests/browser/hub-report.ts --run
// Reuse the most recent completed replay without --run. A partial run must fail.
import { existsSync } from "node:fs";

const path = ".tinker/hub-replay.json";

if (process.argv.includes("--run") || !existsSync(path)) {
  const result = Bun.spawnSync(
    [
      "node",
      "node_modules/.bin/vp",
      "test",
      "run",
      "--project",
      "browser",
      "tests/browser/chats-screen.test.tsx",
      "-t",
      "Hub projection",
    ],
    { stdout: "inherit", stderr: "inherit", env: { ...process.env, VITE_HUB_REPLAY: "1" } },
  );
  assert.equal(result.exitCode, 0);
}

type Sample = {
  phase: string;
  projected: boolean;
  wait: number;
  source: number;
  render: number;
  total: number;
};

const samples: Sample[] = await Bun.file(path).json();
assert.equal(samples.length, 18);

for (const sample of samples) {
  for (const ms of [sample.wait, sample.source, sample.render, sample.total]) {
    assert(Number.isFinite(ms) && ms >= 0);
  }
  assert.equal(sample.total, sample.wait + sample.source + sample.render);
  if (!sample.projected || sample.phase === "change") assert(sample.source >= 4690);
}

const report = [];

for (const phase of ["open", "refresh", "change"]) {
  const median = (projected: boolean, field: "wait" | "source" | "render" | "total") => {
    const times = samples
      .filter((s) => s.phase === phase && s.projected === projected)
      .map((s) => s[field]);
    assert.equal(times.length, 3);
    return times.sort((a, b) => a - b)[1]!;
  };
  for (const field of ["total", "wait", "source", "render"] as const) {
    const before = median(false, field),
      after = median(true, field);
    if (field === "total") {
      assert(phase === "change" ? after < before : after <= before, phase + " regressed");
    }
    report.push({ name: phase + " / " + field, before, after, unit: "ms" });
  }
}

await Bun.write(".tinker/hub-medians.json", JSON.stringify(report, null, 2));
console.log("Three pairs passed. See .tinker/hub-medians.json");
