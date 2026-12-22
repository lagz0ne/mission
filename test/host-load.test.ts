// f-place: the load of home and of each linked host (server/host-load.ts). The script a host runs is fixed text; its
// answer reads, or the host is down; a read is kept 60 s beside the ledgers, a failed one too; only hosts with a clone
// of the project count.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostEntry } from "../server/host-list.ts";
import { allLoadsOf, hostLoadsOf, KEEP_MS, LOAD_SCRIPT, loadOf, type Read } from "../server/host-load.ts";

const entry = (name: string, serverId: string, projects: Record<string, string>): HostEntry =>
  ({ name, serverId, online: true, listed: true, port: 0, projects });

test("the script is fixed text, and its answer reads; one that does not is an error", () => {
  expect(LOAD_SCRIPT).not.toContain("$1");
  expect(LOAD_SCRIPT).toContain("/proc/loadavg");
  expect(loadOf("junk\nmission-load cpus=8 load=37.42 mem=1234567 id=0a1b\n")).toEqual({ cpus: 8, load: 37.42, memKb: 1234567, machine: "0a1b" });
  expect(loadOf("mission-load cpus=4 load=0.05 mem= id=")).toEqual({ cpus: 4, load: 0.05, memKb: 0, machine: "" });
  expect(loadOf("mission-load cpus=4 load=0.05 mem=7")).toEqual({ cpus: 4, load: 0.05, memKb: 7, machine: "" });
  expect(() => loadOf("mission-load cpus= load=1 mem=2")).toThrow();
  expect(() => loadOf("mission-load cpus=0 load=1 mem=2")).toThrow();
  expect(() => loadOf("")).toThrow("no answer");
});

test("home first, then each host with a clone of the project; a read is kept 60 s, a failed one is down and kept too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-load-"));
  try {
    let now = 1_000_000;
    const asked: string[] = [];
    const reads: Record<string, Read | Error> = {
      "srv-a": { cpus: 8, load: 1.5, memKb: 100, agents: 2, machine: "aa" },
      "srv-b": new Error("does not answer"),
    };
    const loads = hostLoadsOf({
      ledgerDir: dir,
      hosts: () => [entry("hosta", "srv-a", { gamma: "/a/gamma" }), entry("hostb", "srv-b", { gamma: "/b/gamma" }), entry("hostc", "srv-c", { other: "/c/other" })],
      now: () => now,
      read: async (sid) => {
        asked.push(sid);
        const r = reads[sid];
        if (!r || r instanceof Error) throw r ?? new Error("none");
        return r;
      },
      home: async () => ({ cpus: 8, load: 40, memKb: 0, agents: 9, machine: "home1" }),
    });

    const first = await loads("gamma");
    expect(first).toEqual([
      { name: "home", home: true, down: false, cpus: 8, load: 40, agents: 9 },
      { name: "hosta", home: false, down: false, cpus: 8, load: 1.5, agents: 2 },
      { name: "hostb", home: false, down: true, cpus: 0, load: 0, agents: 0 },
    ]);
    expect(asked).toEqual(["srv-a", "srv-b"]);

    // within 60 s: kept, B down still, nobody asked
    now += KEEP_MS - 1;
    expect(await loads("gamma")).toEqual(first);
    expect(asked).toEqual(["srv-a", "srv-b"]);

    // after: asked again; B answers now
    now += 2;
    reads["srv-b"] = { cpus: 4, load: 0.1, memKb: 5, agents: 0, machine: "bb" };
    expect((await loads("gamma"))[2]).toEqual({ name: "hostb", home: false, down: false, cpus: 4, load: 0.1, agents: 0 });
    expect(asked).toEqual(["srv-a", "srv-b", "srv-a", "srv-b"]);

    // no host has a clone: nothing to read, home neither
    expect(await loads("delta")).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a home that cannot be read is down", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-load-"));
  try {
    const loads = hostLoadsOf({
      ledgerDir: dir,
      hosts: () => [entry("hosta", "srv-a", { gamma: "/a" })],
      now: () => 0,
      read: async () => ({ cpus: 2, load: 0, memKb: 0, agents: 0, machine: "" }),
      home: async () => { throw new Error("no daemon"); },
    });
    expect((await loads("gamma"))[0]).toEqual({ name: "home", home: true, down: true, cpus: 0, load: 0, agents: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a host on home's own machine (another daemon there) is left out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-load-"));
  try {
    const loads = hostLoadsOf({
      ledgerDir: dir,
      hosts: () => [entry("twin", "srv-t", { gamma: "/t" }), entry("hosta", "srv-a", { gamma: "/a" })],
      now: () => 0,
      read: async (sid) => ({ cpus: 8, load: 1, memKb: 0, agents: 0, machine: sid === "srv-t" ? "m1" : "m2" }),
      home: async () => ({ cpus: 8, load: 30, memKb: 0, agents: 0, machine: "m1" }),
    });
    expect((await loads("gamma")).map((x) => x.name)).toEqual(["home", "hosta"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a kept read that does not read as one is read again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-load-"));
  try {
    writeFileSync(join(dir, ".hosts-load.json"), JSON.stringify({ "srv-a": { at: 0, read: {} }, "srv-b": "junk" }));
    const asked: string[] = [];
    const loads = hostLoadsOf({
      ledgerDir: dir,
      hosts: () => [entry("hosta", "srv-a", { gamma: "/a" }), entry("hostb", "srv-b", { gamma: "/b" })],
      now: () => 10,
      read: async (sid) => { asked.push(sid); return { cpus: 2, load: 0.5, memKb: 0, agents: 0, machine: sid }; },
      home: async () => ({ cpus: 2, load: 1, memKb: 0, agents: 0, machine: "h" }),
    });
    expect((await loads("gamma")).map((x) => [x.name, x.down, x.load])).toEqual([["home", false, 1], ["hosta", false, 0.5], ["hostb", false, 0.5]]);
    expect(asked).toEqual(["srv-a", "srv-b"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("doctor's loads: none when no host is linked; else home first, then each host", async () => {
  const dir = mkdtempSync(join(tmpdir(), "all-loads-"));
  try {
    const read = async (): Promise<Read> => ({ cpus: 8, load: 4, memKb: 0, agents: 1, machine: "m-far" });
    const home = async (): Promise<Read> => ({ cpus: 8, load: 8, memKb: 0, agents: 2, machine: "m-home" });
    const none = allLoadsOf({ ledgerDir: dir, hosts: () => [], now: () => 0, read, home });
    expect(await none()).toEqual([]);

    const one = allLoadsOf({ ledgerDir: dir, hosts: () => [{ name: "hostb", serverId: "srv-b", online: true, listed: true, port: 0, projects: {} }], now: () => 0, read, home });
    expect((await one()).map((x) => x.name)).toEqual(["home", "hostb"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
