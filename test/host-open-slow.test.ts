// b-host-read: a linked host whose link is up, and whose route opened slowly once, is skipped for the next minute.
// The home daemon's own log: hosts.route.open.request took 8 to 13 s while the controller's tunnel to that host stayed up.
import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as daemon from "../server/daemon-port.ts";

const HOST = "srv-far";
/** how long each open of the route takes, in order; "offline": the daemon refuses at once */
let opens: (number | "offline")[] = [];
let asked = 0;
const real = { ...daemon };
await mock.module("../server/daemon-port.ts", () => ({
  ...real,
  hostLink: () => {
    asked += 1;
    const wait = opens.shift() ?? 0;
    if (wait === "offline") return Promise.reject(new Error(`cannot reach host ${HOST}: Host ${HOST} is offline`));
    return new Promise((done) => setTimeout(() => done({ port: {}, close: async () => {}, alive: () => true }), wait));
  },
}));
const { linkWithin } = await import("../server/host-start.ts");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "host-open-"));
  // the controller says that this host's tunnel is up
  writeFileSync(join(dir, ".lead-mcp.json"), JSON.stringify({ pid: process.pid, port: 1, hosts: { far: { serverId: HOST, remotePort: 47100 } }, paseo: [{ label: "far", serverId: HOST, online: true }] }));
  asked = 0;
  jest.useFakeTimers();
});
afterEach(() => { jest.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

/** One command's open: "in", or why its leads are not in the reads. */
async function command(): Promise<string> {
  const said = linkWithin({} as never, {}, dir)(HOST).then(() => "in", (e: unknown) => String(e));
  await Promise.resolve();
  jest.advanceTimersByTime(8_100);
  return said;
}

test("one slow open does not hide a host that is up from the next command", async () => {
  opens = [10_000, 200];
  await command();
  jest.advanceTimersByTime(5_000);

  expect(await command()).toBe("in");
  expect(asked).toBe(2);
});

test("a host the daemon says is offline is still skipped without a wait", async () => {
  opens = ["offline", 200];
  expect(await command()).toContain("does not answer");
  expect(await command()).toContain("did not answer in the last minute");
  expect(asked).toBe(1);
});
