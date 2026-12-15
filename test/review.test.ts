// The Done-when review and the page state (the human's yes 12-08, what-to-note L-cut).
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW, ROOT, settle } from "./world.ts";

const run = async (argv: string[]) => { const r = await runApp({ argv }, NOW); settle(); return r; };
const page = (state: string) => {
  mkdirSync(join(ROOT, "proj", "gamma", "docs", "missions"), { recursive: true });
  writeFileSync(join(ROOT, "proj", "gamma", "smoke.sh"), "exit 0\n");  // a check that runs the app
  writeFileSync(join(ROOT, "proj", "gamma", "docs", "missions", "solo.md"), `# m: solo\n\nState: ${state}.\n\n## Goal\nA goal.\n\n## Done when\n1. The first thing works\n   on two lines\n- The second thing is live\n\n## Out\n- Not this\n`);
};

describe("Done-when review", () => {
  test("the last leg done sends the lead back to the page, with its items", async () => {
    buildWorld(); page("open");
    expect((await run(["leg", "gamma/solo", "a", "now", "the first"])).stdout).not.toContain("review Done when");
    const r = await run(["leg", "gamma/solo", "a", "done", "the first, shipped"]);
    expect(r.stdout).toContain("the road is at its end: review Done when in docs/missions/solo.md");
    expect(r.stdout).toContain('mission open gamma/solo dw.<n> "<the item>" --check');
    expect(r.stdout).toContain("Done when: 0 of 2 items proven by a check that runs the tests or the app\n  1. The first thing works  ·  no stream dw.1\n  2. The second thing is live  ·  no stream dw.2\n");
    expect(r.stdout).toContain("mission ledger gamma/solo --verify runs every dw check again");
  });
  test("each item shows what its check says: code, not a judgement", async () => {
    buildWorld(); page("open");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    // dw.1 runs the app (behavior), dw.2 only finds a file (proxy), dw.3 has no item on the page
    await run(["open", "gamma/solo", "dw.1", "the first thing works", "--check", "bash smoke.sh", "--leg", "a", "--baseline-ok", "it runs"]);
    await run(["close", "gamma/solo", "dw.1", "it holds"]);
    await run(["open", "gamma/solo", "dw.2", "the second thing is live", "--check", "test -f docs/missions/solo.md", "--leg", "a", "--baseline-ok", "the page is there"]);
    await run(["open", "gamma/solo", "dw.3", "a third", "--check", "test -f no-such-file", "--leg", "a"]);
    const v = await run(["ledger", "gamma/solo", "--verify"]);
    expect(v.stdout).toContain("  dw.1 (closed): ok [behavior]");  // closed, run again
    const r = await run(["leg", "gamma/solo", "a", "done", "shipped"]);
    expect(r.stdout).toContain("Done when: 1 of 2 items proven by a check that runs the tests or the app\n");
    expect(r.stdout).toMatch(/  1\. The first thing works  ✔  dw\.1 ok behavior \S+ \S+, closed\n       dw\.1: the first thing works\n/);
    expect(r.stdout).toMatch(/  2\. The second thing is live  ✔\? dw\.2 ok proxy .*: a file or a word exists, not a run of the tests or the app\n/);
    expect(r.stdout).toContain("  dw.3: matches no item on the page (it has 2): renumbered?\n");
  });
  test("no page, or a page with no Done when: the road end says so, and no 'All proven'", async () => {
    buildWorld();
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    const r = await run(["leg", "gamma/solo", "a", "done", "shipped"]);
    expect(r.stdout).toContain("the road is at its end, but there is no Done when to review:");
    expect(r.stdout).not.toContain("All proven");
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
  test("a dw check with a backslash: verify runs it as written, so a check that passes stays proven", async () => {
    buildWorld(); page("open");
    writeFileSync(join(ROOT, "proj", "gamma", "a.b"), "x");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    await run(["open", "gamma/solo", "dw.1", "the first thing works", "--check", "bash smoke.sh; test -f 'a\\.b' || test -f a.b", "--leg", "a", "--baseline-ok", "there"]);
    expect((await run(["ledger", "gamma/solo", "--verify"])).stdout).toContain("  dw.1: ok [behavior]");
    expect((await run(["leg", "gamma/solo", "a", "done", "shipped"])).stdout).toMatch(/1\. The first thing works  ✔  dw\.1 ok behavior/);
  });
  test("any check with a backslash: verify runs it as written, as open and close do (the human, 12-15)", async () => {
    buildWorld(); page("open");
    writeFileSync(join(ROOT, "proj", "gamma", "a.b"), "x");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    await run(["open", "gamma/solo", "s1", "a plain stream", "--check", "test \"$(printf '%s' 'a\\b' | wc -c)\" -eq 3", "--leg", "a", "--baseline-ok", "there"]);
    expect((await run(["ledger", "gamma/solo", "--verify"])).stdout).toContain("  s1: ok [");
  });
  test("a rule in Done when is no item", async () => {
    buildWorld();
    mkdirSync(join(ROOT, "proj", "gamma", "docs", "missions"), { recursive: true });
    writeFileSync(join(ROOT, "proj", "gamma", "docs", "missions", "solo.md"), "# m: solo\n\nState: open.\n\n## Done when\n1. One\n\n* * *\n\n2) Two\n```\n- not an item\n```\n");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    const r = await run(["leg", "gamma/solo", "a", "done", "shipped"]);
    expect(r.stdout).toContain("Done when: 0 of 2 items");
    expect(r.stdout).toContain("  2. Two  ·  no stream dw.2\n");
  });
  test("retire reads State at the end of the header line, as the pages of this repo write it", async () => {
    buildWorld();
    const write1 = (head: string) => mkdirSync(join(ROOT, "proj", "gamma", "docs", "missions"), { recursive: true }) && writeFileSync(join(ROOT, "proj", "gamma", "docs", "missions", "solo.md"), `# m: solo\n\n${head}\n\n## Done when\n1. One\n\n## Notes\nState: open is what a page says first.\n`);
    write1("Lead: the lead of solo. Agreed by the human: 2026-12-01. State: open.");
    let r = await run(["retire", "gamma/solo"]);
    expect(r.stdout).toContain("still says State: open");
    buildWorld(); write1("**State**: **done** 2026-12-08");
    r = await run(["retire", "gamma/solo"]);
    expect(r.stdout).not.toContain("still says State: open");
    expect(r.stdout).not.toContain("has no State line");
  });
  test("retire says when the page still says open, and not when it says done", async () => {
    buildWorld(); page("open");
    expect((await run(["retire", "gamma/solo"])).stdout).toContain("page docs/missions/solo.md still says State: open");
    buildWorld(); page("done 2026-12-08");
    const r = await run(["retire", "gamma/solo"]);
    expect(r.stdout).not.toContain("still says State: open");
    expect(r.stdout).not.toContain("has no State line");
  });
  test("smoke and e2e count only as the command that runs, not as a word in it", async () => {
    buildWorld(); page("open");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    const cases: [string, "proxy" | "behavior"][] = [
      ["grep -q smoke docs/missions/solo.md || true", "proxy"], ["test -f test/e2e/a.ts || true", "proxy"], ["grep -Eq 'smoke|e2e' docs/missions/solo.md || true", "proxy"],
      ["grep -q 'a;smoke' x || true", "proxy"], ["cat smoke.sh e2e.md > /dev/null || true", "proxy"], ["smoke_ok=1; true", "proxy"], ["grep -q 'make smoke' x || true", "proxy"],
      ["bash smoke.sh", "behavior"], ["true && bash ./smoke.sh", "behavior"], ["CI=1 bash smoke.sh", "behavior"], ["timeout 60 bash -e smoke.sh", "behavior"],
      ["if bash smoke.sh; then true; fi", "behavior"], ["true\nbash smoke.sh", "behavior"], ["bun run scripts/smoke.ts || true", "behavior"]];
    for (const [i, [c]] of cases.entries()) await run(["open", "gamma/solo", `p.${i + 1}`, "a check", "--check", c.replace("\\n", "\n"), "--leg", "a", "--baseline-ok", "it holds"]);
    const v = (await run(["ledger", "gamma/solo", "--verify"])).stdout;
    const kind = (i: number) => new RegExp(`  p\\.${i + 1}: \\S+ \\[(\\w+)\\]`).exec(v)?.[1];
    expect(cases.map(([c], i) => `${kind(i)} ${c}`)).toEqual(cases.map(([c, k]) => `${k} ${c}`));
  });
  test("an item that moved on the page keeps its check: streams are matched by their words", async () => {
    buildWorld(); page("open");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    // dw.1 was opened for the item that is now 2nd on the page
    await run(["open", "gamma/solo", "dw.1", "the second thing is live", "--check", "bash smoke.sh", "--leg", "a", "--baseline-ok", "it runs"]);
    await run(["close", "gamma/solo", "dw.1", "it holds"]);
    const r = await run(["leg", "gamma/solo", "a", "done", "shipped"]);
    expect(r.stdout).toContain("Done when: 1 of 2 items proven by a check that runs the tests or the app\n");
    expect(r.stdout).toContain("  1. The first thing works  ?  dw.1 names another item: close it and open it again with this item's words (the check can stay)\n");
    expect(r.stdout).toMatch(/  2\. The second thing is live  ✔  dw\.1 ok behavior [^\n]*\(the item moved: its stream is dw\.1\)\n/);
    expect(r.stdout).toContain("Give the stream the item's own words");
  });
  test("near-alike items that swapped places, and an item with no words: each finds its own stream", async () => {
    buildWorld(); page("open");
    writeFileSync(join(ROOT, "proj", "gamma", "docs", "missions", "solo.md"), "# m: solo\n\nState: open.\n\n## Done when\n1. API returns 200 on /health\n2. API returns 200 on /ready\n3. CI ok\n");
    await run(["leg", "gamma/solo", "a", "now", "the first"]);
    for (const [s, x, c] of [["dw.1", "API returns 200 on /ready", "bash smoke.sh"], ["dw.2", "API returns 200 on /health", "test -f smoke.sh"], ["dw.3", "CI ok", "bash smoke.sh"], ["dw.4", "a fourth thing", "bash smoke.sh"]])
      await run(["open", "gamma/solo", s, x, "--check", c, "--leg", "a", "--baseline-ok", "it holds"]);
    await run(["ledger", "gamma/solo", "--verify"]);
    const r = (await run(["leg", "gamma/solo", "a", "done", "shipped"])).stdout;
    expect(r).toContain("Done when: 2 of 3 items proven");
    expect(r).toMatch(/  1\. API returns 200 on \/health  ✔\? dw\.2 ok proxy [^\n]*\(the item moved: its stream is dw\.2\)\n/);
    expect(r).toMatch(/  2\. API returns 200 on \/ready  ✔  dw\.1 ok behavior [^\n]*\(the item moved: its stream is dw\.1\)\n/);
    expect(r).toMatch(/  3\. CI ok  ✔  dw\.3 ok behavior [^(\n]*\n/);
    expect(r).toContain("  dw.4: matches no item on the page (it has 3): renumbered?\n");
  });
});
