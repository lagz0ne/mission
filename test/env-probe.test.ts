import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { image, probe, recipe } from "../scripts/env-probe.ts";

const stopped = { status: 1, stdout: "", stderr: "not ready: missing git\n" };
const success = { status: 0, stderr: "", stdout: "ready\nread:ENOENT\nwrite:ENOENT\nbuilt:sum.pyz\ntests:2\ncommit:" + "a".repeat(40) + "\n" };

test("scratch probe uses an immutable image with no network, host binds or inherited credentials", () => {
  expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  expect(recipe.slice(0, recipe.indexOf(image))).toEqual([
    "run", "--rm", "--interactive", "--pull=never", "--network=none", "--read-only", "--user=65534:65534",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=64", "--memory=256m", "--cpus=1",
    "--tmpfs=/work:rw,noexec,nosuid,nodev,size=32m,uid=65534,gid=65534,mode=0700",
    "--workdir=/work", "--entrypoint=/usr/bin/python3",
  ]);
  expect(recipe.slice(recipe.indexOf(image) + 1)).toEqual(["-I", "-B", "-"]);
});

test("the manager requires its negative control before accepting complete evidence and cleans up", () => {
  const calls: string[] = [];
  let scratch = "";
  const proof = probe((dir, path, scenario) => {
    scratch = dir;
    calls.push(scenario);
    expect(readFileSync(path)).toHaveLength(32);
    return scenario === "missing-git" ? stopped : success;
  });
  expect(calls).toEqual(["missing-git", "normal"]);
  expect(proof.localCommit).toBe("a".repeat(40));
  expect(existsSync(scratch)).toBe(false);
});

test("readiness cannot silently succeed or mistake a Docker failure for a missing tool", () => {
  for (const result of [success, { ...stopped, stdout: "ready\n" }, { ...stopped, status: 125, stderr: "offline" }]) {
    let calls = 0;
    expect(() => probe(() => { calls++; return result; })).toThrow("expected missing Git");
    expect(calls).toBe(1);
  }
});

test("missing proof, nonzero exit and a changed outside canary each fail closed", () => {
  for (const line of success.stdout.trim().split("\n")) {
    expect(() => probe((_, __, phase) => phase === "missing-git" ? stopped :
      { ...success, stdout: success.stdout.replace(line + "\n", "") })).toThrow("incomplete");
  }
  expect(() => probe((_, __, phase) => phase === "missing-git" ? stopped : { ...success, status: 1 })).toThrow("incomplete");
  let scratch = "";
  expect(() => probe((dir, path, phase) => {
    scratch = dir;
    if (phase === "missing-git") return stopped;
    writeFileSync(path, "changed");
    return success;
  })).toThrow("canary changed");
  expect(existsSync(scratch)).toBe(false);
});
