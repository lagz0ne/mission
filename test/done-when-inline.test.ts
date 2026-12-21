// review.md item 4 (mediator-2): the first message puts the mission page at the top of docs/handoff/<slug>.md, so the
// Done-when review and the road read the handoff itself when it holds the page; a handoff that names its page
// ("Mission page: `docs/missions/x.md`") still sends them there.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { fakePort } from "./fake-paseo.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, STATE, settle, worldConfig } from "./world.ts";

const run = async (argv: string[]) => { const r = await runApp({ argv }, NOW); settle(); return r; };
/** a command through the plugin core (server/core), as the golden tests run it */
const core = (argv: string[]) => runCli(argv, { cfg: worldConfig({}), cwd: ROOT, agentId: "", taskActor: "", now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
const GAMMA = join(ROOT, "proj", "gamma");
const PAGE = "# m: solo\n\nState: open.\n\n## Done when\n1. The first thing works\n- The second thing is live\n\n## Out\n- Not this\n";
/** the handoff of gamma/solo with the page at its top, and no pointer */
const inline = () => writeFileSync(join(GAMMA, "docs", "handoff", "solo.md"), PAGE + "\n## How\nRun the tests.\n");
/** the old way: the handoff names the page (buildWorld writes that pointer for gamma/solo) */
const pointed = () => { mkdirSync(join(GAMMA, "docs", "missions"), { recursive: true }); writeFileSync(join(GAMMA, "docs", "missions", "solo.md"), PAGE); };
const toEnd = async () => { await run(["leg", "gamma/solo", "a", "now", "the first"]); return run(["leg", "gamma/solo", "a", "done", "the first, shipped"]); };

describe("Done-when review of a page inline in the handoff", () => {
  test("review 4: the page at the top of the handoff: the last leg done reviews its items there", async () => {
    buildWorld(); inline();
    const r = await toEnd();
    expect(r.stdout).toContain("the road is at its end: review Done when in docs/handoff/solo.md");
    expect(r.stdout).toContain("Done when: 0 of 2 items proven by a check that runs the tests or the app\n  1. The first thing works  ·  no stream dw.1\n  2. The second thing is live  ·  no stream dw.2\n");
    expect(r.stdout).not.toContain("names no mission page");
  });
  test("review 4: an old handoff that names its page still sends the review to that page", async () => {
    buildWorld(); pointed();
    const r = await toEnd();
    expect(r.stdout).toContain("the road is at its end: review Done when in docs/missions/solo.md");
    expect(r.stdout).toContain("Done when: 0 of 2 items");
  });
  test("review 4: a handoff with neither: the road end still says it names no mission page", async () => {
    buildWorld(); writeFileSync(join(GAMMA, "docs", "handoff", "solo.md"), "# Handoff: solo\n\nNo page yet.\n");
    expect((await toEnd()).stdout).toContain("docs/handoff/solo.md names no mission page");
  });
  test("review 4: the road of both cores ends in the handoff when it holds the page, else in the page it names", async () => {
    for (const [put, page] of [[inline, "docs/handoff/solo.md"], [pointed, "docs/missions/solo.md"]] as const) {
      buildWorld(); put();
      await run(["leg", "gamma/solo", "a", "now", "the first"]);
      const app = (await run(["road", "gamma/solo"])).stdout, plugin = (await core(["road", "gamma/solo"])).stdout;
      expect(app).toContain(`Done when, in ${page}\n`);
      expect(plugin).toContain(`Done when, in ${page}\n`);
    }
  });
});

const ROUNDS = "# m: solo\n\nState: open.\n\n## Each round\n1. Take the next issue\n2. Fix it and report\n\n## Out\n- Not this\n";
/** gamma/solo as a long run: the ledger says "run: long" and the handoff holds "## Each round" */
const longRun = () => {
  writeFileSync(join(GAMMA, "docs", "handoff", "solo.md"), ROUNDS);
  mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true });
  writeFileSync(join(ROOT, "ledgers", "gamma", "solo.jsonl"), JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "human", stream: "-", kind: "step", text: "run: long" }) + "\n", { flag: "a" });
};

describe("a long run at the end of a round", () => {
  test("rereview: the last round leg done asks for no finite Done when review, in both cores", async () => {
    buildWorld(); longRun();
    const app = (await toEnd()).stdout;
    expect(app).not.toContain("Done when");
    expect(app).not.toContain("the road is at its end");
    expect(app).toContain("round");
    buildWorld(); longRun();
    await core(["leg", "gamma/solo", "a", "now", "the first"]);
    const plugin = (await core(["leg", "gamma/solo", "a", "done", "the first, shipped"])).stdout;
    expect(plugin).not.toContain("Done when");
  });
  test("rereview: a long run whose page has no Each round still gets the Done when review", async () => {
    buildWorld(); longRun(); writeFileSync(join(GAMMA, "docs", "handoff", "solo.md"), PAGE);
    expect((await toEnd()).stdout).toContain("the road is at its end: review Done when in docs/handoff/solo.md");
  });
});
