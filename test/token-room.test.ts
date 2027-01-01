import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { roomFile, tokenKeys, withTokenRoom } from "../server/token-room.ts";

test("the probe file follows the app's state directory", () => {
  expect(roomFile({})).toBe("");
  expect(roomFile({ HOME: "/h" })).toBe("/h/.local/share/mission/account-probes.json");
  expect(roomFile({ HOME: "/h", XDG_DATA_HOME: "/data" })).toBe("/data/mission/account-probes.json");
  expect(roomFile({ APP_STATE_DIR: "/app", XDG_DATA_HOME: "/data" })).toBe("/app/account-probes.json");
});

test("the local profile folder is never opened for a linked host, and a replaced login loses the old reading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "probe-"));
  try {
    const path = join(dir, "account-probes.json");
    const env = { CLAUDE_CONFIG_DIR: dir };
    const providers = { claude: { env } };
    const ids = ["claude"];
    const signIn = (token: string) => writeFileSync(join(dir, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
    signIn("fake");
    expect((await tokenKeys(providers, ids, false)).size).toBe(0);
    const keys = await tokenKeys(providers, ids, true);
    expect(keys.size).toBe(1);
    const now = Date.parse("2026-12-24T00:00:00Z");
    const probe = { key: keys.get("claude"), at: new Date(now).toISOString(), failed: null,
      windows: [{ id: "7d", usedPct: null, status: "rejected", resetsAt: "" }] };
    expect(await withTokenRoom(path, keys, null, now)).toBeNull();
    for (const bad of ["{", "{}", JSON.stringify({ probes: [probe, probe] })]) {
      writeFileSync(path, bad);
      expect(await withTokenRoom(path, keys, [], now)).toEqual([]);
    }
    writeFileSync(path, JSON.stringify({ probes: [probe] }));
    const check = async () => withTokenRoom(path, await tokenKeys(providers, ids, true), [], now);
    expect((await check())?.[0]?.windows[0]?.usedPct).toBe(100);
    const denied = [{ id: "claude", status: "error", error: "expired", windows: [] }];
    expect(await withTokenRoom(path, keys, denied, now)).toEqual(denied);
    expect(await withTokenRoom(path, keys, [], now + 35 * 60_000)).toEqual([]);
    signIn("replacement");
    expect(await check()).toEqual([]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a profile read that the daemon refuses leaves the usage as it was", async () => {
  const { startRoom } = await import("../server/token-room.ts");
  const { portOn } = await import("../server/daemon-port.ts");
  const usage = [{ id: "claude", status: "available", error: "", windows: [] }];
  expect(await startRoom(portOn({ getDaemonConfig: () => Promise.reject(new Error("Unknown request")) }), { accounts: ["claude"], switchAt: 95 }, usage, Date.now())).toBe(usage);
});

test("a profile read with no answer at the start budget stops the start: a full token login is known only by it", async () => {
  const { jest } = await import("bun:test");
  const { startRoom } = await import("../server/token-room.ts");
  const { portOn } = await import("../server/daemon-port.ts");
  jest.useFakeTimers();
  try {
    const port = portOn({ getDaemonConfig: () => new Promise(() => {}) });
    const usage = [{ id: "claude", status: "available", error: "", windows: [] }];
    const pending = startRoom(port, { accounts: ["claude"], switchAt: 95 }, usage, Date.now());
    jest.advanceTimersByTime(20_000);
    await expect(pending).rejects.toThrow("not started: the daemon's config does not read: try again in a minute");
  } finally { jest.useRealTimers(); }
});
