// A stand-in for the mission command line: it says its words and who runs it (with no agent id and no terminal, the
// human only by MISSION_HUMAN=1, as cmds/mission.ts reads it; else nobody), and ends as they ask. "slow" waits with
// no word; "steady" says a line each 100 ms, 30 of them (3 s); "quiet" says one line, then waits with no word; "trap" does too, and ends with 143 on a SIGTERM (as a
// shell that traps it).
const [command = "", key = "", ...rest] = process.argv.slice(2);

// a command from before the first doer of Mission's own: asked what it can do, it prints its usage
if (command === "doer" && key === "capabilities") {
  process.stderr.write('mission: usage: mission doer start <project>/<slug> "<brief>"\n');
  process.exit(1);
}

if (key.endsWith("/slow")) await new Promise((done) => setTimeout(done, 10_000));

if (key.endsWith("/steady")) {
  for (let item = 1; item <= 30; item++) {
    process.stderr.write(`item ${item} done\n`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

if (key.endsWith("/quiet")) {
  process.stderr.write("Made worktree /w on m-quiet\n");
  await new Promise((done) => setTimeout(done, 10_000));
}

if (key.endsWith("/trap")) {
  process.on("SIGTERM", () => process.exit(143));
  process.stderr.write("Setup (bun install): running\n");
  await new Promise((done) => setTimeout(done, 10_000));
}

const human = process.env.MISSION_HUMAN === "1" ? "human" : "nobody";

process.stdout.write(
  `${command} ${key} ${JSON.stringify(rest)} by ${process.env.PASEO_AGENT_ID ?? human}\n`,
);

process.stderr.write("Using workspace w1\n");
process.exit(command === "retire" ? 1 : 0);

export {};
