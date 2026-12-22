// The config words "workTools" and "logins" (server/core/config.ts), the human's 12-22 design through mission/app:
// Mission reads them; the app writes them later. Host and login names here are made up.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig, loginsOf, workToolsOf } from "../server/core/config.ts";

test("workTools: per project, each with a name and a check, the account if given; others left out", () => {
  expect(workToolsOf({ gamma: [{ name: "gh", account: "octo-user", check: "gh auth status" }, { name: "jq", check: "jq --version" },
    { name: "", check: "x" }, { name: "no-check" }, "gh", null], other: "gh", empty: [] })).toEqual({
    workTools: { gamma: [{ name: "gh", account: "octo-user", check: "gh auth status" }, { name: "jq", check: "jq --version" }] },
  });
  expect(workToolsOf(undefined)).toEqual({});
  expect(workToolsOf(["gh"])).toEqual({});
});

test("logins: share with its hosts (none named: none), own; any other use is left out, so it counts as own", () => {
  expect(loginsOf({ claude: { use: "share", hosts: ["host-one", 3, ""] }, "claude-work": { use: "own", hosts: ["host-one"] }, codex: { use: "share" }, odd: { use: "copy" }, bare: "share" })).toEqual({
    logins: { claude: { use: "share", hosts: ["host-one"] }, "claude-work": { use: "own" }, codex: { use: "share", hosts: [] } },
  });
  expect(loginsOf(null)).toEqual({});
});

test("loadConfig reads both words, and leaves them out when the file has none", () => {
  const dir = mkdtempSync(join(tmpdir(), "cfg-logins-")), file = join(dir, "config.json");
  try {
    writeFileSync(file, JSON.stringify({ workTools: { gamma: [{ name: "gh", check: "true" }] }, logins: { claude: { use: "own" } } }));
    const c = loadConfig({ HOME: dir, MISSION_CONFIG: file });
    expect([c.workTools, c.logins]).toEqual([{ gamma: [{ name: "gh", check: "true" }] }, { claude: { use: "own" } }]);
    writeFileSync(file, "{}");
    const none = loadConfig({ HOME: dir, MISSION_CONFIG: file });
    expect(["workTools" in none, "logins" in none]).toEqual([false, false]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
