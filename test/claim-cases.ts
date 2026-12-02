// The golden cases of what the bash CLI got on 2026-12-01 and 2026-12-02: claim, free, who, the new retire, road --all.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Case, Step } from "./cases.ts";
import { agents, type Fx, ROOT } from "./world.ts";

const s = (...argv: string[]): Step => ({ argv });
const as = (agent: string, ...argv: string[]): Step => ({ argv, agent });
const at = (cwd: string, agent: string, ...argv: string[]): Step => ({ argv, cwd, ...(agent ? { agent } : {}) });
const put = (f: string, text: string): void => { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, text); };

export function claimCases(fx: Fx): Case[] {
  const A = agents(fx), [a0, a1] = fx.missions.alpha.map((m) => `alpha/${m}`), alpha = join(ROOT, "proj", "alpha");
  const keys = [...fx.missions.alpha.map((m) => `alpha/${m}`), ...fx.missions.beta.map((m) => `beta/${m}`)];
  const R = "gamma/many";
  return [
    { name: "claim free who", steps: [
      s("claim", a1, "docs/notes"), s("claim", "alpha/nolead", "lib"),
      s("claim", a0, "docs/notes/x.md", "lib/y.ts", "src"), s("claim", a0, "lib/y.ts", "src"),
      s("claim", a0, "src/*.ts"), s("claim", a0, "/etc"), s("claim", a0, "."), s("claim", a0), s("claim", a0, "./src/../src/"),
      as(A.l0.id, "claim", a1, "x"), s("claim", "nope/x", "a"),
      at(alpha, "", "who"), at(alpha, "", "who", "src", "lib/y.ts", "docs/notes/deep", "nothing.txt"), at(alpha, A.l0.id, "who", "src"),
      at(alpha, A.child.id, "who", "docs/notes", "nothing.txt"), at(join(alpha, "docs"), "", "who", "src"),
      at(ROOT, "", "who"), at(ROOT, "", "who", join(ROOT, "proj", "beta", "x")), at(ROOT, "", "who", join(alpha, "lib")),
      s("who", "@paseo-" + A.l0.id.slice(0, 7)), s("who", "paseo-" + A.l1.id), s("who", "@paseo-ffffffff"),
      s("free", a0, "src"), s("free", a0, "nope"), s("free", a0, "--all"), s("free", a0, "--all"), s("free", a0),
      as(A.l0.id, "free", a1, "docs/notes"), as(A.l1.id, "free", a1, "docs/notes"), at(alpha, "", "who"), s("ledger", a0),
    ] },
    { name: "retire with claims and work",
      prep: () => {
        spawnSync("git", ["init", "-q", alpha]);
        put(join(alpha, "a.ts"), "edited\n"); put(join(alpha, "b.ts"), "not edited\n");
        put(join(ROOT, "home", ".claude", "projects", "p1", "sess-2.jsonl"),
          JSON.stringify({ tool: { name: "Edit", input: { file_path: join(alpha, "a.ts") } } }) + "\n" + JSON.stringify({ input: { file_path: "/elsewhere/c.ts" } }) + "\n");
        put(join(ROOT, "ledgers", "all", "x.jsonl"), JSON.stringify({ t: "2026-11-30T00:00:00Z", by: "human", stream: "s1", kind: "open", text: "a stream\tof a ledger\nwith no checkout \\ here" }) + "\n");
      },
      steps: [as(A.l1.id, "claim", a1, "a.ts", "docs"), s("retire", a1), s("ledger", a1), s("road", a1), at(alpha, "", "who"), s("retire", "all/x"), s("retire", "all/none")] },
    { name: "retire parks streams and lists work",
      prep: () => {
        const gamma = join(ROOT, "proj", "gamma"), by = "paseo-" + A.l1.id.slice(0, 7), t = "2026-11-30T10:00:00Z";
        spawnSync("git", ["init", "-q", gamma]);
        put(join(gamma, "a.ts"), "edited\n"); put(join(gamma, "b.ts"), "not edited\n"); put(join(gamma, "docs", "x.md"), "edited too\n");
        put(join(ROOT, "home", ".claude", "projects", "p1", "sess-2.jsonl"),
          [join(gamma, "a.ts"), join(gamma, "docs", "x.md"), "/elsewhere/c.ts"].map((f) => JSON.stringify({ input: { file_path: f } })).join("\n") + "\n");
        put(join(ROOT, "ledgers", "gamma", "work.jsonl"), [
          { t, by, stream: "s1", kind: "open", text: "a stream\twith a tab, a \\ backslash\nand a new line", check: "exit 1" },
          { t, by, stream: "s2", kind: "open", text: "closed later" }, { t, by, stream: "s2", kind: "close", text: "done" },
          { t, by, stream: "s3", kind: "open", text: "x".repeat(200) }, { t, by, kind: "claim", files: ["a.ts", "docs"] },
          { t, by, kind: "leg", leg: "one", state: "now", text: "the leg" },
        ].map((l) => JSON.stringify(l)).join("\n") + "\n");
      },
      steps: [s("retire", "gamma/work"), s("ledger", "gamma/work", "--all"), s("road", "gamma/work"), at(join(ROOT, "proj", "gamma"), "", "who")] },
    { name: "road all", steps: [
      ...keys.flatMap((k) => [s("road", k, "--all"), s("road", k, "--more")]),
      ...["l1", "l2", "l3", "l4", "l5"].map((l) => s("leg", R, l, "done", `leg ${l} shipped`)),
      s("leg", R, "ask-x", "done", "the pick"), s("leg", R, "picked", "done", "Duke picked A (by the human, 12-02)"),
      s("leg", R, "a-leg-name-of-many-signs", "now", "a now leg with a long name and a text that goes on and on to the end of the line"),
      s("leg", R, "q", "ask", "Which way? My pick: A, because it is ready. A costs one ship, B costs two days. A very long question text that wraps over more than one line of the road, as the human reads it."),
      s("open", R, "l1.x", "on an old done leg", "--check", "exit 1"), s("road", R), s("road", R, "--all"), s("rules", R),
    ] },
  ];
}
