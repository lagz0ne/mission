import { expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../server/core/config.ts";
import { writeWatchedConfig } from "../server/config-write.ts";
import { roleWordsOf } from "../shared/role-defaults.ts";
import { roleStart, type RoleStarts } from "../shared/role-starts.ts";

const roleStarts: RoleStarts = {
  machine: { lead: { model: "primary/model" } },
  projects: { toy: { lead: { model: "build/model" } } },
  missions: { "toy/one": { lead: { model: "other/org/model", mode: "auto" }, reviewer: { model: "gone/model" } } },
};

test("the page and command see the same whole row and the scope that supplied it", () => {
  const cfg = roleWordsOf({ roleStarts });
  expect(roleStart(cfg, "toy/one", "lead", [{ id: "other", base: "codex", models: [{ id: "m", names: ["org/model"] }], modes: [{ id: "auto-review" }] }]))
    .toEqual({ source: "mission", key: "toy/one", row: { model: "other/org/model", mode: "auto" }, problems: [] });
  expect(roleStart(cfg, "toy/two", "lead")).toEqual({ source: "project", key: "toy", row: { model: "build/model" }, problems: [] });
  expect(roleStart(cfg, "else/one", "lead")?.source).toBe("machine");
  expect(roleStart(cfg, "toy/one", "doer")).toBeNull();
  expect(roleStart(cfg, "toy/one", "reviewer", [])?.problems).toEqual(["gone is unavailable"]);
  expect(roleStart(cfg, "toy/two", "lead", [{ id: "build", models: [] }])?.problems).toEqual(["build does not offer model"]);
  for (const lead of [null, {}, { model: "" }, { model: "wrong/" }]) {
    expect(roleStart({ roleStarts: { ...roleStarts, projects: { toy: { lead } } } }, "toy/two", "lead"))
      .toEqual({ source: "project", key: "toy", row: null, problems: ["expected login/model"] });
  }
});

test("two writers, one config through two names, stale change rejected and a fresh one preserves roleStarts", async () => {
  const root = mkdtempSync(join(tmpdir(), "config-writers-")), real = join(root, "real"), link = join(root, "config");
  try {
    const was = JSON.stringify({ roleStarts });
    writeFileSync(real, was, { mode: 0o600 });
    chmodSync(real, 0o640); // Set the fixture's starting mode even under a restrictive umask.
    expect(statSync(real).mode & 0o777).toBe(0o640);
    symlinkSync("real", link);
    const attempts = await Promise.allSettled([real, link].map((file, n) => writeWatchedConfig(file, was, JSON.stringify({ roleStarts, n }))));
    expect(attempts.filter((one) => one.status === "fulfilled")).toHaveLength(1);
    expect(String(attempts.find((one) => one.status === "rejected")?.reason)).toContain("changed during the look");
    const text = readFileSync(real, "utf8");
    await writeWatchedConfig(link, text, JSON.stringify({ ...JSON.parse(text), lead: "x/y" }));
    expect(loadConfig({ HOME: root }, link)).toMatchObject({ roleStarts, lead: "x/y" });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(statSync(real).mode & 0o777).toBe(0o640);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
