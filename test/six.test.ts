// Leg six (road-loop, the human's yes 12-08): an ask names the legs its answer moves (--waits), the road shows them and
// how long the ask has waited, and a leg that starts while its ask is open brings the question back.
import { describe, expect, test } from "bun:test";

import { capsule, createScope, operation } from "@tinkered/core";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { askedAgo as coreAgo } from "../server/core/ledger-cmds.ts";
import { text } from "../src/mission/text.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, fixtures, NOW, settle, STATE, worldConfig } from "./world.ts";

const H = 3_600_000, K = "gamma/solo";
const run = async (argv: string[], at = NOW) => { const r = await runApp({ argv }, at); settle(); return r; };
const road = async (at: number) => (await run(["road", K], at)).stdout;
const coreRoad = async (at: number) => (await runCli(["road", K], { cfg: worldConfig(), now: () => at, check: runCheckProcess, paseo: async () => fakePort(STATE, at) })).stdout;

describe("leg six: questions that shape the road", () => {
  test("an ask shows the legs that wait on it and how long it has waited; the plugin core prints the same road", async () => {
    buildWorld();
    await run(["leg", K, "engine", "now", "the engine"]);
    await run(["leg", K, "data", "ask", "the rejection exports? pick: yes"]);
    await run(["leg", K, "eval", "next", "the eval", "--waits", "data"]);
    await run(["leg", K, "ship", "next", "ship it", "--waits", "data"]);
    const r = await road(NOW + 75 * H);
    expect(r).toContain("data   ◀ waits on you · asked 3d ago\n");
    expect(r).toContain("shapes: eval (next), ship (next)\n");
    expect(await road(NOW + 5 * H)).toContain("◀ waits on you · asked 5h ago\n");
    expect(await road(NOW + 20_000)).toContain("◀ waits on you\n");  // under a minute: no age
    expect(await coreRoad(NOW + 75 * H)).toBe(r);
  });
  test("the last --waits wins, --waits \"\" clears it, and a done leg is no longer shaped", async () => {
    buildWorld();
    await run(["leg", K, "data", "ask", "the exports?"]);
    await run(["leg", K, "client", "ask", "team page?"]);
    await run(["leg", K, "eval", "next", "the eval", "--waits", "data"]);
    await run(["leg", K, "eval", "next", "the eval", "--waits", "client"]);
    let r = await road(NOW);
    expect(r).not.toMatch(/shapes: eval[^\n]*\n[^\n]*client/);
    expect(r).toContain("shapes: eval (next)\n");
    expect(r.indexOf("shapes: eval")).toBeGreaterThan(r.indexOf("client"));
    await run(["leg", K, "eval", "next", "the eval"]);  // no --waits: it keeps waiting on client
    expect(await road(NOW)).toContain("shapes: eval (next)\n");
    await run(["leg", K, "eval", "next", "the eval", "--waits", ""]);
    expect(await road(NOW)).not.toContain("shapes:");
    await run(["leg", K, "eval", "done", "shipped", "--waits", "client"]);
    expect(await road(NOW)).not.toContain("shapes:");
  });
  test("a leg that starts while its ask is open brings the question back; once answered it does not", async () => {
    buildWorld();
    await run(["leg", K, "data", "ask", "the rejection exports? pick: yes, they feed the eval"]);
    await run(["leg", K, "eval", "next", "the eval", "--waits", "data"]);
    const r = await run(["leg", K, "eval", "now", "the eval"], NOW + 3 * H);
    expect(r.stdout).toContain("eval waits on data (ask, asked 3h ago): recheck the current ask with mission card. Doers route blockers through the lead. The question:\n  the rejection exports? pick: yes, they feed the eval\n");
    await run(["leg", K, "eval", "next", "the eval"]);
    await run(["leg", K, "data", "done", "the human sent them"]);
    expect((await run(["leg", K, "eval", "now", "the eval"])).stdout).not.toContain("waits on");
  });
  test("--waits names a leg on the road, not the leg itself", async () => {
    buildWorld();
    await run(["leg", K, "data", "ask", "the exports?"]);
    expect((await run(["leg", K, "eval", "next", "the eval", "--waits", "nope"])).stderr).toContain("no leg nope on the road");
    expect((await run(["leg", K, "data", "ask", "the exports?", "--waits", "data"])).stderr).toContain("a leg cannot wait on itself");
    expect((await run(["leg", K, "eval", "next", "the eval", "--waits"])).stderr).toContain("give the legs it waits on");
  });
  test("the rules ask for what an answer moves, and name --waits", async () => {
    buildWorld();
    const r = (await run(["rules", K])).stdout;
    expect(r).toContain("Put the question, your pick, one reason, and the cost and affected legs of each option on the ask leg. Say when you need the answer and what you can do meanwhile.\nAsk once: put the question with its card on a pin. Do not say it again in a report. The pin goes when the leg is decided.\n");
    expect(r).toContain(`mission leg ${K} <leg> next "<what>" --waits <ask leg>`);
  });
  test("a cut ask moves nothing; --waits given with now in one command brings the question back; a --waits on a leg that is not done says so when it starts", async () => {
    buildWorld();
    await run(["leg", K, "data", "ask", "the exports?"]);
    const r = await run(["leg", K, "eval", "now", "the eval", "--waits", "data"], NOW + 2 * H);
    expect(r.stdout).toContain("eval waits on data (ask, asked 2h ago): recheck the current ask with mission card. Doers route blockers through the lead. The question:\n  the exports?\n");
    await run(["leg", K, "data", "cut", "not needed"]);
    expect(await road(NOW)).not.toContain("shapes:");
    expect((await run(["leg", K, "eval", "now", "the eval"])).stdout).not.toContain("waits on");
    await run(["leg", K, "prep", "next", "prep"]);
    expect((await run(["leg", K, "eval", "next", "the eval", "--waits", "prep"])).stdout).toBe(`road ${K}: eval next\n`);
    expect((await run(["leg", K, "eval", "now", "the eval"])).stdout).toContain(`eval waits on prep (next): not done yet. Start it only if that is right; else: mission leg ${K} eval next\n`);
  });
  test("the plugin core takes --waits and says the same as the binary", async () => {
    const steps: [string[], number][] = [[["leg", K, "data", "ask", "the exports?"], NOW], [["leg", K, "eval", "next", "the eval", "--waits", "data"], NOW],
      [["leg", K, "ship", "next", "ship it with a long name list", "--waits", "data"], NOW], [["leg", K, "prep", "next", "prep", "--waits", "data"], NOW],
      [["leg", K, "eval", "now", "the eval"], NOW + 26 * H], [["road", K], NOW + 50 * H]];
    const viaApp: string[] = [], viaCore: string[] = [];
    buildWorld();
    for (const [a, at] of steps) viaApp.push((await run(a, at)).stdout);
    buildWorld();
    for (const [a, at] of steps) { viaCore.push((await runCli(a, { cfg: worldConfig(), now: () => at, check: runCheckProcess, paseo: async () => fakePort(STATE, at) })).stdout); settle(); }
    expect(viaCore).toEqual(viaApp);
    expect(viaApp[4]).toContain("eval waits on data (ask, asked 26h ago)");
    expect(viaApp[5]).toContain("◀ waits on you · asked 2d ago\n");
  });
  test("the age, in both copies: minutes, hours up to 47, then days; nothing under a minute, in the future or with no time", async () => {
    const ago = operation({ label: "test.ago", depends: { text }, run: ({ text: t }, { input }: { input: [string, number] }) => t.askedAgo(...input) });
    const probe = capsule({ label: "probe", exports: { ago } })(), live = await createScope({ capsules: [probe] }).ready;
    const askedAgo = async (since: string, now: number): Promise<string> => live.run(probe.ago, { input: [since, now] });
    const T = Date.parse("2026-12-01T00:00:00Z"), at = (ms: number) => T + ms;
    const cases: [number, string][] = [[0, ""], [59_000, ""], [60_000, "1m"], [59 * 60_000, "59m"], [60 * 60_000, "1h"], [47 * H + 59 * 60_000, "47h"], [48 * H, "2d"], [-60_000, ""]];
    for (const [ms, want] of cases) { expect(await askedAgo("2026-12-01T00:00:00Z", at(ms))).toBe(want); expect(coreAgo("2026-12-01T00:00:00Z", at(ms))).toBe(want); }
    expect(await askedAgo("", T)).toBe(""); expect(coreAgo("", T)).toBe("");
    await live.close();
  });
  test("every road of the test world: the binary and the plugin core print the same, ages and all", async () => {
    buildWorld();
    const fx = fixtures();
    for (const p of Object.keys(fx.missions)) for (const s of fx.missions[p]) for (const at of [NOW, NOW + 30 * H]) {
      const a = (await run(["road", `${p}/${s}`], at)).stdout, c = (await runCli(["road", `${p}/${s}`], { cfg: worldConfig(), now: () => at, check: runCheckProcess, paseo: async () => fakePort(STATE, at) })).stdout;
      expect({ key: `${p}/${s}`, c }).toEqual({ key: `${p}/${s}`, c: a });
    }
  });
});
