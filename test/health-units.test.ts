// health: the units a default run samples. With no limits file it finds the active Paseo daemon's unit (from the live
// Paseo home's paseo.pid and that process's cgroup) and the Mission app's services, and a unit with no MemoryHigh or
// MemoryMax of its own is measured against the limit systemd gives it (mission/bugee h-active-units).
import { expect, test } from "bun:test";

import { activeUnits, checkedUnits, DEFAULTS, memoryCheck, parseUnitList, unitOfCgroup } from "../scripts/health.ts";

const G = 1024 ** 3, M = 1024 ** 2;

/** A box: the live Paseo home's pid file, the command and cgroup of each pid, the app's active services; `alive`: the
 *  daemon in that home runs (its pid and socket are there). */
const box = (files: Record<string, string>, list = "", alive = true) => ({ read: (p: string) => { if (p in files) return files[p]!; throw new Error("ENOENT " + p); }, list: async () => list, alive: () => alive });

test("a process's unit is the last service or scope in its cgroup", () => {
  expect(unitOfCgroup("0::/user.slice/user-1.slice/user@1.service/app.slice/paseo-x.service\n")).toBe("paseo-x.service");
  expect(unitOfCgroup("0::/user.slice/user-1.slice/user@1.service/mission.slice/mission-daemon.slice/run-7.scope")).toBe("run-7.scope");
  expect(unitOfCgroup("0::/")).toBe("");
  expect(unitOfCgroup("")).toBe("");
});

test("the app's active services, from systemctl list-units", () => {
  expect(parseUnitList("mission-app.service loaded active running Mission app\nmission-app-b.service loaded active running B\n")).toEqual(["mission-app.service", "mission-app-b.service"]);
  expect(parseUnitList("")).toEqual([]);
});

test("the default run finds the live Paseo daemon's unit and the app's services", async () => {
  // the live Paseo home as the config names it; no config file here: ~/.paseo
  const env = { HOME: "/h", MISSION_CONFIG: "/h/no-config.json" };
  const daemon = { "/h/.paseo/paseo.pid": JSON.stringify({ pid: 42, startedAt: "x" }), "/proc/42/cmdline": "Paseo Supervisor\0", "/proc/42/cgroup": "0::/user.slice/app.slice/paseo-x.service\n" };
  const app = "mission-app.service loaded active running Mission app\n";
  const io = box(daemon, app);
  expect(await activeUnits(env, io)).toEqual(["paseo-x.service", "mission-app.service"]);
  expect(checkedUnits(DEFAULTS, await activeUnits(env, io))).toEqual(["paseo.service", "mission.slice", "paseo-x.service", "mission-app.service"]);
  // no pid file, a gone process, no app: nothing found, no error
  expect(await activeUnits(env, box({}))).toEqual([]);
  expect(await activeUnits(env, box({ "/h/.paseo/paseo.pid": JSON.stringify({ pid: 43 }) }))).toEqual([]);
  // a stale pid file: its daemon is not running, or its pid is another process's now (a terminal's scope): not Paseo
  expect(await activeUnits(env, box(daemon, app, false))).toEqual(["mission-app.service"]);
  expect(await activeUnits(env, box({ ...daemon, "/proc/42/cmdline": "zsh\0", "/proc/42/cgroup": "0::/user.slice/app.slice/term-1.scope\n" }, app))).toEqual(["mission-app.service"]);
  // a unit already in the budget is checked once
  expect(checkedUnits(DEFAULTS, ["paseo.service", "mission-app.service", "mission-app.service"])).toEqual(["paseo.service", "mission.slice", "mission-app.service"]);
});

test("a unit with no limit of its own is measured against the limit systemd gives it", () => {
  const props = { LoadState: "loaded", ActiveState: "active", NRestarts: "0", MemoryCurrent: String(16 * G), MemoryHigh: "infinity", MemoryMax: "infinity" };
  const c = memoryCheck({ unit: "paseo-x.service", props: { ...props, EffectiveMemoryHigh: String(60 * G), EffectiveMemoryMax: String(60 * G) } }, DEFAULTS);
  expect([c.value, c.limit, c.status]).toEqual(["16.0G", "54.0G", "ok"]);
  const tight = memoryCheck({ unit: "mission-app.service", props: { ...props, MemoryCurrent: String(950 * M), EffectiveMemoryMax: String(G) } }, DEFAULTS);
  expect([tight.limit, tight.status]).toEqual(["922M", "trip"]);
});
