#!/usr/bin/env bun
// Host-side probe only. No service, checkout, credential or Docker client enters the guest.
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export const image = "myoung34/github-runner@sha256:23e3a4a1da30de5b462ad0ae13d901288e803a688075c3b9b5bb79b7148c07fa";
export const recipe = [
  "run", "--rm", "--interactive", "--pull=never", "--network=none", "--read-only",
  "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges",
  "--pids-limit=64", "--memory=256m", "--cpus=1",
  "--tmpfs=/work:rw,noexec,nosuid,nodev,size=32m,uid=65534,gid=65534,mode=0700",
  "--workdir=/work", "--entrypoint=/usr/bin/python3", image, "-I", "-B", "-",
] as const;

type Result = { status: number | null; stdout: string; stderr: string };
type Invoke = (config: string, marker: string, scenario: "missing-git" | "normal") => Result;

const docker: Invoke = (config, marker, scenario) => {
  const input = readFileSync(join(import.meta.dir, "../test/env-probe/guest.py"));
  const r = spawnSync("docker", ["--config", config, "--host=unix:///var/run/docker.sock", ...recipe, marker, scenario],
    { input, encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: config }, timeout: 120000 });
  if (r.error) throw r.error;
  return r;
};

export function probe(invoke: Invoke = docker) {
  const dir = mkdtempSync("/tmp/mission-probe-"), marker = join(dir, "outside");
  const sentinel = randomBytes(32);
  try {
    writeFileSync(marker, sentinel, { flag: "wx" });
    const original = lstatSync(marker);
    for (const scenario of ["missing-git", "normal"] as const) {
      const r = invoke(dir, marker, scenario);
      const stat = lstatSync(marker);
      if (!stat.isFile() || stat.ino !== original.ino || stat.ctimeMs !== original.ctimeMs ||
          !readFileSync(marker).equals(sentinel)) throw Error("outside canary changed");
      if (scenario === "missing-git") {
        if (r.status !== 1 || r.stdout || r.stderr.trim() !== "not ready: missing git")
          throw Error("expected missing Git to stop before work. " + r.stderr.trim());
        continue;
      }
      const proof = /^ready\nread:ENOENT\nwrite:ENOENT\nbuilt:sum\.pyz\ntests:2\ncommit:([a-f0-9]{40})\n$/.exec(r.stdout);
      if (r.status !== 0 || !proof) throw Error("incomplete container probe. " + r.stderr.trim());
      return { image, missingGit: "stopped before work", ready: true, outsideRead: "ENOENT", outsideWrite: "ENOENT",
        hostCanary: "unchanged", build: "sum.pyz", testsPassed: 2, localCommit: proof[1], remote: false };
    }
    throw Error("no probe result");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(probe(), null, 2)); }
  catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; }
}
