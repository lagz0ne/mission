// The plugin's mission_send runs the send of the app (server/send-app.ts), as the bin does: the lead's mark, fyi and now,
// and with mediator shadow the msg and delivered lines (mission-mediator; codex review 12-17). Over the golden world.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { loadConfig } from "../server/core/config.ts";
import { runTool, TOOLS } from "../server/tools.ts";
import { fakePort, loadState } from "./fake-paseo.ts";
import { buildWorld, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const SEND = TOOLS.find((t) => t.command === "send");
const LEAD2 = "22222222-2222-4222-8222-222222222222", REPORTER = "33333333-3333-4333-8333-333333333333";
const sendAs = async (agent: string, input: Record<string, unknown>, mediator?: "off" | "shadow") => {
  if (!SEND) throw new Error("no send tool");
  const parsed = SEND.input.safeParse(input);
  if (!parsed.success) return { text: parsed.error.issues.map((i) => i.message).join("; "), isError: true };
  return runTool(SEND, parsed.data, agent, { cfg: { ...worldConfig(), ...(mediator ? { mediator } : {}) }, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
};
const sends = () => (loadState(STATE).calls as { op: string; text: string; steer: boolean }[]).filter((c) => c.op === "send");
const levuh = (slug = "levuh-r") => readFileSync(join(ROOT, "ledgers", "alpha", slug + ".jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Record<string, unknown>);

test("mission_send: a lead's send carries its mark; fyi and now are its flags; the reporter's word stays", async () => {
  buildWorld();
  const n = levuh().length;
  expect(await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "a note", fyi: true })).toMatchObject({ isError: false });
  expect(await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "stop", now: true })).toMatchObject({ isError: false });
  expect(await sendAs(REPORTER, { mission: "alpha/levuh-r", text: "go on" })).toMatchObject({ isError: false });
  expect(sends().map((c) => c.text)).toEqual(["Coordination from the lead of alpha/muke-zamur for alpha/levuh-r (--fyi, no human mandate).\na note", "Coordination from the lead of alpha/muke-zamur for alpha/levuh-r (--now, no human mandate).\nstop", "From the reporter of alpha (the human's word): go on"]);
  // mediator off (the world's config): no line in the receiver's ledger
  expect(levuh().length).toBe(n);
  const both = await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "x", fyi: true, now: true });
  expect(both).toEqual({ text: "mission: give --fyi or --now, not both\n", isError: true });
  expect((await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "--now" })).text).toBe("the text cannot be only --fyi or --now: set the field fyi or now");
  expect(sends().length).toBe(3);
  // a patch as mail (12-21: 977 KB in 11 sends made one 1 MB delivery): refused over 16 KB, nothing sent; 16 KB goes
  const big = await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "x".repeat(16 * 1024 + 1) });
  expect(big).toEqual({ text: "mission: the text is 17 KB; a send takes 16 KB at most. Put the rest in a commit (pushed) or a file the receiver can read, and send its sha or path\n", isError: true });
  expect(sends().length).toBe(3);
  expect(await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "x".repeat(16 * 1024) })).toMatchObject({ isError: false });
  expect(sends().length).toBe(4);
});

test("mission_send with mediator shadow writes the msg and delivered lines; a Paseo failure is the app's Error line", async () => {
  buildWorld();
  const n = levuh("reporter").length;
  expect(await sendAs(LEAD2, { mission: "alpha/levuh-r", text: "a note", fyi: true }, "shadow")).toMatchObject({ isError: false });
  const mail = levuh("reporter").slice(n);
  expect(mail.map((l) => [l.kind, l.from, l.cls, l.text])).toEqual([["msg", "alpha/muke-zamur", "fyi", "Coordination from the lead of alpha/muke-zamur for alpha/levuh-r (--fyi, no human mandate).\na note"], ["delivered", undefined, undefined, undefined]]);
  expect(mail[1]?.id).toBe(mail[0]?.id);
  const r = await runTool(SEND as NonNullable<typeof SEND>, { mission: "alpha/levuh-r", text: "lost" }, LEAD2, { cfg: { ...worldConfig(), mediator: "shadow" }, now: () => NOW, check: runCheckProcess,
    paseo: async () => ({ ...fakePort(STATE, NOW), send: async () => { throw new Error("the daemon went away"); } }) });
  expect(r).toEqual({ text: "Error: the daemon went away\n", isError: true });
  expect(levuh("reporter").slice(n + 2).map((l) => l.kind)).toEqual(["msg"]);
});

test("the plugin's config: mediator off, shadow or left out; any other is an error", () => {
  const d = mkdtempSync(join(tmpdir(), "plugin-send-")), f = join(d, "config.json");
  for (const [v, want] of [[undefined, "off"], ["off", "off"], ["shadow", "shadow"], ["on", "on"]] as const) {
    writeFileSync(f, JSON.stringify(v === undefined ? {} : { mediator: v }));
    expect(loadConfig({ HOME: d, MISSION_CONFIG: f }).mediator).toBe(want);
  }
  // no word: 10 min (steer-window, 12-22; it was 15)
  expect(loadConfig({ HOME: d, MISSION_CONFIG: f }).mediatorWindow).toBe(10);
  writeFileSync(f, JSON.stringify({ mediator: "on", mediatorWindow: 5 }));
  expect(loadConfig({ HOME: d, MISSION_CONFIG: f }).mediatorWindow).toBe(5);
  writeFileSync(f, JSON.stringify({ mediator: "yes" }));
  expect(() => loadConfig({ HOME: d, MISSION_CONFIG: f })).toThrow(`config file ${f}: "mediator" is "off", "shadow", "on" or left out, not "yes"`);
  writeFileSync(f, JSON.stringify({ mediatorWindow: 0 }));
  expect(() => loadConfig({ HOME: d, MISSION_CONFIG: f })).toThrow(`config file ${f}: "mediatorWindow" is minutes, more than 0, not 0`);
});
