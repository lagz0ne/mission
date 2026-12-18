import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capsule, createScope, operation } from "@tinkered/core";
import { mailOf } from "../src/mission/mail.ts";
import { fixture } from "./fixtures/work-hub.ts";

const inbox = capsule({ label: "fixture.hub", exports: {
  pending: operation({ label: "fixture.pending", depends: { mailOf },
    run: ({ mailOf }, { input }: { input: Record<string, unknown>[] }) => mailOf.run({ input }).pending }),
} });
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const input = { id: "r-1", operation: "scratch", project: "sample", priority: 1 } as const;
function setup(target: "local" | "linked" = "linked") {
  const root = mkdtempSync(join(tmpdir(), "work-hub-"));
  roots.push(root);
  const placement = { actor: "lead", project: "sample", mission: "sample/fix", generation: 1, target };
  const owners = { local: "owner-a", linked: "owner-b" };
  const restart = () => fixture(root, placement, owners);
  const hub = restart();
  const work = hub.request("lead", input);
  return { hub, work, restart, root, placement, owners, owner: owners[target], path: join(root, target, input.id) };
}

for (const target of ["local", "linked"] as const) {
  test(target + " owner approval, progress, receipt and pending mediator notes survive reconnect", async () => {
    const { hub, work, restart, owner, path } = setup(target);
    expect(await hub.dispatch(input.id)).toEqual({ state: "awaiting owner" });
    expect(existsSync(path)).toBeFalse();
    hub.decide(owner, work, true);
    const result = await hub.dispatch(input.id);
    expect(result.receipt).toMatchObject({ ...input, target, actor: "lead", digest: work.digest });
    const home = restart();
    home.faults.offline = true;
    expect(await home.verify("lead", result.receipt!)).toBeFalse();
    home.faults.offline = false;
    expect(await home.verify("lead", result.receipt!)).toBeTrue();
    expect(await home.verify("other", result.receipt!)).toBeFalse();
    expect(await home.verify("lead", { ...result.receipt!, inode: "forged" })).toBeFalse();
    expect(await home.verify("lead", { ...result.receipt!, project: "other" })).toBeFalse();
    const events = home.history(input.id);
    expect(events.map(e => e.state)).toEqual(["awaiting owner", "approved", "in progress", "done"]);
    expect(events[1].by).toBe(owner);
    expect(events[3].receipt).toEqual(result.receipt!);
    const scope = await createScope({ capsules: [inbox] }).ready;
    try {
      const notes = await scope.run(inbox.pending, { input: home.lines() });
      expect(notes.map(n => n.text)).toEqual(events.map(e => input.id + " " + e.state));
    } finally { await scope.close(); }
  });
}

test("only the current owner can approve the original typed payload", async () => {
  const { hub, work, owner, root } = setup();
  expect(() => hub.request("other", input)).toThrow("unknown");
  expect(() => hub.request("lead", { ...input, project: "other" })).toThrow("unknown");
  expect(() => hub.request("lead", { ...input, id: "../escape" })).toThrow("invalid");
  const extra = { ...input, command: "untrusted" };
  expect(() => hub.request("lead", extra)).toThrow("invalid");
  expect(() => hub.request("lead", { ...input, priority: 2 })).toThrow("conflict");
  expect(() => hub.decide("owner-a", work, true)).toThrow("unauthorized");
  expect(() => hub.decide("lead", work, true)).toThrow("unauthorized");
  expect(() => hub.decide(owner, { ...work, priority: 4 }, true)).toThrow("unauthorized");
  hub.decide(owner, work, false);
  expect(() => hub.decide(owner, work, true)).toThrow("already decided");
  expect((await hub.dispatch(input.id)).state).toBe("declined");
  expect(readdirSync(join(root, "linked"))).toEqual([]);
});

test("offline, misrouted and stale requests leave both hosts untouched", async () => {
  const { hub, work, owner, placement, root } = setup();
  hub.decide(owner, work, true);
  hub.faults.offline = true;
  expect((await hub.dispatch(input.id)).state).toBe("host offline");
  hub.faults.offline = false;
  hub.faults.wrongHost = true;
  expect((await hub.dispatch(input.id)).state).toBe("wrong host");
  hub.faults.wrongHost = false;
  const flight = hub.dispatch(input.id);
  placement.generation++;
  expect((await flight).state).toContain("placement");
  placement.target = "local";
  expect((await hub.dispatch(input.id)).state).toContain("placement");
  for (const host of ["local", "linked"]) expect(readdirSync(join(root, host))).toEqual([]);
});

test("lost reply after creation, restart and competing retries return the same directory", async () => {
  const { hub, work, owner, path, restart } = setup();
  hub.decide(owner, work, true);
  hub.faults.loseReply = true;
  await expect(hub.dispatch(input.id)).rejects.toThrow("lost reply");
  expect(existsSync(path)).toBeTrue();
  const home = restart();
  expect(home.history(input.id).at(-1)?.state).toBe("in progress");
  expect(home.request("lead", input)).toEqual(work);
  const [a, b] = await Promise.all([home.dispatch(input.id), home.dispatch(input.id)]);
  expect(a.state).toBe("done");
  expect(a).toEqual(b);
  expect(await home.dispatch(input.id)).toEqual(a);
  expect(home.history(input.id).filter(e => e.state === "done")).toHaveLength(1);
  chmodSync(path, 0o755);
  expect(await home.verify("lead", a.receipt!)).toBeFalse();
  renameSync(path, path + "-original");
  mkdirSync(path, { mode: 0o700 });
  expect(await home.verify("lead", a.receipt!)).toBeFalse();
  expect((await home.dispatch(input.id)).state).toBe("directory conflict");
});

test("a preexisting directory or symlink cannot be adopted", async () => {
  for (const link of [true, false]) {
    const { hub, work, path, owner, root } = setup();
    if (link) symlinkSync(join(root, "local"), path);
    else mkdirSync(path, { mode: 0o700 });
    hub.decide(owner, work, true);
    expect((await hub.dispatch(input.id)).state).toBe("directory conflict");
    expect(readdirSync(join(root, "local"))).toEqual([]);
  }
});
