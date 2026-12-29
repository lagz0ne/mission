import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { legs, type Line } from "../server/core/ledger.ts";
import { keepMail } from "../server/mediator.ts";
import type { PaseoPort, PortAgent } from "../src/mission/types.ts";
import { evidence, latest, transition } from "../shared/review.ts";

function road() {
  const lines: Line[] = [];
  const edit = (change: Line, role: "lead" | "doer", worker = "worker") => {
    const batch = transition(lines, legs(lines), { ...change, by: role === "lead" ? "lead" : worker, t: "2026-12-23" },
      role, worker, () => true, why => { throw Error(why); });
    lines.push(...batch);
  };
  const lead = (leg: string, state: string, waits?: string) => edit({ kind: "leg", leg, state, text: "verified deadbeef", waits }, "lead");
  const doer = (text = "build", worker = "worker") => edit({ kind: "leg", leg: "a", state: "now", text }, "doer", worker);
  const note = (text: string, role: "lead" | "doer") => edit({ kind: "note", leg: "a", text }, role);
  lead("a","next"); doer();
  return { lines, lead, doer, note, at: (id = "a") => latest(lines, id)! };
}

test("manager review: a saved correction supersedes ready work, answers an ask and cascades through completed dependencies", () => {
  const r = road();
  r.doer("ready for check deadbeef");
  r.note("human: change the acceptance test", "doer");
  expect(r.at().review).toBe("building");
  expect(() => r.lead("a", "done")).toThrow("checked ready");
  r.lead("a","ask");
  r.note("human: use the first option", "doer");
  expect(r.at().state).toBe("now");
  r.doer("ready for check deadbeef"); r.lead("a","done");
  r.lead("b","done","a"); r.lead("c","done","b");
  r.note("human: another correction", "doer");
  expect(r.lines.some(l => l.kind === "note" && l.text === "human: another correction")).toBe(true);
  expect(r.at().review).toBe("building");
  for (const id of ["b","c"]) expect(r.at(id).review).toBe("recheck");
  expect(() => r.lead("b","done")).toThrow("waits on a");
});

test("manager review: the lead records a changed mission, old work requires a new check", () => {
  const r = road();
  r.lead("b","done");
  r.doer("ready for check deadbeef");
  r.note("decided: mission changed: updated acceptance criteria", "doer");
  expect(r.at("b").state).toBe("done");
  for (const text of ["decided: mission changed", "decided: mission changed. Film and timeline together", "decided: mission changed (updated acceptance criteria)", "decided: mission changed:   "]) r.note(text, "lead");
  expect(r.at("b").state).toBe("done");
  r.note("decided: mission changed: updated acceptance criteria", "lead");
  expect(r.at("b").review).toBe("recheck");
  expect(r.at().review).toBe("building");
  expect(() => r.lead("a","done")).toThrow("checked ready");
});

test("manager review: historical reset lines replay unchanged and later human corrections still invalidate", () => {
  const r = road();
  r.lead("b","done");
  r.lead("c","done","b");
  const old = { t: "2026-12-29T09:00:00Z", by: "lead", kind: "note", leg: "a", text: "decided: mission changed. Film and timeline together" };
  r.lines.push(old,
    { t: old.t, by: "lead", kind: "leg", leg: "b", text: "recheck: verified deadbeef", state: "next", review: "recheck" },
    { t: old.t, by: "lead", kind: "leg", leg: "c", text: "recheck: verified deadbeef", state: "next", review: "recheck" });
  expect(r.at("b").review).toBe("recheck");
  r.doer("ready for check deadbeef");
  expect(r.at("a").review).toBe("ready");
  r.note("decided: mission changed. Film and timeline together", "lead");
  expect(r.at("a").review).toBe("ready");
  expect(r.at("b").review).toBe("recheck");
  expect(r.at("c").review).toBe("recheck");
  r.note("human: another correction", "doer");
  expect(r.at("a").review).toBe("building");
  expect(r.at("b").review).toBe("recheck");
});

test("manager review: no late take, wrong worker, stale SHA, ship after cut or question on a cut leg", () => {
  const r = road();
  expect(() => r.doer()).toThrow("not ready");
  expect(() => r.doer("shipping deadbeef", "other")).toThrow("no longer yours");
  r.doer("shipping deadbeef");
  expect(() => r.doer("ready for check 1234567")).toThrow("no longer yours");
  r.lead("a","ask"); r.lead("a","cut");
  expect(r.at().state).toBe("cut");
  expect(() => r.doer("shipping deadbeef")).toThrow("no longer yours");
  expect(() => r.doer()).toThrow("not ready");
});

test("controller recovers a lost report, retries failures, ignores an impostor and tells only the assigned worker to stop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-watch-"));
  mkdirSync(join(dir,"p"));
  const r = road(), file = join(dir,"p","s.jsonl");
  const agent = (id: string, role: string): PortAgent => ({ id, status: "idle", title: "", cwd: "/", createdAt: "", background: false,
    workspaceId: "w", labels: { role, project: "p", mission: "s" }, metadata: { mission: { role, key: "p/s" } } });
  const worker = agent("worker","doer"), lead = agent("manager","lead");
  let mode = "off", clock = Date.now(), fail = true;
  const calls: string[] = [];
  const port = { agents: async () => [worker,lead], send: async (id:string, text:string, how:{steer:boolean}) => {
    if (fail) throw Error("offline");
    calls.push(id + " " + how.steer);
    expect(text).not.toContain("deadbeef");
    return {};
  } } as unknown as PaseoPort;
  const k = keepMail({ cfg: () => ({mediator:mode}), ledgerDir:dir, everyMs:0, now:()=>clock,
    port:async()=>({ port, owner:()=>"home", at:()=>port, tokened:()=>false, close:async()=>{} }) });
  let offset = 0;
  async function tick() {
    for (const l of r.lines.slice(offset)) appendFileSync(file, JSON.stringify({ ...l, t: new Date(clock + 1000).toISOString() })+"\n");
    offset = r.lines.length;
    clock += 61000; await k.look();
  }
  try {
    await tick(); mode = "on"; worker.status = "running"; await tick();
    worker.status = "idle"; lead.metadata = {}; await tick(); lead.metadata = agent("manager","lead").metadata;
    await tick(); expect(calls).toEqual([]);
    // whether it arrived is not known: it goes again half an hour later
    fail = false; await tick(); expect(calls).toEqual([]);
    clock += 30 * 60000; await tick(); await tick();
    expect(calls).toEqual(["manager false"]);
    worker.status = "running"; r.lead("a","cut"); await tick(); await tick();
    expect(calls).toEqual(["manager false", "worker true"]);
    r.lead("b","next"); r.lead("c","next");
    r.lines.at(-1)!.review = "next"; r.lines.at(-2)!.review = "next";
    await tick(); await tick();
    expect(calls).toEqual(["manager false", "worker true", "manager false"]);
  } finally { k.close(); rmSync(dir,{recursive:true,force:true}); }
});

test("shipping retry checks current ownership, dependencies and latest revision", () => {
  const r = road();
  r.doer("shipping aaaaaaa");
  r.doer("shipping aaaaaaa");
  r.doer("shipping bbbbbbb");
  expect(() => r.doer("ready for check aaaaaaa")).toThrow("no longer yours");
  expect(() => r.doer("shipping ccccccc", "other")).toThrow("no longer yours");
  r.lead("a", "next", "base");
  r.lead("base", "done");
  r.doer("build", "other");
  r.doer("shipping ccccccc", "other");
  expect(() => r.doer("shipping aaaaaaa")).toThrow("no longer yours");
  r.lead("base", "next");
  expect(() => r.doer("shipping ddddddd", "other")).toThrow("no longer yours");
  r.lead("a", "cut");
  expect(() => r.doer("shipping ccccccc", "other")).toThrow("no longer yours");
});

test("shipping retry ignores a delayed result and does not revive proof on a return to the original SHA", () => {
  const r = road();
  const stream = "checks";
  const result = { kind: "result", stream, shippingCount: 1, res: "ok", proof: "behavior" };
  r.doer("shipping aaaaaaa");
  r.lines.push({ kind: "close", stream }, result);
  r.doer("shipping bbbbbbb");
  r.lines.push(result);
  expect(evidence(r.lines, "a")).not.toContain(result);
  r.doer("shipping aaaaaaa");
  expect(evidence(r.lines, "a")).not.toContain(result);
  r.lines.push({ kind: "open", stream }, { kind: "close", stream }, result);
  expect(evidence(r.lines, "a")).not.toContain(result);
  r.lines.push({ ...result, shippingCount: 3 });
  expect(evidence(r.lines, "a").filter(l => l.kind === "result")).toHaveLength(1);
});
