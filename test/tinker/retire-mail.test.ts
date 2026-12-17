// mission retire voids the mediator's deliveries Paseo has not taken (codex re-review of leg deliver, 12-17): their lead
// is gone, and a host's last lead takes its route with it, so they would hold every later delivery. The app's retire and
// the plugin core's. Over the golden world.
import { expect, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { runCheckProcess } from "../../server/core/check.ts";
import { runTool, TOOLS } from "../../server/tools.ts";
import { fakePort } from "../fake-paseo.ts";
import { buildWorld, fixtures, NOW, ROOT, STATE, worldConfig } from "../world.ts";
import { runApp } from "./run-app.ts";

const [, a1] = fixtures().missions.alpha;
const file = join(ROOT, "ledgers", "alpha", a1 + ".jsonl");
const t = "2026-12-01T03:50:00Z";
/** two notes; B1 took one of them, B2 (to the same lead) took none, B0 went */
const mail = (): void => appendFileSync(file, [
  { t, by: "x", kind: "msg", id: "n0", from: "alpha/other", cls: "fold", text: "went" },
  { t, by: "mission", kind: "batch", id: "B0", to: "alpha/" + a1, members: ["n0"], text: "x", agent: "a", daemon: "local" },
  { t, by: "mission", kind: "delivered", id: "n0", batch: "B0" },
  { t, by: "x", kind: "msg", id: "n1", from: "alpha/other", cls: "fold", text: "one" },
  { t, by: "x", kind: "msg", id: "n2", from: "alpha/other", cls: "fold", text: "two" },
  { t, by: "mission", kind: "batch", id: "B1", to: "alpha/" + a1, members: ["n1", "n2"], text: "x", agent: "a", daemon: "srv-b" },
  { t, by: "mission", kind: "delivered", id: "n1", batch: "B1" },
].map((l) => JSON.stringify(l) + "\n").join(""));
const voids = (): unknown[] => readFileSync(file, "utf8").split("\n").filter((l) => l.includes('"kind":"void"')).map((l) => JSON.parse(l).id);

test("mission retire voids each delivery Paseo has not taken, once", async () => {
  buildWorld(); mail();
  const r = await runApp({ argv: ["retire", "alpha/" + a1] }, NOW);
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(voids()).toEqual(["B1"]);
  // mission inbox: the note B1 did not take waits again, in no delivery
  const i = await runApp({ argv: ["inbox", "alpha/" + a1] }, NOW);
  expect(i.stdout).toContain("from alpha/other · fold: two");
  expect(i.stdout).not.toContain("in delivery");
});

test("the plugin core's retire voids them too", async () => {
  buildWorld(); mail();
  const RETIRE = TOOLS.find((x) => x.command === "retire");
  if (!RETIRE) throw new Error("no retire tool");
  const r = await runTool(RETIRE, { mission: "alpha/" + a1 }, "", { cfg: worldConfig(), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  expect(r.isError).toBe(false);
  expect(voids()).toEqual(["B1"]);
});
