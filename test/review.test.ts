// The Done-when review and the page state (the human's yes 12-08, what-to-note L-cut).
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, settle } from "./world.ts";

const run = async (argv: string[]) => { const r = await runApp({ argv }, NOW); settle(); return r; };
const page = (state: string) => {
  mkdirSync(join(ROOT, "proj", "gamma", "docs", "missions"), { recursive: true });
  writeFileSync(join(ROOT, "proj", "gamma", "docs", "missions", "solo.md"), `# m: solo\n\nState: ${state}.\n\n## Goal\nA goal.\n\n## Done when\n1. The first thing works\n   on two lines\n- The second thing is live\n\n## Out\n- Not this\n`);
};

describe("Done-when review", () => {
  test("the last leg done sends the lead back to the page, with its items", async () => {
    buildWorld(); page("open");
    expect((await run(["leg", "gamma/solo", "a", "now", "the first"])).stdout).not.toContain("review Done when");
    const r = await run(["leg", "gamma/solo", "a", "done", "the first, shipped"]);
    expect(r.stdout).toContain("the road is at its end: review Done when in docs/missions/solo.md");
    expect(r.stdout).toContain('mission open gamma/solo dw.<n> "<the item>" --check');
    expect(r.stdout).toContain("Done when: 0 of 2 items proven by their check\n  1. The first thing works  ·  no check yet\n  2. The second thing is live  ·  no check yet\n");
    expect(r.stdout).toContain("mission ledger gamma/solo --verify");
  });
  test("an item whose check passed shows it, one not yet verified shows that: code, not a judgement", async () => {
    buildWorld(); page("open");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    await run(["open", "gamma/solo", "dw.1", "the first thing works", "--check", "test -f docs/missions/solo.md", "--leg", "a", "--baseline-ok", "the page is there"]);
    await run(["close", "gamma/solo", "dw.1", "it holds"]);
    await run(["open", "gamma/solo", "dw.2", "the second thing is live", "--check", "test -f no-such-file", "--leg", "a"]);
    const r = await run(["leg", "gamma/solo", "a", "done", "shipped"]);
    expect(r.stdout).toContain("Done when: 1 of 2 items proven by their check");
    expect(r.stdout).toMatch(/1\. The first thing works  ✔  dw\.1 ok proxy/);
    expect(r.stdout).toContain("2. The second thing is live  ·  dw.2 not verified yet\n");
  });
  test("a leg written as done when it is added asks for no review", async () => {
    buildWorld(); page("open");
    expect((await run(["leg", "gamma/solo", "a", "done", "done before the road was written"])).stdout).not.toContain("review Done when");
  });
  test("a leg still next: no review; a leg named end that goes now: the review", async () => {
    buildWorld(); page("open");
    await run(["leg", "gamma/solo", "b", "next", "later"]);
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    expect((await run(["leg", "gamma/solo", "a", "done", "shipped"])).stdout).not.toContain("review Done when");
    expect((await run(["leg", "gamma/solo", "end", "now", "Done when 1-2"])).stdout).toContain("review Done when in docs/missions/solo.md");
  });
  test("retire says when the page still says open, and not when it says done", async () => {
    buildWorld(); page("open");
    expect((await run(["retire", "gamma/solo"])).stdout).toContain("page docs/missions/solo.md still says State: open");
    buildWorld(); page("done 2026-12-08");
    expect((await run(["retire", "gamma/solo"])).stdout).not.toContain("still says State: open");
  });
});
