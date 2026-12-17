import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { pluginChecks } from "../server/plugin-check.ts";

test("only a matching lead and stream can repeat its check, in its workspace with evidence", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "plugin-check-"));
  try {
    const checks = pluginChecks();
    const args = { mission: "p/m", stream: "work" };
    const cmd = 'printf hello > proof; echo "evidence: proof"; echo "$MISSION_IN_CHECK $PWD"; exit 3';
    const hash = createHash("sha256").update(cmd).digest("hex");
    checks.bind("a", cwd, { PATH: process.env.PATH });
    const run = checks.forCall("a", "mission_open", { ...args, check: cmd })!;
    const r = await run("5", hash);
    expect(r.rc).toBe(3);
    expect(r.out).toContain("1 " + cwd);
    expect(r.evidence).toEqual({ path: join(cwd, "proof"), sha256: createHash("sha256").update("hello").digest("hex") });
    expect(checks.forCall("b", "mission_close", args)).toBeUndefined();
    expect(checks.forCall("a", "mission_close", { ...args, stream: "other" })).toBeUndefined();
    const close = checks.forCall("a", "mission_close", args)!;
    await expect(close("5", "wrong")).rejects.toThrow("mismatch");
    expect((await close("5", hash)).rc).toBe(3);
    checks.archive("a");
    expect(checks.forCall("a", "mission_close", args)).toBeUndefined();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
